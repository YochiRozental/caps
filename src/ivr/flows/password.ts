import type { User } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { hashPassword, verifyPassword } from "@/lib/password";
import { passwordPolicyError } from "@/lib/password-policy";
import { recordLoginSuccess } from "@/lib/login-throttle";
import { globalRetryAfter, recordGlobalFailure, recordSuccess, reserveAttempt } from "@/lib/ivr-pin/throttle";
import { IVR_PIN_POLICY } from "@/lib/ivr-pin/policy";
import { writeAudit } from "@/lib/finance/audit";
import { sendPasswordChangedEmail } from "@/lib/notifications";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { allowVerifyAttempt, verifyCode, CODE_LENGTH, MAX_CODE_ATTEMPTS, type CodePurpose } from "@/lib/email-verification";
import { notifyNewUserPending } from "@/lib/new-user-alert";
import { hasPendingPhoneReset, requestPhoneReset, verifyPhoneReset } from "@/lib/phone-reset";
import { tzintukResetEnabled } from "@/lib/yemot-tzintuk";
import { G, Nav } from "@/ivr/engine";
import type { Line } from "@/ivr/session";
import { recordInquiry } from "@/ivr/flows/service";
import { publicExtension } from "@/ivr/flows/public";

const LOGIN_SCOPE = "IVR_LOGIN";

export type PasswordCheck =
  | { result: "ok"; user: User }
  | { result: "limited"; retryAfterSeconds: number }
  | { result: "wrong"; attemptsLeft: number };

/**
 * בדיקת סיסמת האתר בקו, בכניסה ובשינוי סיסמה: אותם מונים ואותה חסימה, כך ששינוי סיסמה אינו מסלול ניחוש נוסף.
 */
export async function checkPassword(userId: string, password: string): Promise<PasswordCheck> {
  const retry = await globalRetryAfter(prisma);
  if (retry) return { result: "limited", retryAfterSeconds: retry };
  const reservation = await reserveAttempt(prisma, { scope: LOGIN_SCOPE, subject: userId, policy: IVR_PIN_POLICY.verify });
  if (!reservation.allowed) return { result: "limited", retryAfterSeconds: reservation.retryAfterSeconds };
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    await recordGlobalFailure(prisma, IVR_PIN_POLICY.global);
    return { result: "wrong", attemptsLeft: reservation.attemptsLeft };
  }
  await recordSuccess(prisma, LOGIN_SCOPE, userId);
  return { result: "ok", user };
}

/** בחירת סיסמה בספרות, פעמיים. כוכבית או שלושה כשלים = חזרה */
export async function choosePassword(line: Line, email: string | null): Promise<string> {
  const { d } = line;
  for (let attempt = 0; attempt < 3; attempt++) {
    const first = await d.secret("בחרו סיסמה בספרות, לפחות שש, וסולמית");
    if (first === null) throw new Nav("back");
    if (!/^\d+$/.test(first) || passwordPolicyError(first, { role: "CLIENT", email })) {
      d.say("הסיסמה פשוטה מדי, בחרו אחרת, לפחות שש ספרות");
      continue;
    }
    const second = await d.secret("הקישו שוב וסולמית");
    if (second === null) throw new Nav("back");
    if (first === second) return first;
    d.say("שתי ההקשות אינן זהות, נתחיל מחדש");
  }
  throw new Nav("back");
}

/** שמירת סיסמה חדשה: מבטלת את כל ההתחברויות (גם באתר) ומנקה חסימות התחברות. מחזירה את sessionVersion החדש */
export async function savePassword(userId: string, password: string, proof: "temporary" | "email_code" | "tzintuk_code" | "current_password"): Promise<number> {
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const user = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: false, sessionVersion: { increment: 1 } },
      select: { email: true, name: true, emailVerifiedAt: true, sessionVersion: true },
    });
    if (proof === "email_code" && !updated.emailVerifiedAt) await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    if (proof === "tzintuk_code" || proof === "current_password") {
      // קודים וקישורים פתוחים אחרים של אותו משתמש מתבטלים
      await tx.phoneResetCode.updateMany({ where: { userId, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } });
      await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
    }
    await writeAudit(tx, { action: "PASSWORD_CHANGED_BY_PHONE", userId, entityType: "User", entityId: userId, outcome: "ok", reason: proof });
    return updated;
  });
  await recordSuccess(prisma, LOGIN_SCOPE, userId);
  if (user.email) {
    await recordLoginSuccess(prisma, user.email);
    void sendPasswordChangedEmail(user.email, user.name).catch(() => console.error("[ivr] password changed email failed"));
  }
  return user.sessionVersion;
}

