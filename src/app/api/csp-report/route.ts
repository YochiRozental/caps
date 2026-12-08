import { NextResponse } from "next/server";

/**
 * קליטת דוחות CSP (Report-Only). ציבורי בכוונה (הדפדפן שולח בלי Session), ולכן: גוף מוגבל בגודל, הגבלה בזיכרון לדקה, ולוג
 * מינימלי בלבד (ההנחיה שהופרה ומארח החסום, בלי נתיב, query או תוכן). אינו כותב למסד ואינו מחזיר מידע.
 */
const MAX_BODY = 8 * 1024;
const MAX_PER_MINUTE = 60;
let windowStart = 0;
let count = 0;

export async function POST(request: Request) {
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    count = 0;
  }
  if (++count > MAX_PER_MINUTE) return new NextResponse(null, { status: 204 });

  const text = (await request.text().catch(() => "")).slice(0, MAX_BODY);
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const report = (parsed["csp-report"] ?? (Array.isArray(parsed) ? (parsed[0] as { body?: unknown })?.body : null) ?? parsed) as Record<string, unknown>;
    const directive = String(report["violated-directive"] ?? report["effectiveDirective"] ?? "?").replace(/[^\w\- ]/g, "").slice(0, 40);
    const blocked = String(report["blocked-uri"] ?? report["blockedURL"] ?? "?");
    let host = blocked.replace(/[^\w.:/\-]/g, "").slice(0, 60);
    try {
      host = new URL(blocked).host || host;
    } catch {
      // inline / eval / data: נשארים כמות שהם
    }
    console.warn(`[csp-report] directive=${directive} blocked=${host}`);
  } catch {
    // דוח לא תקין: מתעלמים
  }
  return new NextResponse(null, { status: 204 });
}
