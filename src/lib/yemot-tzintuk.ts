/**
 * צינתוק אימות של ימות המשיח (RunTzintuk עם callerId=RAND). ימות בוחרת מספר מחייג אקראי ומחזירה בתשובה את הקוד
 * (verifyCode) = ארבע הספרות האחרונות של אותו מספר. הקוד אינו נוצר אצלנו.
 *
 * מפתח ייעודי, `YEMOT_TZINTUK_API_KEY`, מוגבל בפאנל של ימות לשירות RunTzintuk בלבד. אסור להשתמש בו לדבר אחר, ואסור
 * להשתמש כאן במפתחות האחרים (הורדה, הקלטות, טוקן שיחות או מפתח הזיהוי של הקו).
 *
 * אבטחה: המפתח והמספר נשלחים בגוף POST ולא בכתובת. קוד, מספר ומפתח לא נרשמים בלוג. בתקלה מוחזר לאבחון רק מצב
 * ה-HTTP, ‏responseStatus, ‏messageCode והודעת השגיאה של ימות אחרי ניקוי (ראו failureDetail), ולא גוף התשובה.
 */
const ENDPOINT = "https://www.call2all.co.il/ym/api/RunTzintuk";
const TIMEOUT_MS = 8000;

type Env = Record<string, string | undefined>;

export const tzintukKey = (env: Env = process.env) => env.YEMOT_TZINTUK_API_KEY?.trim() || "";
/** מפתח ה-HMAC של הקוד השמור (לפחות 32 תווים). בלעדיו אין איפוס בצינתוק */
export const phoneResetPepper = (env: Env = process.env) => env.PHONE_RESET_PEPPER?.trim() || "";

/** האיפוס בצינתוק פעיל רק כשהכול מוגדר: מתג, מפתח ימות ומפתח HMAC. כשל סגור */
export function tzintukResetEnabled(env: Env = process.env): boolean {
  return env.PHONE_RESET_TZINTUK_ENABLED === "true" && tzintukKey(env) !== "" && phoneResetPepper(env).length >= 32;
}

export type TzintukResult = { ok: true; code: string } | { ok: false; reason: "network" | "rejected" | "no_code"; detail?: string; /** ימות השיבה במפורש שהבקשה נדחתה: לא יצא צינתוק */ notSent?: boolean };

/** מחפש verifyCode (בכל רמת מקוננות, בלי תלות באותיות גדולות) ומחזיר ארבע ספרות, או null */
export function extractVerifyCode(payload: unknown, depth = 0): string | null {
  if (typeof payload !== "object" || payload === null || depth > 3) return null;
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (key.toLowerCase() === "verifycode") {
      if (typeof value === "string" && /^\d{4}$/.test(value.trim())) return value.trim();
      // מספר שאיבד אפסים מובילים
      if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 9999) return String(value).padStart(4, "0");
      return null;
    }
  }
  for (const value of Object.values(payload as Record<string, unknown>)) {
    const nested = extractVerifyCode(value, depth + 1);
    if (nested) return nested;
  }
  return null;
}

/**
 * שדה טקסט מתשובת שגיאה, בטוח ללוג: בלי הסודות שנשלחו, בלי רצף של ארבע ספרות ומעלה (מספר או קוד; קוד שגיאה קצר
 * נשאר), בלי מחרוזות ארוכות שנראות כמו מפתח, ומקוצר
 */
function safeText(value: unknown, secrets: string[]): string {
  if (typeof value !== "string" && typeof value !== "number") return "-";
  let text = String(value);
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "***");
  return text.replace(/[A-Za-z0-9_+=:.-]{16,}/g, "***").replace(/\d(?:[\s-]?\d){3,}/g, "#").replace(/\s+/g, " ").trim().slice(0, 160) || "-";
}

/** פרטי הדחייה לאבחון. שמות השדות בלבד (לא ערכים) מראים תשובה במבנה לא צפוי */
function failureDetail(httpStatus: number, body: unknown, secrets: string[]): string {
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const names = Object.keys(fields).map((key) => safeText(key, secrets)).join(",").slice(0, 160) || "-";
  return `http=${httpStatus} status=${safeText(fields.responseStatus, secrets)} code=${safeText(fields.messageCode, secrets)} message="${safeText(fields.message, secrets)}" fields=${names}`;
}

/** שולח צינתוק אימות למספר (0XXXXXXXXX) ומחזיר את הקוד שימות דיווחה עליו */
export async function sendVerifyTzintuk(phone: string, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<TzintukResult> {
  let res: Response;
  try {
    res = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tzintukKey(env), phones: phone, callerId: "RAND" }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "network" };
  }
  const body: unknown = await res.json().catch(() => null);
  const failed = (reason: "rejected" | "no_code") => ({ ok: false as const, reason, detail: failureDetail(res.status, body, [tzintukKey(env), phone]) });
  if (!res.ok) return failed("rejected");
  const status = typeof body === "object" && body !== null ? (body as { responseStatus?: unknown }).responseStatus : undefined;
  if (typeof status === "string" && status.toUpperCase() !== "OK") return { ...failed("rejected"), notSent: true };
  const code = extractVerifyCode(body);
  return code ? { ok: true, code } : failed("no_code");
}