/** סיסמה זמנית (ב4): חובה להחליף לפני שממשיכים. null = לא הוחלפה */
export async function replaceTemporaryPassword(line: Line, user: { id: string; email: string | null }): Promise<number | null> {
  line.d.say("זו סיסמה זמנית, יש לבחור סיסמה חדשה לפני שממשיכים");
  try {
    const password = await choosePassword(line, user.email);
    const version = await savePassword(user.id, password, "temporary");
    line.d.say("הסיסמה הוחלפה, היא משמשת גם באתר");
    return version;
  } catch (err) {
    if (err instanceof Nav) return null;
    throw err;
  }
}

/** התראה למנהל עם קישור לאתר (AUTH_URL), ולא לכתובת של שירות הטלפון */
export async function alertAdminsNewUser(userId: string) {
  const site = process.env.AUTH_URL ? new URL(process.env.AUTH_URL) : null;
  const env = site ? { ...process.env, RENDER_EXTERNAL_HOSTNAME: site.host } : process.env;
  await notifyNewUserPending({ userId, requestUrl: site?.href ?? "http://localhost", env });
}

async function send(userId: string, email: string, purpose: CodePurpose) {
  return sendVerificationCode(prisma, { userId, email, purpose, channel: "phone" });
}

/**
 * הקשת הקוד שנשלח במייל. email=null: אין כתובת, והשיחה נשמעת זהה (לא מגלים אם רשומה כתובת).
 * "management" = יותר מדי ניסיונות והמתקשר בחר לפנות להנהלה.
 */
async function enterCode(line: Line, userId: string, email: string | null, purpose: CodePurpose): Promise<"ok" | "management"> {
  const { d } = line;
  let failures = 0;
  for (;;) {
    const code = await d.secret("הקישו את שש הספרות וסולמית");
    if (code === null) throw new Nav("back");
    if (!new RegExp(`^\\d{${CODE_LENGTH}}$`).test(code)) {
      d.say(G.invalid);
      if (++failures >= MAX_CODE_ATTEMPTS) throw new Nav("back");
      continue;
    }
    if (email && (await allowVerifyAttempt(prisma, email, undefined)) && (await verifyCode(prisma, { email, code, purpose })).ok) return "ok";

    failures++;
    const latest = email
      ? await prisma.emailVerification.findFirst({ where: { userId, purpose, usedAt: null, invalidatedAt: null }, orderBy: { createdAt: "desc" } })
      : null;
    if (latest && latest.expiresAt.getTime() <= Date.now()) {
      await d.menu("הקוד פג, לקוד חדש 1", ["1"]);
      await send(userId, email!, purpose);
    } else if (failures >= MAX_CODE_ATTEMPTS) {
      await d.menu("יותר מדי ניסיונות, לפנייה להנהלה 2", ["2"]);
      return "management";
    } else d.say("הקוד שגוי, נסו שוב");
  }
}

/** הקלטה תקינה נשלחת מיד, בלי תפריט אישור; ההודעה רק אחרי שמירה מוצלחת */
async function resetInquiry(line: Line, userId: string) {
  const inquiry = await recordInquiry(line, { kind: "PASSWORD_RESET", userId, prompt: "אמרו את שמכם ומספר לחזרה", confirm: false });
  if (inquiry) line.d.say("הפנייה נרשמה, ניצור קשר לאחר אימות");
}

const SEND_FAILED = "לא ניתן לשלוח קוד כרגע, נסו שוב מאוחר יותר";

