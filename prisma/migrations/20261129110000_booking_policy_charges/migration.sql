-- מדיניות הזמנות (תוספת בלבד, לא הרסנית): אי הגעה, חריגה מזמן השכירות, ביטול ביוזמת הקפסולה, וסוג חוב.
-- חובות קיימים מקבלים kind = 'BOOKING' (ברירת מחדל), ללא שינוי בסכומים או במצב.
ALTER TABLE "Appointment" ADD COLUMN "noShowAt" TIMESTAMP(3),
ADD COLUMN "noShowById" TEXT,
ADD COLUMN "overrunMinutes" INTEGER,
ADD COLUMN "overrunRecordedAt" TIMESTAMP(3),
ADD COLUMN "overrunRecordedById" TEXT,
ADD COLUMN "cancelledByCapsule" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "cancellationReason" TEXT,
ADD COLUMN "cancelledById" TEXT;

ALTER TABLE "Debt" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'BOOKING',
ADD COLUMN "sourceAppointmentId" TEXT;

-- חוב מדיניות אחד לכל הזמנה ולכל סוג (NULL אינו מתנגש, ולכן חובות קיימים אינם מושפעים)
CREATE UNIQUE INDEX "Debt_sourceAppointmentId_kind_key" ON "Debt"("sourceAppointmentId", "kind");
