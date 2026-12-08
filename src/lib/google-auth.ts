import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { isGoogleEmailTrusted } from "@/lib/email-verification-policy";

/**
 * התחברות/הרשמה עם Google. כללי ברזל:
 *  - הזיהוי הוא לפי Google `sub` בלבד (טבלת OAuthAccount). אימייל מקשר חשבון קיים אוטומטית רק בתנאי autoLinkExisting
 *    (Google סמכותי לכתובת, לקוח מאושר ומאומת, לא חסום ולא מחויב בהחלפת סיסמה, בלי קישור Google קיים). אחרת: קישור מפורש.
 *  - קישור לחשבון קיים אפשרי רק מתוך session מחובר + הוכחת סיסמה (ראו GOOGLE_LINK_COOKIE), ולא לחשבון מנהל.
 *  - משתמש חדש נוצר כ-CLIENT/PENDING, בלי טלפון/ת"ז/סיסמה — את החובה משלימים במסך complete-profile הקיים.
 */
export const GOOGLE_PROVIDER = "google";
export const GOOGLE_LINK_COOKIE = "caps-google-link";
const LINK_TTL_MS = 10 * 60 * 1000;

export type GoogleLoginError =
  | "google_email_unverified"
  | "google_email_exists"
  | "google_already_linked"
  | "google_link_denied"
  | "google_failed";

export type GoogleLoginResult = { ok: true; userId: string } | { ok: false; error: GoogleLoginError };

export type GoogleIdentity = {
  sub: string | undefined;
  email: string | undefined | null;
  emailVerified: boolean | undefined;
  givenName?: string | null;
  familyName?: string | null;
  name?: string | null;
  /** תביעת hd (דומיין Google Workspace) אם קיימת */
  hd?: string | null;
};

// ── אסימון כוונת קישור: נחתם ב-AUTH_SECRET, קצר-חיים, נשלח ב-cookie HttpOnly רק לדפדפן של משתמש שהוכיח סיסמה ──
function sign(payload: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET missing");
  return createHmac("sha256", secret).update(`google-link:${payload}`).digest("base64url");
}

export function createLinkIntent(userId: string, now = Date.now()) {
  const payload = `${userId}.${now + LINK_TTL_MS}`;
  return `${payload}.${sign(payload)}`;
}

