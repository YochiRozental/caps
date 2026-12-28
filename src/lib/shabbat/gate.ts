/**
 * סגירת האתר בשבת וביום טוב. רץ ב-proxy לפני כל דבר אחר (שער Staging, התחברות, עמודים ו-API), ולכן חל גם על
 * מנהל, על משתמש מחובר ועל קישור ישיר.
 *
 * מה נשאר פתוח, ורק זה:
 *  - התראות ספק התשלומים (/api/payments/webhook/*): הנתיב מאמת חתימה ושולף את הסטטוס מהספק בעצמו.
 *  - המשימות המתוזמנות (/api/cron/*): מחייבות CRON_SECRET.
 *  - robots.txt, sitemap.xml ונכסים ציבוריים (לוגו, אייקונים): לאינדוקס ולמסך הסגירה.
 * אלה אינם מאפשרים ליצור הזמנה: גם בתוכם חלות מגבלות השבת (shabbat/rules).
 *
 * SEO: התשובה היא 503 עם Retry-After — כך מנועי חיפוש מבינים שהסגירה זמנית ואינם מסירים או מחליפים את העמודים.
 */
import { NextResponse, type NextRequest } from "next/server";
import { isKnownNonProductionHost, type StagingGateEnv } from "@/lib/staging-gate/config";
import { closedPageHtml, CLOSURE_STATUS_PATH } from "@/lib/shabbat/screen";
import { currentClosure, nextClosure, type ClosureState } from "@/lib/shabbat/times";

const OPEN_DURING_CLOSURE = [
  /^\/api\/payments\/webhook\/[a-z0-9-]+$/,
  /^\/api\/cron\/(payment-recovery|shift-billing)$/,
  /^\/(robots\.txt|sitemap\.xml)$/,
  /^\/(icon|apple-icon|opengraph-image|twitter-image)\.png$/,
  /^\/brand\/[A-Za-z0-9._-]+$/,
];

/**
 * בדיקה בסביבה שאינה Production בלבד: עוגייה עם מועד סיום (אלפיות שנייה) מדמה סגירה בדפדפן הזה. היא יכולה רק לסגור,
 * לעולם לא לפתוח. ב-Production מתעלמים ממנה.
 */
export const TEST_CLOSURE_COOKIE = "closure-test-until";

function testClosure(req: NextRequest, now: Date): ClosureState | null {
  const until = Number(req.cookies.get(TEST_CLOSURE_COOKIE)?.value);
  if (!(until > now.getTime())) return null;
  if (!isKnownNonProductionHost(req.nextUrl.hostname, process.env as StagingGateEnv)) return null;
  return { closed: true, closure: { start: now, end: new Date(until), firstDate: "", lastDate: "", kind: "SHABBAT", holidays: [] } };
}

/** כמה זמן עד שהמצב משתנה (לפתיחה או לסגירה), כדי שדף פתוח בדפדפן יתעדכן בזמן */
function changesInMs(state: ClosureState, now: Date): number {
  try {
    const at = state.closed ? state.closure?.end : nextClosure(now).start;
    return at ? Math.max(0, at.getTime() - now.getTime()) : 60_000;
  } catch {
    return 60_000;
  }
}

/** תשובת החסימה, או null להמשך הרגיל */
export function closureGate(req: NextRequest, now: Date = new Date()): NextResponse | null {
  const { pathname } = req.nextUrl;
  const state = testClosure(req, now) ?? currentClosure(now);
  const noStore = { "Cache-Control": "no-store" };

  if (pathname === CLOSURE_STATUS_PATH) {
    return NextResponse.json({ closed: state.closed, changesInMs: changesInMs(state, now) }, { headers: noStore });
  }
  if (!state.closed || OPEN_DURING_CLOSURE.some((re) => re.test(pathname))) return null;

  const headers = { ...noStore, "Retry-After": String(Math.max(60, Math.ceil(changesInMs(state, now) / 1000))) };
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "האתר סגור בשבת ובחג", code: "SITE_CLOSED" }, { status: 503, headers });
  }
  return new NextResponse(closedPageHtml(state.closure), { status: 503, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}
