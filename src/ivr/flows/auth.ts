import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { globalRetryAfter, recordGlobalFailure, recordSuccess, reserveAttempt } from "@/lib/ivr-pin/throttle";
import { IVR_PIN_POLICY } from "@/lib/ivr-pin/policy";
import { Nav } from "@/ivr/engine";
import { linePayments, type Line, type Session } from "@/ivr/session";
import { publicExtension } from "@/ivr/flows/public";

const SCOPE = "IVR_LOGIN";
const MAX_HELP_ENTRIES = 3;

/** תפריט העזרה. כוכבית חוזרת להקשת הסיסמה; המעבר כאן אינו מאפס את מונה הניסיונות (הוא במסד) */
async function help(line: Line) {
  const { d } = line;
  for (;;) {
    try {
      const key = await d.menu("לאיפוס סיסמה הקישו 4, להסבר על המערכת 7, למחירונים 8, לשירות לקוחות 9, לחזרה להקשת הסיסמה כוכבית", ["4", "7", "8", "9"]);
      await publicExtension(line, key);
    } catch (err) {
      if (err instanceof Nav) return;
      throw err;
    }
  }
}

/** כניסה בסיסמת האתר. מחזיר null אם אין להמשיך */
export async function login(line: Line, userId: string): Promise<Session | null> {
  const { d } = line;
  let silentHelp = 0;
  for (;;) {
    const password = await d.secret("להתחברות הקישו סיסמה ובסיומה סולמית, לעזרה הקישו כוכבית");
    if (password === null) {
      if (++silentHelp >= MAX_HELP_ENTRIES) d.end("לא התקבלה סיסמה, להתראות");
      await help(line);
      continue;
    }

    const retry = await globalRetryAfter(prisma);
    const reservation = retry ? null : await reserveAttempt(prisma, { scope: SCOPE, subject: userId, policy: IVR_PIN_POLICY.verify });
    if (!reservation?.allowed) {
      const seconds = reservation ? reservation.retryAfterSeconds : retry!;
      d.say(`בוצעו יותר מדי ניסיונות, אפשר לנסות שוב בעוד ${Math.ceil(seconds / 60)} דקות`);
      await help(line);
      continue;
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      await recordGlobalFailure(prisma, IVR_PIN_POLICY.global);
      d.say(reservation.attemptsLeft ? `הסיסמה שגויה, נותרו ${reservation.attemptsLeft} ניסיונות` : "הסיסמה שגויה");
      await help(line);
      continue;
    }
    await recordSuccess(prisma, SCOPE, userId);

    d.say(`שלום ${user.firstName?.trim() || user.name}`);
    return { ...line, userId, sessionVersion: user.sessionVersion, payments: await linePayments(line.config) };
  }
}