/** מחזיר את userId אם האסימון חתום ובתוקף, אחרת null */
export function readLinkIntent(token: string | undefined | null, now = Date.now()): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [userId, expires, signature] = parts;
  const expected = sign(`${userId}.${expires}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  if (!Number.isFinite(Number(expires)) || Number(expires) < now) return null;
  return userId;
}

export const LINK_INTENT_MAX_AGE_SECONDS = LINK_TTL_MS / 1000;

function isUniqueViolation(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

type Db = typeof prisma;

/** סוגר את ההחלטה למשתמש המקושר: רק לקוח רגיל (לעולם לא מנהל/צוות). חסום/ממתין נכנסים כרגיל ונעצרים במסכי הסטטוס הקיימים */
async function loginLinked(db: Db, sub: string): Promise<GoogleLoginResult | null> {
  const linked = await db.oAuthAccount.findUnique({
    where: { provider_providerAccountId: { provider: GOOGLE_PROVIDER, providerAccountId: sub } },
    select: { user: { select: { id: true, role: true } } },
  });
  if (!linked) return null;
  if (linked.user.role !== "CLIENT") return { ok: false, error: "google_link_denied" };
  return { ok: true, userId: linked.user.id };
}

/**
 * קישור אוטומטי של Google לחשבון קיים עם אימייל וסיסמה. אטומי: נועל את שורת המשתמש (FOR UPDATE), בודק את התנאים מחדש בתוך הטרנזקציה
 * (כך שחסימה/שינוי תפקיד מקבילים לא עוקפים), ויוצר רק OAuthAccount. אינו משנה משתמש, סיסמה, הרשאות, סטטוס או נתונים עסקיים.
 * מחזיר null כשהחשבון אינו זכאי (המשך למסלול הקישור המפורש), או שגיאה כש-sub כבר מקושר למשתמש אחר.
 */
async function autoLinkExisting(db: Db, userId: string, sub: string, email: string): Promise<GoogleLoginResult | null> {
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { role: true, status: true, mustChangePassword: true, emailVerifiedAt: true, signupPending: true, oauthAccounts: { where: { provider: GOOGLE_PROVIDER }, select: { id: true } } },
      });
      if (!user) return null;
      const eligible =
        user.role === "CLIENT" && user.status === "APPROVED" && !user.mustChangePassword && !user.signupPending && !!user.emailVerifiedAt && user.oauthAccounts.length === 0;
      if (!eligible) return null;
      await tx.oAuthAccount.create({ data: { provider: GOOGLE_PROVIDER, providerAccountId: sub, email, userId } });
      return { ok: true as const, userId };
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // בקשה מקבילה או sub שכבר משויך: אם הוא מקושר לאותו משתמש — מתחברים; אחרת מקושר למשתמש אחר
    const raced = await loginLinked(db, sub);
    if (raced?.ok && raced.userId === userId) return raced;
    return { ok: false, error: "google_already_linked" };
  }
}

export async function resolveGoogleLogin(
  identity: GoogleIdentity,
  linkUserId: string | null,
  db: Db = prisma
): Promise<GoogleLoginResult> {
  const sub = identity.sub;
  const email = identity.email?.toLowerCase().trim();
  if (!sub) return { ok: false, error: "google_failed" };

  const existingLink = await loginLinked(db, sub);

  // ── קישור חשבון קיים (המשתמש הוכיח בעלות: session + סיסמה) ──
  if (linkUserId) {
    if (existingLink) {
      if (existingLink.ok && existingLink.userId === linkUserId) return existingLink;
      return existingLink.ok ? { ok: false, error: "google_already_linked" } : existingLink;
    }
    const target = await db.user.findUnique({
      where: { id: linkUserId },
      select: { id: true, role: true, mustChangePassword: true, email: true, emailVerifiedAt: true },
    });
    if (!target || target.role !== "CLIENT" || target.mustChangePassword) return { ok: false, error: "google_link_denied" };
    try {
      await db.oAuthAccount.create({
        data: { provider: GOOGLE_PROVIDER, providerAccountId: sub, email: email ?? null, userId: target.id },
      });
    } catch (e) {
      if (isUniqueViolation(e)) return { ok: false, error: "google_already_linked" };
      throw e;
    }
    // כתובת Google מהימנה זהה לכתובת החשבון = הוכחת בעלות על המייל (בנוסף להוכחת הסיסמה שכבר בוצעה). לעולם לא משנה כתובת
    if (!target.emailVerifiedAt && email && target.email?.toLowerCase() === email && isGoogleEmailTrusted({ email, emailVerified: identity.emailVerified, hd: identity.hd })) {
      await db.user.updateMany({ where: { id: target.id, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
    }
    return { ok: true, userId: target.id };
  }

  if (existingLink) return existingLink;

  // ── משתמש חדש ──
  if (!email || identity.emailVerified !== true) return { ok: false, error: "google_email_unverified" };

  // אימייל קיים אצלנו ללא קישור. ההתאמה אינה תלויה באותיות (חשבונות ותיקים עשויים להכיל אותיות גדולות). יותר מהתאמה אחת = עמימות: אין קישור ואין יצירה
  const trusted = isGoogleEmailTrusted({ email, emailVerified: identity.emailVerified, hd: identity.hd });
  const matches = await db.user.findMany({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, signupPending: true },
    take: 2,
  });
  if (matches.length > 1) return { ok: false, error: "google_email_exists" };
  const sameEmail = matches[0];
  if (sameEmail) {
    // בקשה מקבילה עם אותו sub כבר יצרה/קישרה את החשבון: מתחברים אליו (הזהות לפי sub גוברת על כל התאמת אימייל)
    const raced = await loginLinked(db, sub);
    if (raced) return raced;
    // קישור אוטומטי: רק לחשבון לקוח מאושר ומאומת שאין לו קישור Google, ורק כש-Google מקור סמכותי לכתובת. אחרת: מסלול הקישור המפורש
    if (trusted) {
      const linked = await autoLinkExisting(db, sameEmail.id, sub, email);
      if (linked) return linked;
      // בקשה מקבילה עם אותו sub קישרה בינתיים (הנעילה חיכתה לה): הזהות לפי sub גוברת
      const again = await loginLinked(db, sub);
      if (again) return again;
    }
    // הרשמה עצמית שטרם אומתה (אולי של מי שאינו בעל הכתובת) אינה חוסמת בעל כתובת שהוכיח בעלות דרך Google: היא נמחקת. חשבון מאומת/ותיק לעולם לא נמחק
    if (!sameEmail.signupPending || !trusted) return { ok: false, error: "google_email_exists" };
    await db.user.deleteMany({ where: { id: sameEmail.id, signupPending: true } });
  }

  const firstName = identity.givenName?.trim() || null;
  const lastName = identity.familyName?.trim() || null;
  const name = [firstName, lastName].filter(Boolean).join(" ") || identity.name?.trim() || email;
  try {
    const user = await db.user.create({
      data: {
        name,
        firstName,
        lastName,
        email,
        passwordHash: null,
        // Google מהווה הוכחת בעלות רק ל-Gmail ולחשבון Workspace (ראו isGoogleEmailTrusted); אחרת נדרש קוד אימות ב-/verify-email
        emailVerifiedAt: trusted ? new Date() : null,
        oauthAccounts: { create: { provider: GOOGLE_PROVIDER, providerAccountId: sub, email } },
      },
      select: { id: true },
    });
    return { ok: true, userId: user.id };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // בקשה מקבילה: אם היא יצרה את אותו sub — מתחברים אליו; אחרת זו התנגשות אימייל
    const raced = await loginLinked(db, sub);
    return raced ?? { ok: false, error: "google_email_exists" };
  }
}
