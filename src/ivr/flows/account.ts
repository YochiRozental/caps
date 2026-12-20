import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { G, menuLoop, Nav } from "@/ivr/engine";
import { checkPassword, choosePassword, savePassword, waitText } from "@/ivr/flows/password";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { typingTrial, typingTrialAvailable } from "@/ivr/flows/typing-trial";

const STATUS = { PENDING: "ממתין", APPROVED: "מאושר", BLOCKED: "חסום" } as const;
const UPDATE = "לשינוי שם או דואר אלקטרוני השאירו הודעה בשלוחה 9, לשינוי מספר טלפון או מספר זהות פנו להנהלה";

async function details(s: Session) {
  const user = await currentUser(s);
  const text = [
    user.name,
    `מצב החשבון ${STATUS[user.status]}`,
    user.phone ? `טלפון המסתיים ב${say.spell(user.phone.slice(-4))}` : "",
    user.idNumber ? `מספר זהות המסתיים ב${say.spell(user.idNumber.slice(-4))}` : "",
    `הצטרפתם ב${say.date(user.createdAt)}`,
    `דואר אלקטרוני ${user.email ? "רשום" : "לא רשום"}`,
    UPDATE,
  ]
    .filter(Boolean)
    .join(", ");
  await menuLoop(
    () => s.d.menu(`${text}, לשמיעה חוזרת 1, לחזרה כוכבית`, ["1"]),
    async () => {},
  );
}

/** הצהרת 18+ למי שחסרה לו. תאריך ההצהרה המקורי לעולם לא נדרס */
async function declare(s: Session) {
  await s.d.menu("אני מצהיר או מצהירה שאני בן או בת 18 ומעלה, לאישור 1", ["1"]);
  await prisma.user.updateMany({ where: { id: s.userId, adultDeclaredAt: null }, data: { adultDeclaredAt: new Date(), adultDeclarationSource: "PHONE" } });
  s.d.say("ההצהרה נרשמה");
}

/**
 * שינוי סיסמה: הסיסמה הנוכחית (באותה מגבלת ניסיונות של הכניסה), ואז החדשה פעמיים. הסיסמאות אינן מוקראות ואינן נרשמות.
 * שמירה מנתקת את כל ההתחברויות באתר; השיחה הנוכחית נשארת מחוברת.
 */
async function changePassword(s: Session) {
  const { d } = s;
  const user = await currentUser(s);
  // כמו באיפוס: לחשבון חסום אין החלפת סיסמה
  if (user.status === "BLOCKED") {
    d.say(G.forbidden);
    return;
  }
  for (;;) {
    const current = await d.secret("הקישו את הסיסמה הנוכחית וסולמית");
    if (current === null) {
      d.say(G.cancelled);
      return;
    }
    if (current === "0") throw new Nav("main");
    const check = await checkPassword(s.userId, current);
    if (check.result === "ok") break;
    await writeAudit(prisma, { action: "PASSWORD_CHANGE_BY_PHONE_DENIED", userId: s.userId, entityType: "User", entityId: s.userId, outcome: "rejected", reason: check.result });
    if (check.result === "limited") {
      d.say(`בוצעו יותר מדי ניסיונות, אפשר לנסות שוב בעוד ${waitText(check.retryAfterSeconds)}`);
      return;
    }
    if (!check.attemptsLeft) {
      d.say("הסיסמה שגויה");
      return;
    }
    d.say("הסיסמה שגויה, נסו שוב");
  }

  let password: string;
  try {
    password = await choosePassword(s, user.email);
  } catch (err) {
    if (!(err instanceof Nav) || err.to !== "back") throw err;
    d.say(G.cancelled);
    return;
  }
  // בזמן ההקשה החשבון יכול היה להשתנות (איפוס, חסימה מהניהול)
  if ((await currentUser(s)).status === "BLOCKED") {
    d.say(G.forbidden);
    return;
  }
  s.sessionVersion = await savePassword(s.userId, password, "current_password");
  d.say("הסיסמה הוחלפה, היא משמשת גם באתר");
}

/** שלוחה 6 */
export async function account(s: Session): Promise<void> {
  await menuLoop(
    async () => {
      const needsDeclaration = !(await currentUser(s)).adultDeclaredAt;
      const trial = await typingTrialAvailable();
      return s.d.menu(
        `לפרטי החשבון 1, להתנתקות 2${needsDeclaration ? ", להצהרה 3" : ""}, לשינוי סיסמה 4${trial ? ", לבדיקת הקלדה 8" : ""}`,
        ["1", "2", "4", ...(needsDeclaration ? (["3"] as const) : []), ...(trial ? (["8"] as const) : [])] as ("1" | "2" | "3" | "4" | "8")[],
      );
    },
    async (key) => {
      if (key === "1") await details(s);
      else if (key === "2") s.d.end("התנתקתם, להתראות");
      else if (key === "3") await declare(s);
      else if (key === "4") await changePassword(s);
      else await typingTrial(s);
    },
  );
}
