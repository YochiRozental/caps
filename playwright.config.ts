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
  globalSetup: "./e2e/gate.setup.ts",
  // מצב עוגיית השער (ריק מול localhost); נוצר ב-e2e/gate.setup.ts
  use: { baseURL, channel: "chrome", locale: "he-IL", storageState: "test-results/gate-state.json" },
  webServer: { command: "npm run dev", url: baseURL, reuseExistingServer: true, timeout: 120_000 },
});
