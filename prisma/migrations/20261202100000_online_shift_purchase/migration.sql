-- רכישה מקוונת של משמרת בעסקה אחת (Grow דרך Make). תוספת בלבד, בטוחה לחזרה לאחור: ערך enum חדש, ושתי עמודות חדשות (nullable)
-- בטבלת Shift. אין שינוי בשורות קיימות ואין מחיקה. ערך ה-enum החדש אינו בשימוש עד שהדגל ONLINE_SHIFT_PAYMENT_ENABLED נפתח.
ALTER TYPE "PaymentPurpose" ADD VALUE IF NOT EXISTS 'SHIFT_PURCHASE';

ALTER TABLE "Shift" ADD COLUMN "purchasePaymentId" TEXT;
ALTER TABLE "Shift" ADD COLUMN "holdExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Shift_purchasePaymentId_key" ON "Shift"("purchasePaymentId");

ALTER TABLE "Shift" ADD CONSTRAINT "Shift_purchasePaymentId_fkey" FOREIGN KEY ("purchasePaymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
