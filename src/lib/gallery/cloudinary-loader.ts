/** רוחב מרבי שמבקשים מ-Cloudinary (הגבלה כדי לא לייצר וריאציות ענקיות) */
const MAX_WIDTH = 2048;

/**
 * בונה כתובת Cloudinary עם טרנספורמציה בצד הענן (w_, q_auto, f_auto). c_limit מונע הגדלה מעבר למקור.
 * כתובות שאינן Cloudinary מוחזרות כמות שהן. התמונה המקורית נשארת ללא פגיעה ב-Cloudinary.
 */
export function cloudinaryImageUrl(src: string, width: number): string {
  const marker = "/image/upload/";
  const index = src.indexOf(marker);
  if (!src.startsWith("https://res.cloudinary.com/") || index === -1) return src;
  const w = Math.max(16, Math.min(Math.round(width), MAX_WIDTH));
  const head = src.slice(0, index + marker.length);
  const tail = src.slice(index + marker.length);
  return `${head}w_${w},c_limit,q_auto,f_auto/${tail}`;
}

/** loader ל-next/image: התמונה נטענת ישירות מ-Cloudinary ולא עוברת דרך /_next/image בשרת */
export function cloudinaryLoader({ src, width }: { src: string; width: number; quality?: number }): string {
  return cloudinaryImageUrl(src, width);
}
