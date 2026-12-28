import NextAuth, { type NextAuthRequest } from "next-auth";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import { authConfig } from "@/auth.config";
import { buildStagingUrl, GATE_COOKIE_NAME, LOGIN_PAGE_PATH, SERVICE_KEY_HEADER, type StagingGateEnv } from "@/lib/staging-gate/config";
import { decideStagingGate } from "@/lib/staging-gate/evaluate";
import { safeInternalPath } from "@/lib/safe-path";
import { closureGate } from "@/lib/shabbat/gate";
import { prisma } from "@/lib/prisma";
import { COMPLETE_PROFILE_PATH, isOpenDuringSignup, readSignupState, VERIFY_EMAIL_PATH } from "@/lib/signup-gate";

const { auth } = NextAuth(authConfig);

/** נתיבים שלוגיקת ההתחברות המקורית (NextAuth) נועד לרוץ עליהם — ללא שינוי בהתנהגות הקיימת */
const AUTH_HANDLED_PATHS = [/^\/$/, /^\/booking(\/|$)/, /^\/admin(\/|$)/, /^\/login$/, /^\/register$/, /^\/account-status$/, /^\/complete-profile$/, /^\/change-password$/, /^\/profile$/, /^\/verify-email$/];
const isAuthHandledPath = (pathname: string) => AUTH_HANDLED_PATHS.some((re) => re.test(pathname));

// חתימה מפורשת עם שני פרמטרים (ולא פרמטר יחיד), כדי לאלץ TypeScript לבחור את ה-overload של middleware
// (NextAuthMiddleware) ולא את זה של Route Handler - כדי שאפשר יהיה לקרוא לפונקציה הזו עם NextFetchEvent למטה
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- הפרמטר השני נדרש לבחירת ה-overload
const authMiddleware = auth(async (req: NextAuthRequest, _event: NextFetchEvent) => {
  const { pathname } = req.nextUrl;
  const isLoggedIn = !!req.auth;
  const isAdmin = req.auth?.user?.role === "ADMIN";

  // סיסמה זמנית (שהוגדרה ע"י מנהל) — חובה להחליף לפני כל שימוש אחר
  if (isLoggedIn && req.auth?.user?.mustChangePassword) {
    if (pathname === "/change-password") return NextResponse.next();
    return NextResponse.redirect(new URL("/change-password", req.url));
  }
  if (pathname === "/change-password") {
    return NextResponse.redirect(new URL(isLoggedIn ? "/" : "/login", req.url));
  }

  // משתמש מחובר שכתובתו טרם אומתה (Google שאינו מהימן): עד האימות רק מסך האימות. ה-API חוסם פעולות עסקיות גם בלי זה (בדיקה בשרת מול המסד)
  if (
    isLoggedIn &&
    req.auth?.user?.emailConfirmed === false &&
    !isAdmin &&
    pathname !== VERIFY_EMAIL_PATH &&
    (pathname.startsWith("/booking") || pathname.startsWith("/profile") || pathname === "/complete-profile") &&
    !(await readSignupState(prisma, req.auth.user.id))?.emailVerified
  ) {
    return NextResponse.redirect(new URL("/verify-email", req.url));
  }
  if (pathname === "/verify-email" && !isLoggedIn) {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // מנהל רואה רק את אזור הניהול
  if (isAdmin && !pathname.startsWith("/admin")) {
    return NextResponse.redirect(new URL("/admin", req.url));
  }

  if (pathname.startsWith("/admin") && (!isLoggedIn || !isAdmin)) {
    const url = new URL(isLoggedIn ? "/booking" : "/login", req.url);
    if (!isLoggedIn) url.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(url);
  }

  // עמוד הזמנת החדר (/booking) פתוח לכולם; ההתחברות והפרטים נבדקים רק בעת ההזמנה בפועל
  if (pathname.startsWith("/booking") && pathname !== "/booking" && pathname !== "/booking/") {
    if (!isLoggedIn) {
      const url = new URL("/login", req.url);
      url.searchParams.set("callbackUrl", pathname);
      return NextResponse.redirect(url);
    }
    // סטטוס האישור ב-session עלול להיות ישן (נשמר ב-JWT), לכן הוא נאכף בשרת מול מסד הנתונים בעת ההזמנה
  }

  // השלמת פרטים דורשת התחברות (גם למשתמש שטרם אושר)
  if (pathname.startsWith("/complete-profile") && !isLoggedIn) {
    const url = new URL("/login", req.url);
    url.searchParams.set("callbackUrl", pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }

  if (pathname.startsWith("/profile") && !isLoggedIn) {
    const url = new URL("/login", req.url);
    url.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
});

/**
 * שער השלמת הרשמה (ראו signup-gate). רץ ב-Node על כל נתיב. נבדק מול המסד רק למשתמש מחובר שה-Session שלו אינו מאושר
 * או שטרם אומת. מחזיר תשובת חסימה, או null להמשך הרגיל.
 */
const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

async function signupGate(req: NextRequest): Promise<NextResponse | null> {
  const { pathname, search } = req.nextUrl;
  if (isOpenDuringSignup(pathname, req.method)) return null;
  const cookie = req.cookies.getAll().find((c) => SESSION_COOKIE.test(c.name));
  if (!cookie) return null;
  const token = await getToken({ req, secret: process.env.AUTH_SECRET, secureCookie: cookie.name.startsWith("__Secure-") });
  if (!token?.id || token.role === "ADMIN" || (token.status === "APPROVED" && token.ev !== false)) return null;

  const state = await readSignupState(prisma, token.id as string);
  if (!state?.redirectTo) return null;
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "יש להשלים את ההרשמה לפני המשך השימוש", code: "SIGNUP_INCOMPLETE" }, { status: 403 });
  }
  const url = new URL(state.redirectTo, req.url);
  // היעד המקורי נשמר לאחר ההשלמה
  if (state.redirectTo === COMPLETE_PROFILE_PATH && /^\/(booking|profile|account-status)(\/|$)/.test(pathname)) {
    url.searchParams.set("next", safeInternalPath(pathname + search, "/booking"));
  }
  return NextResponse.redirect(url);
}

