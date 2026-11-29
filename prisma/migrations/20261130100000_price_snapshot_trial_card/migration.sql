-- תמונת מצב של המחיר שסוכם בהזמנה, ושמירת מקום להטבת ההתנסות ברכישת כרטיסייה (תוספת בלבד, לא הרסנית).
-- הזמנות קיימות נשארות עם NULL (ללא מחיר היסטורי): חיוב בגינן מחייב מחיר מאומת מהמנהל, בלי ניחוש.
ALTER TABLE "Appointment" ADD COLUMN "agreedListPriceAgorot" INTEGER,
ADD COLUMN "agreedDiscountAgorot" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "agreedPriceAgorot" INTEGER;

ALTER TABLE "User" ADD COLUMN "trialDiscountReservedPaymentId" TEXT;
