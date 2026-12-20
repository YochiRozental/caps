import { prisma } from "@/lib/prisma";
import { isTestDatabase } from "@/lib/payments/sim-provider";
import { menuLoop, type Keyboard } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Session } from "@/ivr/session";

/**
 * בדיקה מעשית זמנית של מקלדות ימות (עברית, אנגלית, דואר אלקטרוני): מקלידים, שומעים מה התקבל, ולא נשמר דבר.
 * קיימת רק מול מסד בדיקות. תוסר עם מימוש שינוי השם והדואר.
 */
export const typingTrialAvailable = () => isTestDatabase(prisma);

const MODES = { "1": "HebrewKeyboard", "2": "EnglishKeyboard", "3": "EmailKeyboard" } as const satisfies Record<string, Keyboard>;

export async function typingTrial(s: Session): Promise<void> {
  await menuLoop(
    () => s.d.menu<keyof typeof MODES>("בדיקת הקלדה, לא נשמר דבר, אל תקלידו פרטים אמיתיים, לעברית 1, לאנגלית 2, לדואר אלקטרוני 3, לחזרה כוכבית", ["1", "2", "3"]),
    async (key: keyof typeof MODES) => {
      const value = await s.d.type("הקלידו טקסט לבדיקה", MODES[key]);
      // קלט בדיקה בלבד: הלוג הוא הדרך לראות בדיוק מה ימות החזירה
      console.log(`[ivr][typing-trial] mode=${MODES[key]} value=${JSON.stringify(value)} callId=${s.d.call.callId}`);
      if (value === null) s.d.say("לא התקבל טקסט");
      else s.d.say(`התקבלו ${[...value].length} תווים, ${value}, ובאיות`).say(say.spellText(value));
    },
  );
}
