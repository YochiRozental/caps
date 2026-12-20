import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { consumeWindowedQuota } from "@/lib/db-rate-limit";
import { allowVerifyAttempt, CODE_LENGTH, MAX_CODE_ATTEMPTS, normalizeEmail, verifyCode } from "@/lib/email-verification";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { sendEmailChangedEmail } from "@/lib/notifications";
import { NAME_PENDING } from "@/lib/name-pending";
import { profileFieldSchemas } from "@/lib/profile";
import { G, Nav, type Dialog } from "@/ivr/engine";
import { checkPassword, choosePassword, savePassword, waitText } from "@/ivr/flows/password";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";

/**
 * עדכוני פרטים בשלוחה 6: סיסמה, שם פרטי, שם משפחה ודואר אלקטרוני. טלפון ומספר זהות משתנים דרך ההנהלה בלבד.
 * תוכן ההקלדות והקודים לעולם לא נרשם בלוג או ביומן הביקורת.
 */

const DAY = 24 * 60 * 60_000;
/** שינויים ביממה לחשבון, מעבר לתקרות הקוד לכתובת */
export const ACCOUNT_CHANGE_LIMITS = { name: { max: 5, windowMs: DAY }, emailCode: { max: 5, windowMs: DAY } } as const;
const TYPING_ATTEMPTS = 3;
const CODE_WAIT_SECONDS = 60;

/** כמו באיפוס: לחשבון חסום אין שינוי פרטים. null = הושמעה הסיבה */
async function changeableUser(s: Session) {
  const user = await currentUser(s);
  if (user.status !== "BLOCKED") return user;
  s.d.say(G.forbidden);
  return null;
}

/** הסיסמה הנוכחית, באותה מגבלת ניסיונות של הכניסה. false = לא להמשיך (הסיבה הושמעה) */
async function confirmPassword(s: Session, deniedAction: string): Promise<boolean> {
  const { d } = s;
  for (;;) {
    const current = await d.secret("הקישו את הסיסמה הנוכחית וסולמית");
    if (current === null) {
      d.say(G.cancelled);
      return false;
    }
    if (current === "0") throw new Nav("main");
    const check = await checkPassword(s.userId, current);
    if (check.result === "ok") return true;
    await writeAudit(prisma, { action: deniedAction, userId: s.userId, entityType: "User", entityId: s.userId, outcome: "rejected", reason: check.result });
    if (check.result === "limited") {
      d.say(`בוצעו יותר מדי ניסיונות, אפשר לנסות שוב בעוד ${waitText(check.retryAfterSeconds)}`);
      return false;
    }
    if (!check.attemptsLeft) {
      d.say("הסיסמה שגויה");
      return false;
    }
    d.say("הסיסמה שגויה, נסו שוב");
  }
}

/**
 * שינוי סיסמה: הנוכחית, ואז החדשה פעמיים. הסיסמאות אינן מוקראות.
 * שמירה מנתקת את כל ההתחברויות באתר; השיחה הנוכחית נשארת מחוברת.
 */
export async function changePassword(s: Session) {
  const { d } = s;
  const user = await changeableUser(s);
  if (!user || !(await confirmPassword(s, "PASSWORD_CHANGE_BY_PHONE_DENIED"))) return;

  let password: string;
  try {
    password = await choosePassword(s, user.email);
  } catch (err) {
    if (!(err instanceof Nav) || err.to !== "back") throw err;
    d.say(G.cancelled);
    return;
  }
  // בזמן ההקשה החשבון יכול היה להשתנות (איפוס, חסימה מהניהול)
  if (!(await changeableUser(s))) return;
  s.sessionVersion = await savePassword(s.userId, password, "current_password");
  d.say("הסיסמה הוחלפה, היא משמשת גם באתר");
}

/** הקראה ואישור לפני שמירה. announce מושמע שוב בשמיעה חוזרת. כוכבית = ביטול */
async function confirmTyped(d: Dialog, announce: () => void, prompt: string): Promise<"save" | "fix" | "cancel"> {
  for (;;) {
    announce();
    let key: "1" | "2" | "3" | "4";
    try {
      key = await d.menu(prompt, ["1", "2", "3", "4"]);
    } catch (err) {
      if (!(err instanceof Nav) || err.to !== "back") throw err;
      return "cancel";
    }
    if (key !== "4") return key === "1" ? "save" : key === "2" ? "fix" : "cancel";
  }
}

const NAME_FIELDS = {
  firstName: { prompt: "הקלידו את השם הפרטי החדש", heard: "השם הפרטי שהוקלד" },
  lastName: { prompt: "הקלידו את שם המשפחה החדש", heard: "שם המשפחה שהוקלד" },
} as const;

