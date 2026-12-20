import { prisma } from "@/lib/prisma";
import { menuLoop } from "@/ivr/engine";
import { changeEmail, changeName, changePassword } from "@/ivr/flows/account-changes";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";

const STATUS = { PENDING: "ממתין", APPROVED: "מאושר", BLOCKED: "חסום" } as const;
const UPDATE = "לשינוי מספר טלפון או מספר זהות פנו להנהלה";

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

/** שלוחה 6 */
export async function account(s: Session): Promise<void> {
  await menuLoop(
    async () => {
      const needsDeclaration = !(await currentUser(s)).adultDeclaredAt;
      return s.d.menu(
        `לפרטי החשבון 1, להתנתקות 2${needsDeclaration ? ", להצהרה 3" : ""}, לשינוי סיסמה 4, לשינוי שם פרטי 5, לשינוי שם משפחה 6, לעדכון דואר אלקטרוני 7`,
        needsDeclaration ? (["1", "2", "3", "4", "5", "6", "7"] as const) : (["1", "2", "4", "5", "6", "7"] as const),
      );
    },
    async (key) => {
      if (key === "1") await details(s);
      else if (key === "2") s.d.end("התנתקתם, להתראות");
      else if (key === "3") await declare(s);
      else if (key === "4") await changePassword(s);
      else if (key === "5") await changeName(s, "firstName");
      else if (key === "6") await changeName(s, "lastName");
      else await changeEmail(s);
    },
  );
}
