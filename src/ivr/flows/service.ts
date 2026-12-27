import { spokenNotice } from "@/ivr/flows/legal";
import { LEGAL_NOTICES } from "@/content/legal/notices";
import { createInquiry, inquiryLimitReached, newReference, type InquiryKind } from "@/lib/line-inquiries";
import { normalizeCallerPhone } from "@/ivr/identify";
import { menuLoop } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Line, Session } from "@/ivr/session";

/** תיקיית ההקלטות בימות המשיח */
export const RECORDINGS_PATH = "/99/inquiries";

const CONTACT = "טלפון ווואטסאפ 0534841223, דואר אלקטרוני info כרוכית caps נקודה co נקודה il";
const userIdOf = (line: Line) => (line as Partial<Session>).userId;

/**
 * הקלטה ושליחה. ניתוק לפני 1: לא נשמרת פנייה. מחזיר את הפנייה או null בביטול.
 */
export async function recordInquiry(
  line: Line,
  input: { kind: InquiryKind; prompt: string; callbackPhone?: string; detail?: string; userId?: string; confirm?: boolean },
) {
  const { d } = line;
  if (await inquiryLimitReached(line.phone)) {
    d.say("הגעתם למגבלת הפניות, נסו מאוחר יותר");
    return null;
  }
  // confirm=false: הקלטה תקינה נשלחת מיד, בלי תפריט אישור. בלי הקלטה: עד שלושה ניסיונות ואז חוזרים
  for (let tries = 1; ; tries++) {
    const reference = newReference();
    const recordingPath = await d.record(`${input.prompt}, וסיימו בסולמית`, RECORDINGS_PATH, reference);
    if (!recordingPath) d.say("לא נקלטה הקלטה");
    if (input.confirm === false) {
      if (!recordingPath) {
        if (tries >= 3) return null;
        continue;
      }
    } else {
      const key = await d.menu(
        recordingPath ? "לשליחה 1, להקלטה מחדש 2, לביטול 3" : "להקלטה מחדש 2, לביטול 3",
        recordingPath ? ["1", "2", "3"] : ["2", "3"],
      );
      if (key === "2") continue;
      if (key === "3") {
        d.say("הפעולה בוטלה, לא בוצע שינוי");
        return null;
      }
    }
    try {
      return await createInquiry({
        kind: input.kind,
        reference,
        userId: input.userId ?? userIdOf(line),
        callerPhone: line.phone,
        callbackPhone: input.callbackPhone,
        detail: input.detail,
        recordingPath: recordingPath!,
      });
    } catch {
      d.say(`ההודעה לא נשלחה, אפשר לנסות שוב, או לפנות ב${CONTACT}`);
      return null;
    }
  }
}

/** המספר לחזרה: המספר המתקשר באישור, או מספר אחר */
export async function callbackNumber(line: Line): Promise<string> {
  const { d, phone } = line;
  if (phone) {
    const key = await d.menu(`נחזור למספר שמסתיים ב${say.spell(phone.slice(-4))}, לאישור 1, למספר אחר 2`, ["1", "2"]);
    if (key === "1") return phone;
  }
  return d.number("הקישו מספר לחזרה וסולמית", 12, (raw) => normalizeCallerPhone(raw));
}

async function message(line: Line) {
  const callbackPhone = await callbackNumber(line);
  const inquiry = await recordInquiry(line, {
    kind: "MESSAGE",
    callbackPhone,
    prompt: userIdOf(line) ? "הקליטו את ההודעה אחרי הצפצוף" : "אמרו את שמכם ואז הקליטו את ההודעה אחרי הצפצוף",
  });
  if (inquiry) line.d.say("ההודעה נשלחה, נחזור אליכם בהקדם");
}

async function cancelTransaction(line: Line) {
  const { d } = line;
  d.say(spokenNotice(LEGAL_NOTICES.cancellationPrivacy));
  const types = { "1": "הזמנת חדר", "2": "כרטיסיית שעות", "3": "מסלול משמרות", "4": "אחר" } as const;
  const key = await d.menu("להזמנת חדר 1, לכרטיסיית שעות 2, למסלול משמרות 3, לאחר 4", ["1", "2", "3", "4"]);
  const callbackPhone = await callbackNumber(line);
  const inquiry = await recordInquiry(line, {
    kind: "CANCEL_TRANSACTION",
    callbackPhone,
    detail: types[key],
    prompt: `בקשת ביטול עבור ${types[key]}, זו בקשה להנהלה ואינה מבטלת בעצמה, אמרו את שמכם ואת פרטי העסקה, למשל מועד ההזמנה או הכרטיסייה`,
  });
  if (!inquiry) return;
  const confirmation = `בקשת הביטול נמסרה, מספר הפנייה ${say.spell(inquiry.reference)}, מועד המסירה ${say.when(inquiry.createdAt)}`;
  await menuLoop(
    () => d.menu(`${confirmation}, לשמיעה חוזרת 1, לחזרה כוכבית`, ["1"]),
    async () => {},
  );
}

/** שלוחה 9 */
export async function service(line: Line): Promise<void> {
  const { d } = line;
  await menuLoop(
    () => d.menu("לשיחה עם נציג 1, להשארת הודעה 2, לביטול עסקה 3, לדרכי התקשרות 4", ["1", "2", "3", "4"]),
    async (key) => {
      if (key === "1") {
        // מספר הנציג ושעות המענה טרם הוחלטו (§11.3)
        d.say("כרגע אין מענה, להשארת הודעה 2");
      } else if (key === "2") await message(line);
      else if (key === "3") await cancelTransaction(line);
      else d.say(CONTACT);
    },
  );
}
