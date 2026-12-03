#!/usr/bin/env node
/**
 * שרת פיתוח מקומי בפורט 3200 לבדיקת Google OAuth. מפעיל את Node עם מאגר האישורים של מערכת ההפעלה (NODE_USE_SYSTEM_CA):
 * ברשתות עם סינון תקשורת מוצפנת (למשל Netspark) Node לא סומך על תעודת הסינון, ו-fetch ל-accounts.google.com נכשל
 * ב-SELF_SIGNED_CERT_IN_CHAIN (Auth.js מדווח Configuration). אין כאן ביטול אימות TLS: רק הוספת אישורי המערכת.
 */
import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-p", "3200"], {
  stdio: "inherit",
  env: { ...process.env, NODE_USE_SYSTEM_CA: "1" },
});
child.on("exit", (code) => process.exit(code ?? 0));
