import { defineConfig } from "@playwright/test";

/**
 * בדיקות נגישות בדפדפן (e2e/a11y.spec.ts). מריצות על דפים ציבוריים בלבד, בלי DB ובלי יצירת נתונים.
 * משתמש ב-Chrome המותקן (channel) כדי לא להוריד דפדפנים. הרצה: npm run test:a11y
 * אם שרת פיתוח כבר רץ על A11Y_BASE_URL הוא ישמש כפי שהוא.
 */
const baseURL = process.env.A11Y_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL, channel: "chrome", locale: "he-IL" },
  webServer: { command: "npm run dev", url: baseURL, reuseExistingServer: true, timeout: 120_000 },
});
