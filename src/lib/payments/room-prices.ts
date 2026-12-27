/** מחיר פרטני לחדר: טיפוסים ואימות. טהור, משותף לממשק הניהול ולשרת */

export interface RoomPriceInput {
  /** ריק = שורה חדשה */
  id?: string;
  roomKey: string;
  hourlyAgorot: number;
  active: boolean;
}

/** null = תקין. roomKeys = החדרים הקיימים */
export function validateRoomPrices(rows: RoomPriceInput[], roomKeys: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const [i, r] of rows.entries()) {
    const label = `מחיר פרטני ${i + 1}`;
    if (!roomKeys.includes(r.roomKey)) return `${label}: יש לבחור חדר`;
    if (!Number.isSafeInteger(r.hourlyAgorot) || r.hourlyAgorot <= 0) return `${label}: המחיר חייב להיות מספר חיובי, בשקלים (עד שתי ספרות אחרי הנקודה)`;
    if (seen.has(r.roomKey)) return `${label}: לחדר זה כבר יש שורה בטבלה. אפשר לערוך אותה`;
    seen.add(r.roomKey);
  }
  return null;
}