/** אותיות, ורווח, מקף או גרש ביניהן. אותו מינימום כמו באתר */
function validName(field: keyof typeof NAME_FIELDS, value: string) {
  return value.length <= 40 && /^\p{L}[\p{L} '"׳״-]*$/u.test(value) && profileFieldSchemas[field].safeParse(value).success;
}

export async function changeName(s: Session, field: keyof typeof NAME_FIELDS) {
  const { d } = s;
  if (!(await changeableUser(s))) return;
  let invalid = 0;
  for (;;) {
    const raw = await d.type(NAME_FIELDS[field].prompt, "HebrewKeyboard");
    if (raw === null) return void d.say(G.cancelled);
    const value = raw.replace(/\s+/g, " ").trim();
    if (!validName(field, value)) {
      if (++invalid >= TYPING_ATTEMPTS) return void d.say(G.cancelled);
      d.say("השם אינו תקין, יש להקליד לפחות שתי אותיות, בלי ספרות וסימנים");
      continue;
    }
    if (value === (await currentUser(s))[field]) return void d.say("זה השם הרשום כבר, לא בוצע שינוי");

    const choice = await confirmTyped(
      d,
      () => d.say(NAME_FIELDS[field].heard).say(value).say("באיות").say(say.spellText(value)),
      "לאישור ושמירה הקישו 1, לתיקון 2, לביטול 3, לשמיעה חוזרת 4",
    );
    if (choice === "cancel") return void d.say(G.cancelled);
    if (choice === "fix") continue;

    const user = await changeableUser(s);
    if (!user) return;
    if (!(await consumeWindowedQuota(prisma, { scope: "PHONE_NAME_CHANGE", subject: s.userId, ...ACCOUNT_CHANGE_LIMITS.name }))) {
      return void d.say("הגעתם למגבלת השינויים, אפשר לנסות שוב מחר");
    }
    await saveName(user, field, value);
    return void d.say("השם עודכן, הוא מופיע גם באתר");
  }
}

async function saveName(user: { id: string; name: string; firstName: string | null; lastName: string | null }, field: keyof typeof NAME_FIELDS, value: string) {
  const pending = user.name === NAME_PENDING;
  // חשבון ותיק עם שם מלא בלבד: החלק שלא שונה נלקח ממנו לתצוגה, בלי לכתוב אותו לשדה
  const words = pending ? [] : user.name.trim().split(/\s+/);
  const first = field === "firstName" ? value : (user.firstName ?? words[0]);
  const last = field === "lastName" ? value : (user.lastName ?? words.slice(1).join(" "));
  // לקוח שנרשם בטלפון: השם לתצוגה נקבע רק כשיש שם פרטי ושם משפחה
  const name = pending && !(first && last) ? user.name : [first, last].filter(Boolean).join(" ");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { [field]: value, name } });
    await writeAudit(tx, { action: "CUSTOMER_DETAILS_CHANGED", userId: user.id, entityType: "User", entityId: user.id, outcome: "ok", reason: "phone_self", after: { fields: [field] } });
  });
}

const emailTaken = async (email: string, userId: string) =>
  !!(await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, id: { not: userId } }, select: { id: true } }));

const UNAVAILABLE = "לא ניתן להשתמש בכתובת הזו";

/** הקלדה, הקראה ואישור. null = לא ממשיכים (הסיבה הושמעה) */
async function typeEmail(s: Session): Promise<string | null> {
  const { d } = s;
  let invalid = 0;
  const retry = (message: string) => {
    if (++invalid >= TYPING_ATTEMPTS) {
      d.say(message).say(G.cancelled);
      return false;
    }
    d.say(message);
    return true;
  };
  for (;;) {
    const raw = await d.type("הקלידו את כתובת הדואר האלקטרוני החדשה", "EmailKeyboard");
    if (raw === null) {
      d.say(G.cancelled);
      return null;
    }
    const email = normalizeEmail(raw.replace(/\s+/g, ""));
    if (email.length > 254 || !z.email().safeParse(email).success) {
      if (!retry("כתובת הדואר אינה תקינה")) return null;
      continue;
    }
    const user = await currentUser(s);
    if (user.email?.toLowerCase() === email && user.emailVerifiedAt) {
      d.say("זו הכתובת הרשומה כבר, לא בוצע שינוי");
      return null;
    }
    const choice = await confirmTyped(d, () => d.say("הכתובת שהוקלדה").say(say.spellText(email)), "לאישור ושליחת קוד הקישו 1, לתיקון 2, לביטול 3, לשמיעה חוזרת 4");
    if (choice === "cancel") {
      d.say(G.cancelled);
      return null;
    }
    if (choice === "fix") continue;
    if (await emailTaken(email, s.userId)) {
      if (!retry(UNAVAILABLE)) return null;
      continue;
    }
    return email;
  }
}

