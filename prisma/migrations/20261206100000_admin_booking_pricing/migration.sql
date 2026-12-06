-- AlterTable: תמחור מנהל להזמנה ידנית (עמודות חדשות בלבד, ללא שינוי או מחיקה של נתונים קיימים)
ALTER TABLE "Payment" ADD COLUMN "adminPricingMode" TEXT,
ADD COLUMN "adminListPriceAgorot" INTEGER,
ADD COLUMN "adminDiscountAgorot" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "adminDiscountBp" INTEGER,
ADD COLUMN "adminPricedById" TEXT;
