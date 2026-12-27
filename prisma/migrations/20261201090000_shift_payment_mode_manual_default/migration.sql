-- שלב ההרחבה (expand) של מיגרציה מדורגת. תוספת בלבד ובטוחה לחזרה לאחור:
-- עד שהמיגרציה ההרסנית (remove_stored_card_data) תוחל, העמודה Shift.paymentMode עדיין קיימת. הקוד החדש אינו מכיר אותה,
-- ולכן משמרת חדשה הייתה מקבלת את ברירת המחדל הישנה AUTO (חיוב אוטומטי בכרטיס שמור). כאן ברירת המחדל הופכת ל-MANUAL, כדי
-- שגם אם יוחזר הקוד הקודם, משמרות שנוצרו בינתיים לא יסומנו לחיוב אוטומטי. אין שינוי בשורות קיימות.
-- מותנה בקיום העמודה: בסביבה שבה המיגרציה ההרסנית כבר הוחלה (Staging) זו פעולה ריקה.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'Shift' AND column_name = 'paymentMode'
  ) THEN
    ALTER TABLE "Shift" ALTER COLUMN "paymentMode" SET DEFAULT 'MANUAL';
  END IF;
END $$;
