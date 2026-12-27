/**
 * קטלוג הכרטיסיות: טיפוסים ואימות. פונקציות טהורות, משותפות לממשק הניהול ולשרת. הנתונים עצמם במסד (catalog-db.ts).
 */
import { MAX_CUSTOM_HOURS, MAX_CUSTOM_PRICE_AGOROT, MIN_CUSTOM_PRICE_AGOROT } from "@/lib/payments/custom-package";

/** הקו הטלפוני מקריא את הכרטיסיות בתפריט של ספרה אחת */
export const MAX_ACTIVE_PER_KIND = 9;
export const MAX_CARD_NAME = 40;

export interface CatalogCard {
  id: string;
  name: string;
  hours: number;
  priceAgorot: number;
  workshop: boolean;
  active: boolean;
  trialEligible: boolean;
}

export interface CatalogInput {
  /** ריק = כרטיסייה חדשה */
  id?: string;
  name: string;
  hours: number;
  priceAgorot: number;
  workshop: boolean;
  active: boolean;
}

/** null = תקין */
export function validateCatalog(rows: CatalogInput[]): string | null {
  const seen = new Set<string>();
  const activeCount = [0, 0];
  for (const [i, r] of rows.entries()) {
    const label = r.name.trim() || `שורה ${i + 1}`;
    if (!r.name.trim()) return `${label}: יש להזין שם כרטיסייה`;
    if (r.name.trim().length > MAX_CARD_NAME) return `${label}: השם ארוך מדי`;
    if (!Number.isInteger(r.hours) || r.hours < 1 || r.hours > MAX_CUSTOM_HOURS) return `${label}: מספר השעות חייב להיות מספר שלם בין 1 ל-${MAX_CUSTOM_HOURS}`;
    if (!Number.isInteger(r.priceAgorot) || r.priceAgorot < MIN_CUSTOM_PRICE_AGOROT || r.priceAgorot > MAX_CUSTOM_PRICE_AGOROT) {
      return `${label}: המחיר הכולל חייב להיות בין ₪1 ל-₪${(MAX_CUSTOM_PRICE_AGOROT / 100).toLocaleString("en-US")}`;
    }
    if (!r.active) continue;
    const key = `${r.workshop}:${r.hours}`;
    if (seen.has(key)) return `${label}: כבר יש כרטיסייה פעילה של ${r.hours} שעות מאותו סוג`;
    seen.add(key);
    if (++activeCount[r.workshop ? 1 : 0] > MAX_ACTIVE_PER_KIND) return `אפשר להפעיל עד ${MAX_ACTIVE_PER_KIND} כרטיסיות מכל סוג`;
  }
  return null;
}
