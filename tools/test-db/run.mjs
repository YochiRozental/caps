/**
 * בדיקות מסד נתונים מול PostgreSQL אמיתי ומקומי (embedded-postgres), בלי Docker ובלי שום מסד מרוחק.
 *
 *   npm --prefix tools/test-db ci      (פעם אחת: מתקין את Postgres המקומי, רק בתיקייה הזו)
 *   npm run test:db                     (כל חבילות בדיקות המסד)
 *   npm run test:db -- packages         (רק חבילות שהשם שלהן מכיל "packages")
 *
 * מה קורה: Postgres עולה בתיקייה זמנית, בפורט פנוי ועם סיסמה אקראית, רק על localhost. לכל חבילת בדיקות נוצר מסד נפרד
 * בשם *_test (שומרי הבטיחות בבדיקות דורשים מארח מקומי ושם כזה), מוחלות עליו כל המיגרציות, והבדיקות רצות. בסוף השרת
 * נעצר והתיקייה נמחקת. אין קריאה ל-DATABASE_URL של הסביבה ואין שליחת מיילים (SMTP_HOST מוסר).
 *
 * מיגרציה מדורגת: ברירת המחדל היא שלב A (prisma/migrations בלבד, כמו בהשקה וב-CI). TEST_DB_PHASE=B מוסיף את
 * prisma/deferred-migrations (הסכמה הסופית), כדי לבדוק את הקוד על שני המצבים.
 */
import EmbeddedPostgres from "embedded-postgres";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** משתנה הסביבה של כל חבילה -> קובצי הבדיקה שקוראים אותו */
const SUITES = {
  ENTRYCODE_TEST_DATABASE_URL: { db: "clinics_entrycode_test", files: ["src/lib/entry-code.test.ts"] },
  TEST_DATABASE_URL: { db: "clinics_booking_test", files: ["src/lib/booking.concurrency.test.ts"] },
  PAYMENTS_TEST_DATABASE_URL: { db: "clinics_payments_test", files: ["src/lib/payments/booking-payment.test.ts"] },
  PACKAGES_TEST_DATABASE_URL: { db: "clinics_packages_test", files: ["src/lib/payments/packages.test.ts"] },
  AUTHZ_TEST_DATABASE_URL: { db: "clinics_authz_test", files: ["src/lib/payments/ivr-authorization.test.ts"] },
  FINANCE_TEST_DATABASE_URL: { db: "clinics_finance_test", files: ["src/lib/finance/finance.test.ts"] },
  POLICY_TEST_DATABASE_URL: { db: "clinics_policy_test", files: ["src/lib/finance/policy.test.ts"] },
  ADMINLISTS_TEST_DATABASE_URL: { db: "clinics_adminlists_test", files: ["src/lib/admin/admin-lists.test.ts"] },
  MANUALORDER_TEST_DATABASE_URL: { db: "clinics_manualorder_test", files: ["src/lib/admin/manual-order.test.ts"] },
  RETRO_TEST_DATABASE_URL: { db: "clinics_retro_test", files: ["src/lib/admin/retro-booking.test.ts"] },
  CALLS_TEST_DATABASE_URL: { db: "clinics_calls_test", files: ["src/lib/calls/calls.test.ts"] },
  SHIFTS_TEST_DATABASE_URL: { db: "clinics_shifts_test", files: ["src/lib/shifts/shifts.test.ts"] },
  SESSIONS12_TEST_DATABASE_URL: { db: "clinics_sessions12_test", files: ["src/lib/shifts/sessions12.test.ts"] },
  SHIFTPURCHASE_TEST_DATABASE_URL: { db: "clinics_shiftpurchase_test", files: ["src/lib/shifts/purchase.test.ts"] },
  GOOGLE_TEST_DATABASE_URL: { db: "clinics_google_test", files: ["src/lib/google-auth.test.ts"] },
  AUTHSEC_TEST_DATABASE_URL: { db: "clinics_authsec_test", files: ["src/lib/auth-security.test.ts"] },
  REGFLOW_TEST_DATABASE_URL: { db: "clinics_regflow_test", files: ["src/app/api/register/register-flow.test.ts"] },
  PIN_TEST_DATABASE_URL: { db: "clinics_pin_test", files: ["src/lib/ivr-pin/ivr-pin.test.ts"] },
  IVR_TEST_DATABASE_URL: { db: "clinics_ivr_test", files: ["src/ivr/booking-flow.http.test.ts"] },
  IVRPAY_TEST_DATABASE_URL: { db: "clinics_ivrpay_test", files: ["src/ivr/payment-flow.http.test.ts"] },
};

