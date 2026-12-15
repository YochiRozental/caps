/**
 * הקלטות שם של הרשמה טלפונית שלא הושלמה. ההקלטות נשמרות בימות כבר בזמן ההרשמה, ומשתמש נוצר רק בהסכמה הסופית,
 * ולכן ניתוק באמצע משאיר קבצים בלי משתמש. מזהים אותם כך: שם הקובץ מתחיל ב-name, והנתיב אינו מופיע באף פנייה במסד.
 */
export interface RemoteFile {
  name: string;
  /** כפי שימות מחזירה: 14/12/2026 13:49 (שעון ישראל) */
  mtime: string;
}

/** שעון ישראל כפי שימות מחזירה, בקירוב של שעה: מספיק לסף של שעות */
export function parseYemotTime(text: string): Date | null {
  const m = text.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5])) - 3 * 3_600_000);
}

/** קבצים של הרשמה שאין להם פנייה במסד וחלף זמן מספיק, כדי שלא להציג הרשמה שעדיין מתבצעת */
export function orphanRecordings(files: RemoteFile[], referencedPaths: Set<string>, folder: string, now: Date, minAgeMs: number): RemoteFile[] {
  return files.filter((file) => {
    if (!/^name[0-9A-Za-z]+\.wav$/.test(file.name)) return false;
    if (referencedPaths.has(`${folder}/${file.name}`)) return false;
    const at = parseYemotTime(file.mtime);
    return !at || now.getTime() - at.getTime() >= minAgeMs;
  });
}
