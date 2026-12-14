import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { consumeWindowedQuota, isWindowedQuotaExhausted, releaseWindowedQuota } from "@/lib/db-rate-limit";
import { createPhoneRegistration } from "@/lib/registration";
import { normalizeIdNumber } from "@/lib/profile";
import { isValidIsraeliId } from "@/lib/validators";
import { createInquiry, newReference } from "@/lib/line-inquiries";
import { LEGAL_NOTICES } from "@/content/legal/notices";
import { Nav } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Line } from "@/ivr/session";
import { documentOf, sectionText } from "@/ivr/flows/legal";
import { alertAdminsNewUser, choosePassword } from "@/ivr/flows/password";
import { RECORDINGS_PATH } from "@/ivr/flows/service";

/** ב8: שלוש שליחות הרשמה ביום למספר, ותקרה שעתית כללית. שיחה שנקטעה לפני השליחה אינה נספרת */
export const PHONE_REGISTER_LIMITS = {
  phone: { max: 3, windowMs: 24 * 60 * 60_000 },
  all: { max: 30, windowMs: 60 * 60_000 },
} as const;

async function recordPart(line: Line, prompt: string): Promise<string> {
  const { d } = line;
  for (let attempt = 0; attempt < 3; attempt++) {
    const file = await d.record(`${prompt}, ובסיום הקישו סולמית`, RECORDINGS_PATH, `name${newReference()}`, { min: 1, max: 15 });
    if (file) return file;
    d.say("לא נקלטה הקלטה");
  }
  throw new Nav("back");
}

/** שם פרטי ושם משפחה כהקלטות בלבד (בלי תמלול): הלקוח שומע ומאשר או מקליט מחדש. ההנהלה מקלידה את השם באישור */
async function recordName(line: Line): Promise<{ first: string; last: string }> {
  const { d } = line;
  for (;;) {
    const first = await recordPart(line, "הקליטו את שמכם הפרטי אחרי הצפצוף");
    const last = await recordPart(line, "הקליטו את שם המשפחה אחרי הצפצוף");
    let key: "1" | "2" | "3";
    do {
      d.say("זה מה שהוקלט").playback(first).playback(last);
      key = await d.menu("לאישור 1, להקלטה מחדש 2, לשמיעה חוזרת 3", ["1", "2", "3"]);
    } while (key === "3");
    if (key === "1") return { first, last };
  }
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

/** שליחה שנספרת במגבלה. null = המגבלה מוצתה; תקלה בשמירה מחזירה את הניסיון */
async function submit(
  limits: Parameters<typeof consumeWindowedQuota>[1][],
  input: Parameters<typeof createPhoneRegistration>[1],
) {
  const taken: typeof limits = [];
  let done = false;
  try {
    for (const limit of limits) {
      if (!(await consumeWindowedQuota(prisma, limit))) return null;
      taken.push(limit);
    }
    const result = await createPhoneRegistration(prisma, input);
    done = true;
    return result;
  } finally {
    if (!done) for (const limit of taken) await releaseWindowedQuota(prisma, limit);
  }
}

/** שלוחה 1 למספר לא רשום. לפני האישור הסופי לא נשמר דבר */
export async function register(line: Line): Promise<void> {
  const { d, phone } = line;
  if (!phone) return;
  await d.menu("ההרשמה נמשכת כשלוש דקות, הכינו את מספר הזהות, להמשך 1, לחזרה כוכבית", ["1"]);

  const subject = createHash("sha256").update(`phone-register:${phone}`).digest("hex");
  const limits = [
    { scope: "PHONE_REGISTER", subject, ...PHONE_REGISTER_LIMITS.phone },
    { scope: "PHONE_REGISTER_ALL", subject: "*", ...PHONE_REGISTER_LIMITS.all },
  ];
  // כאן רק בודקים. הספירה בשליחה, כדי שתקלה או ניתוק באמצע לא ינצלו ניסיון
  for (const limit of limits) {
    if (await isWindowedQuotaExhausted(prisma, limit)) {
      d.say("לא ניתן להירשם כרגע, לשירות לקוחות 9");
      return;
    }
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

  let names = await recordName(line);
  let idNumber = await askId(line);
  let password = await choosePassword(line, null);

  for (;;) {
    const key = await d.menu(
      `נרשמים עם השם שהוקלט, זהות המסתיימת ב${say.spell(idNumber.slice(-4))}, לשליחה 1, לתיקון 2, לביטול 3`,
      ["1", "2", "3"],
    );
    if (key === "3") {
      d.say("הפעולה בוטלה, לא בוצע שינוי");
      return;
    }
    if (key === "1") break;
    const fix = await d.menu("לתיקון השם 1, הזהות 2, הסיסמה 3", ["1", "2", "3"]);
    if (fix === "1") names = await recordName(line);
    else if (fix === "2") idNumber = await askId(line);
    else password = await choosePassword(line, null);
  }

  const result = await submit(limits, {
    phone,
    idNumber: normalizeIdNumber(idNumber),
    passwordHash: await hashPassword(password),
    nameRecordings: [
      { reference: newReference(), detail: "שם פרטי", recordingPath: names.first },
      { reference: newReference(), detail: "שם משפחה", recordingPath: names.last },
    ],
  });
  if (!result) {
    d.say("לא ניתן להירשם כרגע, לשירות לקוחות 9");
    return;
  }
  if (result.kind === "exists") {
    // לא מגלים דבר על החשבון הקיים. ההנהלה מאמתת זהות ומטפלת
    await createInquiry({ kind: "EXISTING_ID", callerPhone: phone, detail: `זהות המסתיימת ב-${idNumber.slice(-4)}` });
    d.say("לא ניתן להשלים את ההרשמה בטלפון, לשירות לקוחות 9");
    return;
  }

  await alertAdminsNewUser(result.userId);
  d.end("ההרשמה התקבלה וממתינה לאישור, נודיע לכם כשהחשבון יאושר, להתראות");
}
