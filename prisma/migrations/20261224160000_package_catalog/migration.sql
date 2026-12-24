-- קטלוג הכרטיסיות: מקור האמת היחיד לכרטיסיות שאפשר לרכוש. תוספת בלבד: טבלה חדשה, מאוכלסת מהמחירים הנוכחיים.
-- עמודות package*Agorot ב-RegularPricing נשארות במסד (לא נמחקות ואינן בשימוש), כך שאפשר לחזור לגרסה קודמת.
CREATE TABLE "PackageCatalogItem" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hours" INTEGER NOT NULL,
    "priceAgorot" INTEGER NOT NULL,
    "workshop" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "trialEligible" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PackageCatalogItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PackageCatalogItem_positive" CHECK ("hours" > 0 AND "priceAgorot" > 0)
);

-- כרטיסייה פעילה אחת לכל סוג ומספר שעות: הרכישה (אתר וטלפון) מזהה כרטיסייה לפי שעות וסוג
CREATE UNIQUE INDEX "PackageCatalogItem_active_hours_key" ON "PackageCatalogItem"("hours", "workshop") WHERE "active";

INSERT INTO "PackageCatalogItem" ("id", "name", "hours", "priceAgorot", "workshop", "trialEligible")
SELECT v.id, v.name, v.hours, v.price, v.workshop, v.trial
FROM "RegularPricing" r
CROSS JOIN LATERAL (VALUES
    ('regular-5', '5 שעות', 5, r."package5Agorot", false, true),
    ('regular-10', '10 שעות', 10, r."package10Agorot", false, false),
    ('regular-20', '20 שעות', 20, r."package20Agorot", false, false),
    ('workshop-5', '5 שעות', 5, r."workshopPackage5Agorot", true, false),
    ('workshop-10', '10 שעות', 10, r."workshopPackage10Agorot", true, false),
    ('workshop-20', '20 שעות', 20, r."workshopPackage20Agorot", true, false)
) AS v(id, name, hours, price, workshop, trial)
WHERE r."id" = 'default';
