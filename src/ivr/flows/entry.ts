import type { Call } from "yemot-router2";
import { prisma } from "@/lib/prisma";
import { identifyCaller, normalizeCallerPhone } from "@/ivr/identify";
import type { LineConfig } from "@/ivr/config";
import type { Recordings } from "@/ivr/recordings/store";
import { Dialog, Nav, menuLoop } from "@/ivr/engine";
import type { Line } from "@/ivr/session";
import { login } from "@/ivr/flows/auth";
import { mainMenu } from "@/ivr/flows/main";
import { publicExtension } from "@/ivr/flows/public";
import { completeSignup } from "@/ivr/flows/password";
import { NO_ANSWER_EXTENSION, noAnswer } from "@/ivr/flows/service";

/** שלוחה בימות שאליה מועבר מספר שאינו ברשימת הבודקים */
const UNLISTED_FOLDER = "/1";

const WELCOME = "ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה";

/** שלוחת ה-API היחידה של הקו */
export function lineHandler(config: LineConfig, recordings?: Recordings, now: () => Date = () => new Date()) {
  return async (call: Call) => {
    const d = new Dialog(call, recordings, now);
    // שבת וחג: הודעה וניתוק לפני הכול, לכל מתקשר (גם מי שהיה מועבר לשלוחה אחרת) ובלי גישה למסד
    d.assertOpen();
    const phone = normalizeCallerPhone(call.phone);
    // בדיקות: הגישה למורשים בלבד. כל השאר מועברים מיד, בלי הודעה ולפני כל דבר אחר (כולל גישה למסד)
    if (config.testers && !(phone && config.testers.has(phone))) return call.go_to_folder(UNLISTED_FOLDER);
    // שיחה חדשה לשרת שכבר נושאת הקשות: מצב השיחה אבד (פריסה, קריסה או פקיעת המתנה). לא מתחילים מהתחלה
    if (Object.keys(call.values).some((key) => /^val_\d+$/.test(key))) {
      console.warn(`[ivr] call state lost callId=${call.callId}`);
      d.end("השיחה נקטעה בגלל תקלה במערכת, ייתכן שהפעולה האחרונה לא הושלמה, אנא חייגו שוב");
    }

    const line: Line = { d, config, phone };
    const identity = await identifyCaller(call.phone, (last9) =>
      prisma.user.findMany({ where: { phone: { endsWith: last9 } }, select: { id: true, name: true, status: true }, take: 2 }),
    );
    console.log(`[ivr] caller identity=${identity.kind} callId=${call.callId}`);

    // חזרה מניתוב שלא נענה: בלי ברכה ובלי סיסמה, ישר להשארת הודעה
    if (call.extension?.replace(/^\//, "") === NO_ANSWER_EXTENSION) {
      const userId = "user" in identity ? identity.user.id : undefined;
      return noAnswer({ ...line, userId } as Line);
    }

    const account =
      identity.kind === "APPROVED" || identity.kind === "PENDING" || identity.kind === "BLOCKED"
        ? await prisma.user.findUnique({ where: { id: identity.user.id }, select: { id: true, role: true, signupPending: true, email: true } })
        : null;

    d.say(WELCOME);
    if (account?.role === "CLIENT") {
      // הרשמה מהאתר שלא אומתה (ק3): משלימים אימות, בלי להיכנס לחשבון
      if (account.signupPending && account.email) return completeSignup(line, account.id, account.email);
      const session = await login(line, account.id);
      if (session) return mainMenu(session);
      return d.end("להתראות");
    }
    return guestMenu(line, identity.kind === "NOT_FOUND");
  };
}

/** מספר לא רשום (כולל הרשמה), או חסוי, תקלה ומנהל (ציבורי בלבד) */
async function guestMenu(line: Line, canRegister: boolean) {
  const { d } = line;
  const prompt = `${canRegister ? "להרשמה הקישו 1, " : ""}להסבר על המערכת הקישו 7, למחירונים הקישו 8, לשירות לקוחות הקישו 9`;
  const keys = canRegister ? (["1", "7", "8", "9"] as const) : (["7", "8", "9"] as const);
  for (;;) {
    try {
      await menuLoop(
        () => d.menu(prompt, keys),
        async (key) => publicExtension(line, key),
      );
    } catch (err) {
      // בתפריט הפתיחה אין לאן לחזור
      if (!(err instanceof Nav)) throw err;
    }
  }
}