const filters = process.argv.slice(2).map((s) => s.toLowerCase());
const selected = Object.entries(SUITES).filter(
  ([name, s]) => filters.length === 0 || filters.some((f) => name.toLowerCase().includes(f) || s.files.some((file) => file.toLowerCase().includes(f)))
);
if (selected.length === 0) {
  console.error(`[test-db] אין חבילה שמתאימה ל: ${filters.join(", ")}`);
  process.exit(2);
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const port = await freePort();
const password = randomBytes(16).toString("hex");
const dataDir = mkdtempSync(path.join(tmpdir(), "caps-test-pg-"));
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: "postgres", password, port, persistent: false, onLog: () => {} });
const prismaCli = path.join(root, "node_modules", "prisma", "build", "index.js");

// שלב B: תיקיית מיגרציות זמנית = prisma/migrations + prisma/deferred-migrations, עם קובץ תצורה משלה
const phaseB = process.env.TEST_DB_PHASE === "B";
let phaseConfig = null;
const phaseDir = phaseB ? mkdtempSync(path.join(tmpdir(), "caps-test-phase-b-")) : null;
if (phaseB) {
  const migDir = path.join(phaseDir, "migrations");
  for (const src of ["prisma/migrations", "prisma/deferred-migrations"]) {
    for (const m of readdirSync(path.join(root, src)).filter((d) => /^\d{14}_/.test(d))) cpSync(path.join(root, src, m), path.join(migDir, m), { recursive: true });
  }
  cpSync(path.join(root, "prisma/migrations/migration_lock.toml"), path.join(migDir, "migration_lock.toml"));
  phaseConfig = path.join(phaseDir, "prisma.phase-b.config.mjs");
  writeFileSync(phaseConfig, `export default { schema: ${JSON.stringify(path.join(root, "prisma/schema.prisma"))}, migrations: { path: ${JSON.stringify(migDir)} }, datasource: { url: process.env.DATABASE_URL } };\n`);
  console.log("[test-db] שלב B: כולל prisma/deferred-migrations");
}

let code = 1;
try {
  await pg.initialise();
  await pg.start();
  // סביבה נקייה לבדיקות: בלי חיבור מסד של הסביבה ובלי SMTP
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.SMTP_HOST;
  for (const [name, suite] of selected) {
    await pg.createDatabase(suite.db);
    const url = `postgresql://postgres:${password}@localhost:${port}/${suite.db}`;
    const migrate = spawnSync(process.execPath, [prismaCli, "migrate", "deploy", ...(phaseConfig ? ["--config", phaseConfig] : [])], {
      cwd: root,
      env: { ...env, DATABASE_URL: url },
      stdio: ["ignore", "ignore", "inherit"],
    });
    if (migrate.status !== 0) throw new Error(`[test-db] המיגרציות נכשלו עבור ${suite.db}`);
    env[name] = url;
  }
  console.log(`[test-db] PostgreSQL ${port} מוכן, ${selected.length} מסדי בדיקות עם כל המיגרציות`);
  const files = selected.flatMap(([, s]) => s.files);
  const run = spawnSync(process.execPath, ["--import", "tsx", "--experimental-test-module-mocks", "--test", ...files], { cwd: root, env, stdio: "inherit" });
  code = run.status ?? 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
} finally {
  await pg.stop().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
  if (phaseDir) rmSync(phaseDir, { recursive: true, force: true });
}
process.exit(code);
