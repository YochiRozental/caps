import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { consumeWindowedQuota } from "@/lib/db-rate-limit";
import { createPhoneRegistration } from "@/lib/registration";
import { normalizeIdNumber } from "@/lib/profile";
import { isValidIsraeliId } from "@/lib/validators";
import { createInquiry } from "@/lib/line-inquiries";
import { notifyNewUserPending } from "@/lib/new-user-alert";
import { LEGAL_NOTICES } from "@/content/legal/notices";
import { Nav } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Line } from "@/ivr/session";
import { documentOf, sectionText } from "@/ivr/flows/legal";
import { choosePassword } from "@/ivr/flows/password";
import { RECORDINGS_PATH } from "@/ivr/flows/service";

/** ב8: שלושה ניסיונות ביום למספר, ותקרה שעתית כללית */
export const PHONE_REGISTER_LIMITS = {
  phone: { max: 3, windowMs: 24 * 60 * 60_000 },
  all: { max: 30, windowMs: 60 * 60_000 },
} as const;

/** שם שזוהה בדיבור: אותיות, רווח וגרש בלבד */
export function cleanName(raw: string | null): string | null {
  const name = (raw ?? "").replace(/[^\p{L}' -]/gu, " ").replace(/\s+/g, " ").trim();
  return name.length >= 2 && name.length <= 30 ? name : null;
}

/** שם בזיהוי דיבור עם אישור. אחרי שלושה כשלים: הקלטה, וההנהלה משלימה */
async function askName(line: Line, prompt: string): Promise<{ name: string | null; recording?: string }> {
  const { d } = line;
  for (let attempt = 0; attempt < 3; attempt++) {
    const name = cleanName(await d.speech(attempt ? "לא הצלחנו להבין, אמרו שוב, לאט וברור" : prompt));
    if (!name) continue;
    if ((await d.menu(`שמעתי ${name}, לאישור 1, לאמירה חוזרת 2`, ["1", "2"])) === "1") return { name };
  }
  const recording = await d.record(`${prompt}, וסיימו בסולמית`, RECORDINGS_PATH, `name-${Date.now()}`);
  return { name: null, recording: recording ?? undefined };
}

async function askId(line: Line): Promise<string> {
  const { d } = line;
  let invalid = 0;
  for (;;) {
    const digits = await d.number("הקישו את מספר הזהות, תשע ספרות, וסולמית", 9, (raw) => raw);
    if (digits.length !== 9 || !isValidIsraeliId(normalizeIdNumber(digits))) {
      if (++invalid >= 3) throw new Nav("back");
      d.say("מספר הזהות אינו תקין, נסו שוב");
      continue;
    }
    if ((await d.menu(`הקשתם ${say.spell(digits)}, לאישור 1, להקשה מחדש 2`, ["1", "2"])) === "1") return digits;
  }
}

/** שמיעת מסמך שלם ברצף סעיפים; אפשר לעצור בכוכבית */
async function hearDocument(line: Line, key: "terms" | "privacy") {
  const { d } = line;
  try {
    for (const section of documentOf(key).sections) await d.menu(`${sectionText(section)}, לסעיף הבא 1`, ["1"]);
    d.say("סוף המסמך");
  } catch (err) {
    if (!(err instanceof Nav) || err.to !== "back") throw err;
  }
}

/** שלוחה 1 למספר לא רשום. לפני האישור הסופי לא נשמר דבר */
export async function register(line: Line): Promise<void> {
  const { d, phone } = line;
  if (!phone) return;
  await d.menu("ההרשמה נמשכת כשלוש דקות, הכינו את מספר הזהות, להמשך 1, לחזרה כוכבית", ["1"]);

  const subject = createHash("sha256").update(`phone-register:${phone}`).digest("hex");
  if (
    !(await consumeWindowedQuota(prisma, { scope: "PHONE_REGISTER", subject, ...PHONE_REGISTER_LIMITS.phone })) ||
    !(await consumeWindowedQuota(prisma, { scope: "PHONE_REGISTER_ALL", subject: "*", ...PHONE_REGISTER_LIMITS.all }))
  ) {
    d.say("לא ניתן להירשם כרגע, לשירות לקוחות 9");
    return;
  }

  await d.menu(`${LEGAL_NOTICES.accountPrivacy}, להמשך 1`, ["1"]);
  if ((await d.menu("אם אתם בני 18 ומעלה הקישו 1, אם לא 2", ["1", "2"])) === "2") d.end("ההרשמה מיועדת לבני 18 ומעלה, להתראות");
  for (;;) {
    const key = await d.menu(
      "ההרשמה מחייבת הסכמה לתקנון וקריאה של מדיניות הפרטיות, לשמיעת התקנון 2, לשמיעת מדיניות הפרטיות 3, אם קראתם או שמעתם ואתם מסכימים, הקישו 1",
      ["1", "2", "3"],
    );
    if (key === "1") break;
    await hearDocument(line, key === "2" ? "terms" : "privacy");
  }

  const name = async () => {
    const first = await askName(line, "אמרו את שמכם הפרטי אחרי הצפצוף");
    const last = await askName(line, "אמרו את שם המשפחה");
    return { first, last };
  };
  let names = await name();
  let idNumber = await askId(line);
  let password = await choosePassword(line, null);

  for (;;) {
    const full = [names.first.name, names.last.name].filter(Boolean).join(" ");
    const key = await d.menu(
      `נרשמים ${full ? `בשם ${full}, ` : ""}זהות המסתיימת ב${say.spell(idNumber.slice(-4))}, לשליחה 1, לתיקון 2, לביטול 3`,
      ["1", "2", "3"],
    );
    if (key === "3") {
      d.say("הפעולה בוטלה, לא בוצע שינוי");
      return;
    }
    if (key === "1") break;
    const fix = await d.menu("לתיקון השם 1, הזהות 2, הסיסמה 3", ["1", "2", "3"]);
    if (fix === "1") names = await name();
    else if (fix === "2") idNumber = await askId(line);
    else password = await choosePassword(line, null);
  }

  const result = await createPhoneRegistration(prisma, {
    firstName: names.first.name,
    lastName: names.last.name,
    phone,
    idNumber: normalizeIdNumber(idNumber),
    passwordHash: await hashPassword(password),
  });
  if (result.kind === "exists") {
    // לא מגלים דבר על החשבון הקיים. ההנהלה מאמתת זהות ומטפלת
    await createInquiry({ kind: "EXISTING_ID", callerPhone: phone, detail: `זהות המסתיימת ב-${idNumber.slice(-4)}` });
    d.say("לא ניתן להשלים את ההרשמה בטלפון, לשירות לקוחות 9");
    return;
  }

  const recordings = [names.first.recording, names.last.recording].filter(Boolean);
  if (!names.first.name || !names.last.name) {
    await createInquiry({ kind: "REGISTRATION_NAME", userId: result.userId, callerPhone: phone, recordingPath: recordings[0], detail: recordings.join(" , ") });
  }
  await notifyNewUserPending({ userId: result.userId, requestUrl: process.env.AUTH_URL ?? "http://localhost" });
  d.end("ההרשמה התקבלה וממתינה לאישור, נודיע לכם כשהחשבון יאושר, להתראות");
}