/**
 * שער Staging: רץ לפני לוגיקת ההתחברות הרגילה של האתר, על כל נתיב (עמודים ו-API כאחד). כבוי כברירת מחדל -
 * ראו src/lib/staging-gate/config.ts לתנאים המדויקים להפעלתו. כשהוא לא פעיל (המצב הנוכחי, גם ב-Staging כרגע
 * וגם תמיד ב-Production) ההתנהגות זהה לחלוטין לקודם.
 */
export default async function proxy(req: NextRequest, event: NextFetchEvent) {
  // שבת וחג קודמים לכל: בזמן הסגירה אין שער, התחברות, עמודים או API (מלבד ההחרגות שב-closureGate)
  const closed = closureGate(req);
  if (closed) return closed;

  const { pathname } = req.nextUrl;
  const decision = await decideStagingGate({
    hostname: req.nextUrl.hostname,
    pathname,
    cookieValue: req.cookies.get(GATE_COOKIE_NAME)?.value,
    serviceKeyHeader: req.headers.get(SERVICE_KEY_HEADER),
  });

  if (decision === "denied") {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });
    }
    const loginUrl = buildStagingUrl(LOGIN_PAGE_PATH, process.env as StagingGateEnv, req.url);
    loginUrl.searchParams.set("next", safeInternalPath(pathname + req.nextUrl.search, "/"));
    return NextResponse.redirect(loginUrl);
  }

  const blocked = await signupGate(req);
  if (blocked) return blocked;

  if (isAuthHandledPath(pathname)) {
    return authMiddleware(req, event);
  }
  return NextResponse.next();
}

export const config = {
  // כל נתיב חוץ מנכסי Next הפנימיים (קבצי האתר של NextAuth, booking וכו' מסוננים בפנים, לפי isAuthHandledPath)
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico).*)"],
};
