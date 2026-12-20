import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { cookies } from "next/headers";
import { authConfig } from "@/auth.config";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { checkSession } from "@/lib/session-version";
import { isLoginAllowed, recordLoginFailure, recordLoginSuccess } from "@/lib/login-throttle";
import { clientIp } from "@/lib/client-ip";
import { mustVerifyEmail } from "@/lib/email-verification-policy";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { GOOGLE_LINK_COOKIE, GOOGLE_PROVIDER, readLinkIntent, resolveGoogleLogin } from "@/lib/google-auth";

/** סיסמה נכונה אבל כתובת המייל טרם אומתה: נשלח קוד והלקוח עובר למסך האימות (הקוד באתר: ?code=email_not_verified) */
class EmailNotVerified extends CredentialsSignin {
  code = "email_not_verified";
}

/** חריגה מתקרת הניסיונות (התשובה זהה לאימייל רשום ושאינו רשום) */
class TooManyAttempts extends CredentialsSignin {
  code = "too_many_attempts";
}

/** Google מופעל רק כשהמפתחות מוגדרים בסביבה (AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET) — בלעדיהם הכפתור לא מופיע */
const googleEnabled = !!(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  pages: { ...authConfig.pages, error: "/login" },
  callbacks: {
    ...authConfig.callbacks,
    signIn: async ({ account, profile }) => {
      if (account?.provider !== GOOGLE_PROVIDER) return true;

      const cookieStore = await cookies();
      const linkUserId = readLinkIntent(cookieStore.get(GOOGLE_LINK_COOKIE)?.value);
      if (linkUserId) {
        try {
          cookieStore.delete(GOOGLE_LINK_COOKIE);
        } catch {
          // ה-cookie קצר-חיים וחתום; אי-מחיקה אינה מסוכנת
        }
      }

      try {
        const result = await resolveGoogleLogin(
          {
            sub: account.providerAccountId,
            email: profile?.email,
            emailVerified: profile?.email_verified === true,
            givenName: profile?.given_name as string | undefined,
            familyName: profile?.family_name as string | undefined,
            name: profile?.name,
            hd: typeof profile?.hd === "string" ? profile.hd : null,
          },
          linkUserId
        );
        if (result.ok) return true;
        return `${linkUserId ? "/profile" : "/login"}?error=${result.error}`;
      } catch (error) {
        // לא נרשמים tokens/פרופיל — רק סוג השגיאה
        console.error("[google-auth] sign-in failed:", error instanceof Error ? error.name : "unknown");
        return `${linkUserId ? "/profile" : "/login"}?error=google_failed`;
      }
    },
    jwt: async (params) => {
      const { token, account } = params;
      if (account?.provider === GOOGLE_PROVIDER) {
        // נתוני ה-session נלקחים תמיד ממשתמש המסד המקושר ל-sub, לעולם לא מפרופיל Google
        const linked = await prisma.oAuthAccount.findUnique({
          where: { provider_providerAccountId: { provider: GOOGLE_PROVIDER, providerAccountId: account.providerAccountId } },
          select: { user: { select: { id: true, role: true, status: true, mustChangePassword: true, sessionVersion: true, email: true, emailVerifiedAt: true } } },
        });
        if (!linked) throw new Error("google account not linked");
        token.id = linked.user.id;
        token.role = linked.user.role;
        token.status = linked.user.status;
        token.mustChangePassword = linked.user.mustChangePassword;
        token.sv = linked.user.sessionVersion;
        token.ev = !!linked.user.emailVerifiedAt || !linked.user.email;
        return token;
      }
      const refreshed = await authConfig.callbacks!.jwt!(params);
      // התחברות חדשה (user קיים) נושאת את הגרסה והנתונים העדכניים. בכל קריאה אחרת בודקים מול המסד: אחרי החלפת/איפוס סיסמה, חסימה או שינוי תפקיד
      // הגרסה עלתה, ו-null מוחק את עוגיית ה-Session (Auth.js). אחרת role/status/mustChangePassword מתרעננים מהמסד ולא נשארים ישנים ב-JWT.
      // לא נבדק ב-middleware (Edge, בלי מסד); ההרשאות נאכפות ב-Node (requireAdmin ושאר השערים קוראים מהמסד).
      if (!params.user && refreshed?.id) {
        const check = await checkSession(prisma, refreshed.id as string, refreshed.sv as number | undefined);
        if (check.state === "revoked") return null;
        if (check.state === "ok") {
          refreshed.role = check.claims.role;
          refreshed.status = check.claims.status;
          refreshed.mustChangePassword = check.claims.mustChangePassword;
          refreshed.name = check.claims.name;
          refreshed.email = check.claims.email;
          // רק מ-false ל-true (אימות הושלם): טוקן ישן בלי ev נשאר ללא חסימה עד ההתחברות הבאה
          if (refreshed.ev === false && check.claims.emailVerified) refreshed.ev = true;
        }
      }
      return refreshed;
    },
  },
  providers: [
    ...(googleEnabled
      ? [
          Google({
            // רק openid/email/profile; בלי prompt קבוע (Google בוחר לפי ה-session בדפדפן; קישור חשבון מבקש select_account בנפרד). אין קישור אוטומטי לפי אימייל (allowDangerousEmailAccountLinking כבוי)
            authorization: { params: { scope: "openid email profile" } },
          }),
        ]
      : []),
    Credentials({
      credentials: {
        email: { label: "אימייל", type: "email" },
        password: { label: "סיסמה", type: "password" },
      },
      authorize: async (credentials, request) => {
        const email = credentials?.email as string | undefined;
        const password = credentials?.password as string | undefined;
        if (!email || !password) return null;
        const ip = clientIp(request.headers);

        // תקרות כשלונות לפי (אימייל+IP), לפי אימייל ולפי IP (ראו login-throttle): נבדקות לפני ההשוואה, וזהות לאימייל רשום ולא רשום
        if (!(await isLoginAllowed(prisma, email, ip))) throw new TooManyAttempts();

        const user = await prisma.user.findUnique({
          where: { email: email.toLowerCase().trim() },
        });
        // השוואת bcrypt מתבצעת תמיד (גם בלי משתמש או בלי סיסמה, מול hash דמה): זמן התגובה אינו חושף אילו חשבונות קיימים
        const isValid = await verifyPassword(password, user?.passwordHash);
        if (!user || !isValid) {
          await recordLoginFailure(prisma, email, ip);
          return null;
        }
        await recordLoginSuccess(prisma, email, ip);

        // הוכחת בעלות על המייל נדרשת לפני כניסה: הרשמה שטרם אומתה, ולקוח ותיק בלי הוכחה (פעם אחת). מנהלים פטורים (ראו המדיניות).
        // הסיסמה כבר הוכחה, ולכן אפשר לשלוח עכשיו קוד. כישלון שליחה לא חושף דבר: המסך מאפשר שליחה חוזרת
        if (mustVerifyEmail(user)) {
          await sendVerificationCode(prisma, { userId: user.id, email: user.email!, ip });
          throw new EmailNotVerified();
        }

        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: user.status,
          mustChangePassword: user.mustChangePassword,
          sessionVersion: user.sessionVersion,
          emailConfirmed: !!user.emailVerifiedAt || !user.email,
        };
      },
    }),
  ],
});
