import { isIP } from "node:net";

/**
 * כתובת הלקוח להגבלת קצב בלבד (לא להרשאה). כל התעבורה ל-Render עוברת דרך Cloudflare, שקובע בעצמו את CF-Connecting-IP
 * ודורס כל ערך שהלקוח שלח, ולכן זו הכותרת המהימנה. אחריה true-client-ip ו-x-real-ip (גם הן מהתשתית).
 * נפילה לאחור: X-Forwarded-For אינו מהימן משמאל (הלקוח יכול לשלוח ערכים משלו; Render רק מוסיף לסוף), ולכן לוקחים את הערך
 * הימני ביותר, שהוסף ע"י הפרוקסי הקרוב ולא ניתן לזיוף. כל ערך חייב להיות כתובת IP תקינה, אחרת נספר כ-"unknown".
 * מאחורי הכתובת עומדות תמיד גם הגבלות לפי אימייל ותקרה כללית שאינן תלויות בה.
 */
export function clientIp(headers: Pick<Headers, "get">): string {
  const valid = (value: string | null | undefined) => {
    const v = value?.trim();
    return v && isIP(v) ? v : null;
  };
  const trusted = valid(headers.get("cf-connecting-ip")) ?? valid(headers.get("true-client-ip")) ?? valid(headers.get("x-real-ip"));
  if (trusted) return trusted;
  const forwarded = headers.get("x-forwarded-for")?.split(",");
  return valid(forwarded?.[forwarded.length - 1]) ?? "unknown";
}
