import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

/**
 * כניסה אוטומטית לשער ה-Staging לפני הרצת הבדיקות מול Staging (A11Y_BASE_URL שאינו localhost).
 * הסיסמה נקראת רק מ-caps/.env.staging-gate.local (מוחרג מ-Git) או ממשתנה הסביבה STAGING_GATE_PASSWORD.
 * היא נשלחת רק לנתיב ההתחברות של השער, ואינה נכתבת ללוגים. נשמרת רק עוגיית הגישה (גיבוב), ב-test-results (מוחרג מ-Git).
 * השער עצמו אינו מבוטל.
 */
export const GATE_STATE = path.join("test-results", "gate-state.json");

export default async function globalSetup() {
  const base = process.env.A11Y_BASE_URL ?? "http://localhost:3000";
  fs.mkdirSync("test-results", { recursive: true });
  fs.writeFileSync(GATE_STATE, JSON.stringify({ cookies: [], origins: [] }));
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(base)) return;

  dotenv.config({ path: path.join("caps", ".env.staging-gate.local"), quiet: true });
  const password = process.env.STAGING_GATE_PASSWORD;
  if (!password) {
    throw new Error("חסר STAGING_GATE_PASSWORD (caps/.env.staging-gate.local). ראו DEPLOY.md, בדיקות אוטומטיות מול Staging.");
  }
  const res = await fetch(new URL("/api/staging-gate/login", base), {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({ password, next: "/" }),
  });
  const cookies = res.headers.getSetCookie().map((c) => {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    return { name: pair.slice(0, i), value: pair.slice(i + 1), domain: new URL(base).hostname, path: "/", httpOnly: true, secure: true, sameSite: "Lax" as const, expires: -1 };
  });
  if (res.status !== 303 || cookies.length === 0 || (res.headers.get("location") ?? "").includes("error=1")) {
    throw new Error(`כניסה לשער ה-Staging נכשלה (סטטוס ${res.status}); בדקו את הסיסמה בקובץ המקומי.`);
  }
  fs.writeFileSync(GATE_STATE, JSON.stringify({ cookies, origins: [] }));
}
