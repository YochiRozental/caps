import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { passwordPolicyError } from "@/lib/password-policy";
import { recordLoginSuccess } from "@/lib/login-throttle";
import { recordSuccess } from "@/lib/ivr-pin/throttle";
import { writeAudit } from "@/lib/finance/audit";
import { sendPasswordChangedEmail } from "@/lib/notifications";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { allowVerifyAttempt, verifyCode, CODE_LENGTH, MAX_CODE_ATTEMPTS, type CodePurpose } from "@/lib/email-verification";
import { notifyNewUserPending } from "@/lib/new-user-alert";
import { G, Nav } from "@/ivr/engine";
import type { Line } from "@/ivr/session";
import { recordInquiry } from "@/ivr/flows/service";
import { publicExtension } from "@/ivr/flows/public";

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
async function savePassword(userId: string, password: string, proof: "temporary" | "email_code"): Promise<number> {
  const passwordHash = await hashPassword(password);
  const user = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: false, sessionVersion: { increment: 1 } },
      select: { email: true, name: true, emailVerifiedAt: true, sessionVersion: true },
    });
    if (proof === "email_code" && !updated.emailVerifiedAt) await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    await writeAudit(tx, { action: "PASSWORD_CHANGED_BY_PHONE", userId, entityType: "User", entityId: userId, outcome: "ok", reason: proof });
    return updated;
  });
  await recordSuccess(prisma, "IVR_LOGIN", userId);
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

/**
 * איפוס סיסמה מתפריט העזרה (ב4). חשבון חסום: אין איפוס, כמו באתר. קוד נשלח רק לדואר מאומת.
 * התפריט וההשמעה זהים לכולם: שיחה אינה מגלה לפני התחברות אם יש בחשבון דואר מאומת.
 * בלי דואר מאומת לא נשלח קוד, והמתקשר מגיע לפנייה להנהלה אחרי ניסיונות הקוד (או בבחירת 2).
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
  const key = await d.menu("לקבלת קוד לדואר האלקטרוני הרשום הקישו 1, לפנייה להנהלה 2, לחזרה כוכבית", ["1", "2"]);
  if (key === "2") {
    await resetInquiry(line, userId);
    return false;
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
