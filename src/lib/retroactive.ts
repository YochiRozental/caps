/**
 * הזמנה רטרואקטיבית: הזמנת מנהל שמועד ההתחלה שלה כבר עבר ברגע שנקלטה. נגזרת משדות קיימים (מועד היצירה createdAt נשמר
 * בנפרד ממועד ההשכרה startTime) ולכן אינה דורשת שדה נוסף. רק מנהל יכול ליצור הזמנה כזו (ראו allowPast ב-booking.ts);
 * הזמנת לקוח שהתקיימה אחרי יצירתה אינה רטרואקטיבית, וגם לא הופכת לכזו בהמשך.
 * קובץ ללא תלויות: משמש גם את הדפדפן.
 */
export function isRetroactive(a: { source: string; startTime: Date | string; createdAt: Date | string }): boolean {
  return a.source === "ADMIN" && new Date(a.startTime).getTime() < new Date(a.createdAt).getTime();
}
