-- מטרת הקוד (אימות כתובת / איפוס בטלפון). תוספת בלבד, עם ברירת מחדל: קוד קיים נשאר קוד אימות
ALTER TABLE "EmailVerification" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'VERIFY';