/** זמן המתנה להקראה: דקות עד שעה, ומעבר לזה שעות (כלפי מעלה) */
export function waitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) return minutes === 1 ? "דקה" : minutes === 2 ? "שתי דקות" : `${minutes} דקות`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "שעה" : hours === 2 ? "שעתיים" : `${hours} שעות`;
}

/** המתנה להקשת הקוד: צריך זמן להביט בשיחה הנכנסת */
const CODE_WAIT_SECONDS = 30;
const ENTER_PHONE_CODE = "הקישו את ארבע הספרות האחרונות של המספר המחייג";
const CODE_SENT = `נשלחה אליכם שיחת אימות. ${ENTER_PHONE_CODE}. ניתן גם לנתק ולחייג אלינו שוב.`;

/** שליחת צינתוק. true = נשלח, והשיחה נשארת פעילה להקשת הקוד. אחרת מושמעת הסיבה */
async function sendPhoneCode(line: Line, userId: string): Promise<boolean> {
  const { d } = line;
  if (!tzintukResetEnabled()) {
    d.say("קבלת קוד בשיחת טלפון אינה זמינה כרגע, אפשר לבחור קבלת קוד בדואר האלקטרוני או לפנות להנהלה");
    return false;
  }
  const result = await requestPhoneReset(prisma, { userId });
  if (result.outcome === "sent") {
    await writeAudit(prisma, { action: "PASSWORD_RESET_TZINTUK_SENT", userId, entityType: "User", entityId: userId, outcome: "ok" });
    return true;
  }
  if (result.outcome === "ineligible") d.say(G.forbidden);
  else if (result.outcome === "cooldown") d.say(`אפשר לבקש קוד חדש בעוד ${result.retryAfterSeconds} שניות`);
  else if (result.outcome === "limited" && result.retryAfterSeconds) d.say(`הגעתם למגבלת בקשות הקוד, ניתן לנסות שוב בעוד ${waitText(result.retryAfterSeconds)}`);
  else d.say(SEND_FAILED);
  return false;
}

/**
 * הקשת ארבע הספרות מהצינתוק (נשלח מיד עם הספרה הרביעית), ואז בחירת סיסמה חדשה. כוכבית או שלושה כשלי הקשה = חזרה.
 * משמש גם בשיחה שבה נשלח הקוד וגם בחיוג חוזר, עם אותו קוד ואותן מגבלות. שתיקה ממושכת מנתקת, והקוד נשאר בתוקף
 */
async function completePhoneReset(line: Line, userId: string, prompt = ENTER_PHONE_CODE): Promise<boolean> {
  const { d } = line;
  let malformed = 0;
  for (;;) {
    const code = await d.step(prompt, 4, { secret: true, autoSubmit: true, secWait: CODE_WAIT_SECONDS });
    prompt = ENTER_PHONE_CODE;
    if (code.includes("*")) throw new Nav("back");
    if (!/^\d{4}$/.test(code)) {
      d.say(G.invalid);
      if (++malformed >= 3) throw new Nav("back");
      continue;
    }
    const result = await verifyPhoneReset(prisma, { userId, code });
    if (result === "ok") break;
    if (result === "wrong") {
      d.say("הקוד שגוי, נסו שוב");
      continue;
    }
    const key = await d.menu(
      result === "expired" || result === "none" ? "הקוד פג, לקוד חדש הקישו 1, לפנייה להנהלה הקישו 3" : "יותר מדי ניסיונות, לקוד חדש הקישו 1, לפנייה להנהלה הקישו 3",
      ["1", "3"],
    );
    if (key === "3") {
      await resetInquiry(line, userId);
      return false;
    }
    if (!(await sendPhoneCode(line, userId))) return false;
    prompt = CODE_SENT;
  }

  // בין הבקשה לאימות החשבון יכול היה להיחסם או להשתנות
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true, role: true, email: true } });
  if (user.status === "BLOCKED" || user.role !== "CLIENT") {
    d.say(G.forbidden);
    return false;
  }
  d.say("הקוד אומת, בחרו סיסמה חדשה");
  const password = await choosePassword(line, user.email);
  await savePassword(userId, password, "tzintuk_code");
  return true;
}

