/**
 * רץ פעם אחת בעליית שרת Next. בסביבת Node בלבד: רושם ומפרסם את גרסאות התקנון ומדיניות הפרטיות הנוכחיות
 * (ראו src/instrumentation-node.ts). התנאי נכתב בצורה שהבאנדלר מסיר את הייבוא מבאנדל ה-Edge.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
