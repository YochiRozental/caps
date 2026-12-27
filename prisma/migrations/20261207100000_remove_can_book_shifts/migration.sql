-- הסרת ההרשאה הנפרדת להזמנת משמרות: כל לקוח מאושר רשאי להזמין, לרכוש ולחדש.
-- אין תלויות בעמודות אלה (ללא אינדקסים, מפתחות זרים או תצוגות).
ALTER TABLE "User" DROP COLUMN "canBookShifts",
DROP COLUMN "shiftEligibilityUpdatedAt",
DROP COLUMN "shiftEligibilityUpdatedById";
