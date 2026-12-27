-- ניהול מבצעים. תוספת בלבד: טבלה חדשה ושלוש עמודות ב-Payment. המבצע הקיים (25% להתנסות הראשונה) מועבר לטבלה
-- באותם תנאים, ומצב הניצול של הלקוחות (עמודות trialDiscount* ב-User) נשאר כמו שהוא.
CREATE TABLE "Promotion" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "badge" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "discountLabel" TEXT NOT NULL,
    "discountType" TEXT NOT NULL,
    "discountValue" INTEGER NOT NULL,
    "appliesToBooking" BOOLEAN NOT NULL DEFAULT false,
    "cardIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "oncePerCustomer" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Promotion_discount" CHECK (
        ("discountType" = 'PERCENT' AND "discountValue" BETWEEN 1 AND 99) OR ("discountType" = 'AMOUNT' AND "discountValue" > 0)
    )
);

INSERT INTO "Promotion" ("id", "title", "badge", "description", "discountLabel", "discountType", "discountValue", "appliesToBooking", "cardIds", "oncePerCustomer", "active", "published")
SELECT 'intro-25', 'שעת היכרות', '25% הנחה להתנסות הראשונה',
    CASE WHEN c.ids <> ARRAY[]::TEXT[] THEN 'להזמנה הראשונה, או לרכישה הראשונה של כרטיסייה רגילה של 5 שעות — אחת מהן בלבד' ELSE 'להזמנה הראשונה' END,
    'הנחת היכרות 25%', 'PERCENT', 25, true, c.ids, true, true, true
FROM (SELECT ARRAY(SELECT "id" FROM "PackageCatalogItem" WHERE "trialEligible" AND "hours" = 5 AND NOT "workshop") AS ids) AS c;

-- תשלומים קיימים עם הנחה הם כולם הטבת ההיכרות החד-פעמית, ולכן ברירת המחדל של discountOnce היא true
ALTER TABLE "Payment" ADD COLUMN "promotionId" TEXT;
ALTER TABLE "Payment" ADD COLUMN "discountLabel" TEXT;
ALTER TABLE "Payment" ADD COLUMN "discountOnce" BOOLEAN NOT NULL DEFAULT true;