/**
 * חיוג חוזר אחרי צינתוק: יש תהליך איפוס פעיל, ומציעים להקיש את הקוד ישירות. כוכבית = המשך רגיל להקשת הסיסמה.
 * מוצע רק למי שזוהה לפי המספר המחייג (כמו כל הקו), ולכן אינו חושף כלום למתקשר ממספר אחר.
 */
export async function offerPendingPhoneReset(line: Line, userId: string): Promise<boolean> {
  if (!tzintukResetEnabled() || !(await hasPendingPhoneReset(prisma, userId))) return false;
  const { d } = line;
  try {
    const key = await d.menu("יש לכם איפוס סיסמה פעיל. להקשת הקוד שהתקבל בצינתוק הקישו 1, להתחלה מחדש הקישו 2, להמשך רגיל כוכבית", ["1", "2"]);
    return key === "1" ? await completePhoneReset(line, userId) : await resetPassword(line, userId);
  } catch (err) {
    if (!(err instanceof Nav)) throw err;
    return false;
  }
}

/**
 * איפוס סיסמה מתפריט העזרה (ב4). חשבון חסום: אין איפוס, כמו באתר. קוד במייל נשלח רק לדואר מאומת.
 * התפריט וההשמעה זהים לכולם: שיחה אינה מגלה לפני התחברות אם יש בחשבון דואר מאומת.
 * בלי דואר מאומת לא נשלח קוד, והמתקשר מגיע לפנייה להנהלה אחרי ניסיונות הקוד (או בבחירת 3).
 * 1 = צינתוק למספר הרשום (הקוד מוקש באותה שיחה או בחיוג חוזר), 2 = קוד במייל, 3 = הנהלה.
 * מחזיר true רק אם הסיסמה הוחלפה (ההנחיה הבאה היא "הסיסמה הוחלפה, להתחברות הקישו אותה")
 */
export async function resetPassword(line: Line, userId: string): Promise<boolean> {
  const { d } = line;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true, email: true, emailVerifiedAt: true } });
  if (user.status === "BLOCKED") {
    d.say(G.forbidden);
    return false;
  }
  const email = user.email && user.emailVerifiedAt ? user.email : null;
  for (;;) {
    const key = await d.menu(
      "לקבלת קוד בשיחת טלפון הקישו 1, לקבלת קוד בדואר האלקטרוני הרשום הקישו 2, לפנייה להנהלה הקישו 3, לחזרה כוכבית",
      ["1", "2", "3"],
    );
    if (key === "3") {
      await resetInquiry(line, userId);
      return false;
    }
    if (key === "1") {
      if (await sendPhoneCode(line, userId)) return await completePhoneReset(line, userId, CODE_SENT);
      continue;
    }

    if (email) await send(userId, email, "RESET");
    d.say("אם רשום דואר אלקטרוני בחשבון, נשלח אליו קוד");
    if ((await enterCode(line, userId, email, "RESET")) === "management") {
      await resetInquiry(line, userId);
      return false;
    }
    const password = await choosePassword(line, user.email);
    await savePassword(userId, password, "email_code");
    return true;
  }
}

/** הרשמה מהאתר שלא אומתה: קוד לדואר, ואז ממתין לאישור. לא נוצר ולא נמחק חשבון */
export async function completeSignup(line: Line, userId: string, email: string): Promise<never> {
  const { d } = line;
  try {
    const key = await d.menu("ההרשמה שלכם לא הושלמה, לשליחת קוד לדואר האלקטרוני הרשום 1, לשירות 9", ["1", "9"]);
    if (key === "1") {
      const sent = await send(userId, email, "VERIFY");
      if (sent.outcome !== "sent" && sent.outcome !== "cooldown") d.end("לא ניתן לשלוח קוד כרגע, נסו מאוחר יותר");
      if ((await enterCode(line, userId, email, "VERIFY")) === "ok") {
        await alertAdminsNewUser(userId);
        d.end("האימות הושלם, החשבון ממתין לאישור");
      }
    }
    await publicExtension(line, "9");
  } catch (err) {
    if (!(err instanceof Nav)) throw err;
  }
  return d.end("להתראות");
}
