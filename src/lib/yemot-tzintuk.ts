/**
 * צינתוק אימות של ימות המשיח (RunTzintuk עם callerId=RAND). ימות בוחרת מספר מחייג אקראי ומחזירה בתשובה את הקוד
 * (verifyCode) = ארבע הספרות האחרונות של אותו מספר. הקוד אינו נוצר אצלנו.
 *
 * מפתח ייעודי, `YEMOT_TZINTUK_API_KEY`, מוגבל בפאנל של ימות לשירות RunTzintuk בלבד. אסור להשתמש בו לדבר אחר, ואסור
 * להשתמש כאן במפתחות האחרים (הורדה, הקלטות, טוקן שיחות או מפתח הזיהוי של הקו).
 *
 * אבטחה: המפתח והמספר נשלחים בגוף POST ולא בכתובת. שום חלק מהבקשה והתשובה (קוד, מספר, מפתח) לא נרשם בלוג ולא מוחזר
 * בשגיאה: רק סיווג כללי של התקלה.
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

export type TzintukResult = { ok: true; code: string } | { ok: false; reason: "network" | "rejected" | "no_code" };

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
  if (!res.ok) return { ok: false, reason: "rejected" };
  const body: unknown = await res.json().catch(() => null);
  const status = typeof body === "object" && body !== null ? (body as { responseStatus?: unknown }).responseStatus : undefined;
  if (typeof status === "string" && status.toUpperCase() !== "OK") return { ok: false, reason: "rejected" };
  const code = extractVerifyCode(body);
  return code ? { ok: true, code } : { ok: false, reason: "no_code" };
}