/** שליחת קוד לכתובת החדשה. false = לא נשלח (הסיבה הושמעה) */
async function sendChangeCode(s: Session, email: string): Promise<boolean> {
  const { d } = s;
  if (!(await consumeWindowedQuota(prisma, { scope: "PHONE_EMAIL_CODE", subject: s.userId, ...ACCOUNT_CHANGE_LIMITS.emailCode }))) {
    d.say("הגעתם למגבלת השינויים, אפשר לנסות שוב מחר");
    return false;
  }
  const sent = await sendVerificationCode(prisma, { userId: s.userId, email, purpose: "CHANGE_EMAIL", channel: "phone" });
  if (sent.outcome === "sent") return true;
  if (sent.outcome === "cooldown") d.say(`אפשר לבקש קוד חדש בעוד ${sent.retryAfterSeconds} שניות`);
  else d.say("לא ניתן לשלוח קוד כרגע, נסו מאוחר יותר");
  return false;
}

/** הקשת הקוד שנשלח לכתובת החדשה. true = הכתובת אומתה ונשמרה */
async function verifyNewEmail(s: Session, email: string): Promise<boolean> {
  const { d } = s;
  let failures = 0;
  for (;;) {
    const code = await d.step("הקישו את שש הספרות שנשלחו לכתובת החדשה, לקוד חדש הקישו 1 וסולמית, לביטול כוכבית", CODE_LENGTH, {
      secret: true,
      autoSubmit: true,
      secWait: CODE_WAIT_SECONDS,
    });
    if (code.includes("*")) break;
    if (code === "0") throw new Nav("main");
    if (code === "1") {
      if (await sendChangeCode(s, email)) failures = 0;
      continue;
    }
    // בין ההקשות החשבון יכול היה להשתנות מהניהול
    if (!(await changeableUser(s))) return false;
    const valid = /^\d+$/.test(code) && code.length === CODE_LENGTH;
    if (valid && (await allowVerifyAttempt(prisma, email, undefined)) && (await verifyCode(prisma, { email, code, purpose: "CHANGE_EMAIL", userId: s.userId })).ok) return true;
    // הכתובת נתפסה בינתיים
    if (await emailTaken(email, s.userId)) {
      d.say(UNAVAILABLE);
      return false;
    }
    if (++failures < MAX_CODE_ATTEMPTS) {
      d.say("הקוד שגוי, נסו שוב");
      continue;
    }
    d.say("הקוד אינו תקף עוד");
    return false;
  }
  d.say(G.cancelled);
  return false;
}

/**
 * הוספה או שינוי של דואר אלקטרוני: סיסמה נוכחית, הקלדה ואישור, קוד לכתובת החדשה, ורק אז שמירה.
 * קוד מסוג CHANGE_EMAIL ושייך לחשבון: אי אפשר להשלים אותו באתר, כך שכתובת שהוקלדה בטעות לא מעבירה את החשבון.
 */
export async function changeEmail(s: Session) {
  const { d } = s;
  const before = await changeableUser(s);
  if (!before || !(await confirmPassword(s, "EMAIL_CHANGE_BY_PHONE_DENIED"))) return;
  const email = await typeEmail(s);
  if (!email || !(await sendChangeCode(s, email))) return;

  let changed = false;
  try {
    changed = await verifyNewEmail(s, email);
  } finally {
    // ביטול, ניתוק או כשל: הקוד שנשלח לא נשאר בתוקף
    if (!changed) await prisma.emailVerification.updateMany({ where: { userId: s.userId, purpose: "CHANGE_EMAIL", usedAt: null, invalidatedAt: null }, data: { invalidatedAt: new Date() } });
  }
  if (!changed) return;

  const user = await prisma.$transaction(async (tx) => {
    // כמו בשינוי מהניהול: התחברויות פתוחות באתר מסתיימות. קישור Google לא נוגעים בו
    const updated = await tx.user.update({ where: { id: s.userId }, data: { sessionVersion: { increment: 1 } }, select: { sessionVersion: true, name: true } });
    await writeAudit(tx, { action: "CUSTOMER_EMAIL_CHANGED", userId: s.userId, entityType: "User", entityId: s.userId, outcome: "ok", reason: "phone_self" });
    return updated;
  });
  s.sessionVersion = user.sessionVersion;
  if (before.email && before.emailVerifiedAt && before.email.toLowerCase() !== email) {
    void sendEmailChangedEmail(before.email, user.name).catch(() => console.error("[ivr] email changed notice failed"));
  }
  d.say("כתובת הדואר עודכנה ואומתה, היא משמשת גם באתר");
}
