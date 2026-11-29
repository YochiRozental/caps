/**
 * הגנה סבירה לטפסים ציבוריים (יצירת קשר, ביטול עסקה) מפני שליחות אוטומטיות:
 * 1. שדה פיתיון שמשתמש אמיתי לא רואה ולא ממלא.
 * 2. זמן מילוי מינימלי: הטופס שולח את רגע פתיחתו; שליחה מהירה מדי נדחית.
 * 3. הגבלת קצב לכל כתובת IP ולכל טופס, בחלון זמן נע (בזיכרון התהליך; מתאפס בהפעלה מחדש).
 */

export const FORM_MIN_FILL_MS = 3000;
export const FORM_RATE_LIMIT = { max: 5, windowMs: 10 * 60_000 };

export type FormGuardResult =
  | { ok: true }
  /** בוט (שדה פיתיון מולא): מחזירים תשובת הצלחה בלי לשלוח, כדי לא ללמד אותו לעקוף */
  | { ok: false; bot: true }
  | { ok: false; bot: false; status: 429; error: string };

const hits = new Map<string, number[]>();

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export function checkPublicForm(
  request: Request,
  input: { form: string; honeypot?: string; startedAt?: unknown },
  now: number = Date.now(),
): FormGuardResult {
  if (input.honeypot) return { ok: false, bot: true };

  const startedAt = typeof input.startedAt === "number" ? input.startedAt : NaN;
  if (!Number.isFinite(startedAt) || now - startedAt < FORM_MIN_FILL_MS) {
    return { ok: false, bot: false, status: 429, error: "השליחה מהירה מדי. נא להמתין מספר שניות ולנסות שוב." };
  }

  const key = `${input.form}:${clientIp(request)}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < FORM_RATE_LIMIT.windowMs);
  if (recent.length >= FORM_RATE_LIMIT.max) {
    hits.set(key, recent);
    return { ok: false, bot: false, status: 429, error: "נשלחו פניות רבות בזמן קצר. נא לנסות שוב מאוחר יותר או לפנות אלינו בטלפון או בדוא\"ל." };
  }
  recent.push(now);
  hits.set(key, recent);
  return { ok: true };
}

/** לבדיקות בלבד */
export function resetFormGuard() {
  hits.clear();
}
