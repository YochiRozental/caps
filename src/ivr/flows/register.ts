import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { consumeWindowedQuota, isWindowedQuotaExhausted, releaseWindowedQuota } from "@/lib/db-rate-limit";
import { createPhoneRegistration } from "@/lib/registration";
import { normalizeIdNumber } from "@/lib/profile";
import { isValidIsraeliId } from "@/lib/validators";
import { createInquiry, newReference } from "@/lib/line-inquiries";
import { LEGAL_NOTICES } from "@/content/legal/notices";
import { G, Nav } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Line } from "@/ivr/session";
import { documentOf, sectionStep } from "@/ivr/flows/legal";
import { passwordPolicyError } from "@/lib/password-policy";
import { alertAdminsNewUser } from "@/ivr/flows/password";
import { RECORDINGS_PATH } from "@/ivr/flows/service";

/** ב8: שלוש שליחות הרשמה ביום למספר, ותקרה שעתית כללית. שיחה שנקטעה לפני השליחה אינה נספרת */
export const PHONE_REGISTER_LIMITS = {
  phone: { max: 3, windowMs: 24 * 60 * 60_000 },
  all: { max: 30, windowMs: 60 * 60_000 },
} as const;

/** שניות ההמתנה להקשה אחרי הסעיף האחרון, לפני החזרה האוטומטית להסכמה */
const END_OF_DOCUMENT_WAIT = 3;

