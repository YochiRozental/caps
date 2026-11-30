-- הסרת כל פרטי האשראי והכרטיס השמור מהמערכת: התשלום מתבצע בדף המאובטח של Grow בלבד, והאתר אינו קולט, שומר או מחייב
-- פרטי כרטיס או טוקן. הרסני במכוון: הערכים הקיימים נמחקים יחד עם העמודות והטבלה.
--  - User: 4 ספרות אחרונות ותוקף
--  - PaymentMethod: טוקנים של כרטיס שמור (נוצרו רק ע"י ספק הבדיקות), והקישורים אליו מ-Payment ומ-Shift
--  - Shift.paymentMode: אין עוד חיוב אוטומטי בכרטיס שמור; כל משמרת מנוהלת בתשלום ידני שהמנהל מתעד
--  - PaymentAuthorizationAction.PAY_CARD: אין עוד חיוב כרטיס שמור בטלפון (רק אישור מיתרה)

-- הרשאות PAY_CARD הן חד-פעמיות ותקפות שניות ספורות; שורות ישנות חוסמות את המרת ה-enum ולכן נמחקות
DELETE FROM "PaymentAuthorization" WHERE "action" = 'PAY_CARD';

-- AlterEnum
BEGIN;
CREATE TYPE "PaymentAuthorizationAction_new" AS ENUM ('CONFIRM_BALANCE');
ALTER TABLE "PaymentAuthorization" ALTER COLUMN "action" TYPE "PaymentAuthorizationAction_new" USING ("action"::text::"PaymentAuthorizationAction_new");
ALTER TYPE "PaymentAuthorizationAction" RENAME TO "PaymentAuthorizationAction_old";
ALTER TYPE "PaymentAuthorizationAction_new" RENAME TO "PaymentAuthorizationAction";
DROP TYPE "PaymentAuthorizationAction_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "Payment" DROP CONSTRAINT "Payment_paymentMethodId_fkey";

-- DropForeignKey
ALTER TABLE "PaymentMethod" DROP CONSTRAINT "PaymentMethod_userId_fkey";

-- DropForeignKey
ALTER TABLE "Shift" DROP CONSTRAINT "Shift_paymentMethodId_fkey";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "cardExpiry",
DROP COLUMN "cardLast4";

-- AlterTable
ALTER TABLE "Payment" DROP COLUMN "paymentMethodId";

-- AlterTable
ALTER TABLE "Shift" DROP COLUMN "paymentMethodId",
DROP COLUMN "paymentMode";

-- DropTable
DROP TABLE "PaymentMethod";

-- DropEnum
DROP TYPE "ShiftPaymentMode";
