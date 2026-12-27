-- מבצעים: הפרדה בין הטבת ההיכרות המשותפת לבין מימוש חד-פעמי של מבצע מסוים, ותאריכי תוקף. תוספת בלבד.
-- זכויות קיימות נשמרות: מבצע חד-פעמי קיים נשאר INTRO (עמודות trialDiscount* ב-User, ללא שינוי), ותשלומים קיימים לא משתנים.
ALTER TABLE "Promotion" ADD COLUMN "usageLimit" TEXT NOT NULL DEFAULT 'INTRO';
ALTER TABLE "Promotion" ADD COLUMN "startDate" TEXT;
ALTER TABLE "Promotion" ADD COLUMN "endDate" TEXT;
ALTER TABLE "Promotion" ADD CONSTRAINT "Promotion_usageLimit" CHECK ("usageLimit" IN ('INTRO', 'ONCE', 'UNLIMITED'));
UPDATE "Promotion" SET "usageLimit" = 'UNLIMITED' WHERE NOT "oncePerCustomer";

ALTER TABLE "Payment" ADD COLUMN "discountPromoOnce" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "PromotionRedemption" (
    "userId" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "reservedAppointmentId" TEXT,
    "reservedPaymentId" TEXT,
    CONSTRAINT "PromotionRedemption_pkey" PRIMARY KEY ("userId", "promotionId"),
    CONSTRAINT "PromotionRedemption_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PromotionRedemption_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "Promotion"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