/** שמיעת מסמך שלם סעיף אחר סעיף, וחזרה לתפריט ההסכמה בסופו; כוכבית או אפס חוזרים אליו בכל שלב */
async function hearDocument(line: Line, key: "terms" | "privacy") {
  const { d } = line;
  try {
    const { sections } = documentOf(key);
    for (let index = 0; sections.length; ) {
      const { text, next, previous } = sectionStep(sections, index);
      const choice = next ? await d.choose(text, [next, previous]) : await d.chooseOrContinue(text, [previous], END_OF_DOCUMENT_WAIT);
      if (!choice) return;
      index += choice === "1" ? 1 : -1;
    }
  } catch (err) {
    // כוכבית, אפס או הקשות שגויות בזמן ההאזנה מחזירים לאישור, בלי לבטל את ההרשמה
    if (!(err instanceof Nav)) throw err;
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

type Form = { first?: string; last?: string; idNumber?: string; password?: string };
type Step = "first" | "last" | "id" | "password" | "confirm" | "summary" | "fix";

/** ניסיונות שגויים באותו שלב לפני שההרשמה מבוטלת */
const ATTEMPTS = 3;

/** 0: ביטול רק באישור מפורש */
async function confirmCancel(line: Line): Promise<boolean> {
  const { d } = line;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const key = await d.step("לביטול ההרשמה הקישו 1, להמשך 2, בביטול ההרשמה לא תישמר", 1);
    if (key === "1") return true;
    if (key === "2" || key === "*") return false;
    d.say(G.invalid);
  }
  return false;
}

/**
 * פרטי ההרשמה, שלב אחר שלב: הודעת פרטיות, שני שמות, זהות, סיסמה פעמיים, ובסוף הסכמה ושליחה בהקשה אחת.
 * כוכבית חוזרת שלב אחד והנתונים שנאספו נשמרים; קלט שגוי או שתיקה נשארים בשלב. בזמן הקלטה ימות אינה מעבירה
 * כוכבית או אפס. הנתונים נשמרים בזיכרון השיחה בלבד (נמחק בניתוק), ובמסד רק אחרי ההסכמה.
 * null = המתקשר ביטל או מיצה ניסיונות
 */
async function collect(line: Line): Promise<Required<Form> | null> {
  const { d } = line;
  const form: Form = {};
  let step = "first" as Step;
  let invalid = 0;
  /** השלב הנוכחי הוא תיקון שנבחר בתפריט התיקון */
  let fixing: "name" | "id" | null = null;
  /** הסיכום (שמות וזהות) מושמע בכניסה אליו; אחרי מסמך או הקשה שגויה חוזרים לתפריט בלבד */
  let showSummary = true;

  const go = (next: Step) => {
    step = next;
    invalid = 0;
    showSummary = true;
  };
  /** false = מוצו הניסיונות בשלב */
  const retry = (message: string) => {
    if (++invalid >= ATTEMPTS) return false;
    d.say(message);
    return true;
  };

  // הודעת הפרטיות (חובת יידוע) מושמעת פעם אחת לפני ההקלטה הראשונה, בלי הקשה
  d.say(LEGAL_NOTICES.phonePrivacy);

  for (;;) {
    let key = "";
    switch (step) {
      case "first":
      case "last": {
        const first = step === "first";
        const file = await d.record(
          first ? "אמרו את שמכם הפרטי לאחר הצפצוף, לסיום הקישו סולמית" : "אמרו את שם המשפחה לאחר הצפצוף, לסיום הקישו סולמית",
          RECORDINGS_PATH,
          `name${newReference()}`,
          { min: 1, max: 15 },
        );
        if (!file) {
          if (!retry("לא נקלטה הקלטה")) return null;
        } else if (first) {
          form.first = file;
          go("last");
        } else {
          form.last = file;
          go(fixing === "name" ? "summary" : "id");
        }
        break;
      }
      case "id": {
        // תשע ספרות: ימות שולחת עם הספרה התשיעית. כוכבית ואפס קצרים ומסתיימים בסולמית
        key = await d.step("הקישו את מספר הזהות שלכם, תשע ספרות", 9, { autoSubmit: true });
        if (key.includes("*")) go(fixing === "id" ? "summary" : "last");
        else if (key === "0") break;
        else if (!/^\d{9}$/.test(key) || !isValidIsraeliId(key)) {
          if (!retry("מספר הזהות אינו תקין, נסו שוב")) return null;
        } else {
          form.idNumber = key;
          go(fixing === "id" ? "summary" : "password");
        }
        break;
      }
      case "password": {
        key = await d.step("בחרו סיסמה בת שש ספרות לפחות, ובסיומה הקישו סולמית", 128, { secret: true });
        if (key.includes("*")) go("id");
        else if (key === "0") break;
        else if (!/^\d+$/.test(key) || passwordPolicyError(key, { role: "CLIENT" })) {
          if (!retry("הסיסמה פשוטה מדי, בחרו אחרת, לפחות שש ספרות")) return null;
        } else {
          form.password = key;
          // מונה האימות אינו מתאפס כאן, כדי שאי-התאמה חוזרת לא תהיה מעגל אינסופי
          step = "confirm";
        }
        break;
      }
      case "confirm": {
        key = await d.step("הקישו שוב את הסיסמה ובסיומה סולמית", 128, { secret: true });
        if (key.includes("*")) go("password");
        else if (key === "0") break;
        else if (key !== form.password) {
          if (!retry("שתי ההקשות אינן זהות, נתחיל מחדש")) return null;
          step = "password";
        } else go("summary");
        break;
      }
      case "summary": {
        fixing = null;
        if (showSummary) d.say("השם שהוקלט").playback(form.first!).playback(form.last!).say("מספר הזהות שהוקש").say(say.spell(form.idNumber!));
        showSummary = false;
        key = await d.step(
          "בני 18 ומעלה שקראו או שמעו את התקנון ואת מדיניות הפרטיות ומסכימים לתקנון, להשלמת ההרשמה הקישו 1, לשמיעת התקנון הקישו 2, לשמיעת מדיניות הפרטיות הקישו 3, לתיקון הפרטים הקישו 4",
          1,
        );
        // ההקשה 1 היא ההסכמה והשליחה: אין אישור נוסף אחריה
        if (key === "1") return form as Required<Form>;
        if (key === "2" || key === "3") await hearDocument(line, key === "2" ? "terms" : "privacy");
        else if (key === "4") go("fix");
        else if (key === "*") go("confirm");
        else if (key !== "0" && !retry(G.invalid)) return null;
        break;
      }
      case "fix": {
        key = await d.step("לתיקון השם הקישו 1, לתיקון מספר הזהות הקישו 2", 1);
        if (key === "1") {
          fixing = "name";
          go("first");
        } else if (key === "2") {
          fixing = "id";
          go("id");
        } else if (key === "*") go("summary");
        else if (key !== "0" && !retry(G.invalid)) return null;
        break;
      }
    }
    if (key === "0" && (await confirmCancel(line))) return null;
  }
}

/** שלוחה 1 למספר לא רשום. לפני האישור הסופי לא נשמר דבר */
export async function register(line: Line): Promise<void> {
  const { d, phone } = line;
  if (!phone) return;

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

  const form = await collect(line);
  if (!form) {
    d.say(G.cancelled);
    return;
  }

  const result = await submit(limits, {
    phone,
    idNumber: normalizeIdNumber(form.idNumber),
    passwordHash: await hashPassword(form.password),
    nameRecordings: [
      { reference: newReference(), detail: "שם פרטי", recordingPath: form.first },
      { reference: newReference(), detail: "שם משפחה", recordingPath: form.last },
    ],
  });
  if (!result) {
    d.say("לא ניתן להירשם כרגע, לשירות לקוחות 9");
    return;
  }
  if (result.kind === "exists") {
    // לא מגלים דבר על החשבון הקיים. ההנהלה מאמתת זהות ומטפלת
    await createInquiry({
      kind: "EXISTING_ID",
      callerPhone: phone,
      detail: `זהות המסתיימת ב-${form.idNumber.slice(-4)}`,
      recordingPath: form.first,
      secondRecordingPath: form.last,
      phoneMatchUserId: result.phoneMatchUserId,
      idMatchUserId: result.idMatchUserId,
    });
    d.say("לא ניתן להשלים את ההרשמה בטלפון, לשירות לקוחות 9");
    return;
  }

  // בלי להמתין: שליחת המייל לא מעכבת את הודעת ההצלחה, והשירות ממשיך לרוץ אחרי השיחה
  void alertAdminsNewUser(result.userId).catch(() => console.error("[ivr] new user alert failed"));
  d.end("הרשמתכם לקפסולה התקבלה בהצלחה וממתינה לאישור ההנהלה, תודה ולהתראות");
}
