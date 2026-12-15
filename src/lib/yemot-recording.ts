/**
 * הורדת הקלטות מימות המשיח לנגן בניהול. הטוקן נשאר בשרת בלבד, ורק למנהלים (ראו את הנתיב).
 * מפתח ייעודי, `YEMOT_DOWNLOAD_API_KEY`, מוגבל בפאנל של ימות להורדת קבצים (DownloadFile) בלבד. אסור להשתמש בו
 * לשום דבר אחר, ואסור להשתמש כאן בטוקן הרחב של שיחות האישור (`YEMOT_API_TOKEN`) או במפתח הזיהוי של הקו.
 */
const RECORDING_FILE = /^\/99\/inquiries\/[A-Za-z0-9]{1,48}\.wav$/;

/** גודל מרבי להקלטה שמוגשת לנגן (שם בן 15 שניות הוא כ-250KB) */
export const MAX_RECORDING_BYTES = 10 * 1024 * 1024;

export const recordingsKey = () => process.env.YEMOT_DOWNLOAD_API_KEY?.trim() || "";
export const recordingsAvailable = () => recordingsKey() !== "";

/**
 * הנתיב להורדה, רק לקובץ הקלטה תחת /99/inquiries שנשמר בשיחה. הנתיב נקרא תמיד מהמסד ולא מהבקשה, ובנוסף
 * נבדק כאן: כל ערך אחר (נקודות, מקפים, תיקיות אחרות, סיומת אחרת) נדחה, כך שאי אפשר להוריד קבצים שרירותיים.
 */
export function recordingDownloadPath(recordingPath: string | null | undefined): string | null {
  if (!recordingPath || !RECORDING_FILE.test(recordingPath)) return null;
  return `ivr2:${recordingPath}`;
}
