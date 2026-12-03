/**
 * כתובת הלקוח להגבלת קצב. ב-Render הכותרת X-Forwarded-For מתווספת לערכים שהלקוח עצמו שלח, ולכן הערך השמאלי בה ניתן
 * לזיוף. לכן מעדיפים כותרות שהתשתית (Cloudflare שלפני Render) קובעת בעצמה, ורק כברירת מחדל נופלים ל-X-Forwarded-For.
 * הערך משמש להגבלת קצב בלבד (לא להרשאה), ומאחוריו עומדות הגבלה לפי אימייל ותקרה כללית שאינן תלויות בכתובת.
 */
export function clientIp(headers: Pick<Headers, "get">): string {
  const trusted = headers.get("cf-connecting-ip") || headers.get("true-client-ip");
  if (trusted?.trim()) return trusted.trim();
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim() || "unknown";
}
