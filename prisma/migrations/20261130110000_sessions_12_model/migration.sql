-- מודל משמרות של 12 מפגשים (תוספת בלבד, לא הרסנית). משמרות קיימות מסומנות MONTHS_3 ונשארות ללא שינוי עד הרצת ההמרה
-- (scripts/convert-sessions.ts), שמבוצעת רק באישור ועם dry-run קודם.
ALTER TABLE "Shift" ADD COLUMN "sessionModel" TEXT NOT NULL DEFAULT 'MONTHS_3',
ADD COLUMN "sessionsTotal" INTEGER NOT NULL DEFAULT 12,
ADD COLUMN "renewedFromShiftId" TEXT,
ADD COLUMN "convertedAt" TIMESTAMP(3),
ADD COLUMN "conversionNote" TEXT;

ALTER TABLE "ShiftOccurrence" ADD COLUMN "sessionNumber" INTEGER,
ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'REGULAR',
ADD COLUMN "attendance" TEXT,
ADD COLUMN "attendanceById" TEXT,
ADD COLUMN "attendanceAt" TIMESTAMP(3);
