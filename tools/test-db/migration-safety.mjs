/**
 * בדיקת בטיחות מיגרציות על מסד מקומי עם נתונים מייצגים (בדויים בלבד), בלי Docker ובלי שום מסד מרוחק.
 *
 *   npm --prefix tools/test-db ci                (פעם אחת)
 *   node tools/test-db/migration-safety.mjs
 *
 * מה נבדק:
 *  1. Postgres מקומי וזמני; מוחלות המיגרציות של main בלבד (מצב Production המשוער לפני ההשקה).
 *  2. נטענים נתונים מייצגים: משתמשים (כולל 4 ספרות ותוקף כרטיס ישנים), כרטיס שמור, הזמנות, תשלומים, כרטיסיות, זיכוי, חוב,
 *     משמרת במודל הישן עם מפגשים וחיובים (אחד שולם), הרשאת PAY_CARD.
 *  3. שלב A (expand): prisma/migrations כפי שהיא, בדיוק כמו prisma migrate deploy בהשקה. אימות: שום נתון לא נמחק (גם
 *     פרטי הכרטיס הישנים עדיין קיימים, כך שהקוד הקודם ממשיך לעבוד), וברירות המחדל החדשות נכונות.
 *  4. שלב B (contract): prisma/migrations + prisma/deferred-migrations. אימות: כל השורות העסקיות נשמרו (משתמשים, הזמנות,
 *     תשלומים, כרטיסיות, יתרות, חובות, משמרות, מפגשים, חיובים), ערכי ברירת המחדל של העמודות החדשות נכונים, ומה שנמחק
 *     במכוון (פרטי כרטיס) — ורק הוא — נמחק; והסכמה הסופית זהה ל-schema.prisma.
 * מדפיס דוח ויוצא בקוד 1 אם משהו אינו תקין. אינו קורא ל-DATABASE_URL של הסביבה.
 */
import EmbeddedPostgres from "embedded-postgres";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { Client } = createRequire(path.join(root, "package.json"))("pg");
// מצב Production לפני ההשקה = המיגרציות של main: עד add_workshop_pricing, בלי add_payment_anomalies (שקיימת רק בענף)
const PRODUCTION_LAST = "20261126120000_add_workshop_pricing";
const NOT_IN_MAIN = new Set(["20261124120000_add_payment_anomalies"]);

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); }); });
const port = await freePort();
const dir = mkdtempSync(path.join(tmpdir(), "caps-migsafety-"));
const pg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "migsafety", port, persistent: false, onLog: () => {} });
const problems = [];
const check = (ok, text) => { console.log(`${ok ? "✔" : "✖"} ${text}`); if (!ok) problems.push(text); };

try {
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("caps_migsafety_test");
  const db = new Client({ host: "127.0.0.1", port, user: "postgres", password: "migsafety", database: "caps_migsafety_test" });
  await db.connect();
  const migrations = readdirSync(path.join(root, "prisma/migrations")).filter((d) => /^\d{14}_/.test(d)).sort();
  const deferred = readdirSync(path.join(root, "prisma/deferred-migrations")).filter((d) => /^\d{14}_/.test(d)).sort();
  const base = migrations.filter((m) => m <= PRODUCTION_LAST && !NOT_IN_MAIN.has(m));
  // המיגרציות מוחלות דרך prisma migrate deploy עצמו (כמו בפריסה): שלב 1 עם עותק חלקי של תיקיית המיגרציות, שלב 2 עם המלאה
  const url = `postgresql://postgres:migsafety@127.0.0.1:${port}/caps_migsafety_test`;
  const prismaCli = path.join(root, "node_modules", "prisma", "build", "index.js");
  const deploy = (migrationsDir) => {
    const cfgDir = mkdtempSync(path.join(tmpdir(), "caps-migcfg-"));
    const cfg = path.join(cfgDir, "prisma.config.ts");
    writeFileSync(cfg, `export default { schema: ${JSON.stringify(path.join(root, "prisma/schema.prisma"))}, migrations: { path: ${JSON.stringify(migrationsDir)} }, datasource: { url: ${JSON.stringify(url)} } };
`);
    const r = spawnSync(process.execPath, [prismaCli, "migrate", "deploy", "--config", cfg], { cwd: root, env: { ...process.env, DATABASE_URL: url }, encoding: "utf8" });
    rmSync(cfgDir, { recursive: true, force: true });
    if (r.status !== 0) throw new Error(`migrate deploy failed: ${(r.stdout + r.stderr).slice(-1500)}`);
  };
  /** סטייה בין המסד ל-schema.prisma: 0 = זהה, 2 = יש הבדלים (prisma migrate diff --exit-code) */
  const driftExit = () => {
    const cfgDir = mkdtempSync(path.join(tmpdir(), "caps-migcfg-"));
    const cfg = path.join(cfgDir, "prisma.config.ts");
    writeFileSync(cfg, `export default { schema: ${JSON.stringify(path.join(root, "prisma/schema.prisma"))}, datasource: { url: ${JSON.stringify(url)} } };\n`);
    const args = [prismaCli, "migrate", "diff", "--from-config-datasource", "--to-schema", path.join(root, "prisma/schema.prisma"), "--exit-code", "--config", cfg];
    const r = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
    rmSync(cfgDir, { recursive: true, force: true });
    return r.status;
  };
  /** תיקיית מיגרציות זמנית מרשימה, כפי שהיא תיראה בכל שלב */
  const folderOf = (list) => {
    const d = mkdtempSync(path.join(tmpdir(), "caps-migpart-"));
    mkdirSync(d, { recursive: true });
    for (const m of list) cpSync(path.join(root, deferred.includes(m) ? "prisma/deferred-migrations" : "prisma/migrations", m), path.join(d, m), { recursive: true });
    cpSync(path.join(root, "prisma/migrations/migration_lock.toml"), path.join(d, "migration_lock.toml"));
    return d;
  };
  const partial = folderOf(base);
  deploy(partial);
  rmSync(partial, { recursive: true, force: true });
  console.log(`applied ${base.length} migrations (main / Production state before launch)`);

  // ───────── נתונים מייצגים (בדויים) ─────────
  const q = (sql, params = []) => db.query(sql, params);
  for (const [key, name, combo] of [["ROOM1", "קפסולה 1", false], ["ROOM2", "קפסולה 2", false], ["ROOM3", "קפסולה 3", false], ["ROOM4", "קפסולה 4", false], ["WORKSHOP", "סדנאות", false], ["ROOM1_2", "1+2", true]]) {
    await q(`INSERT INTO "Room"(id,key,name,"isCombo",active,"updatedAt") VALUES ($1,$2,$3,$4,true,now()) ON CONFLICT (key) DO NOTHING`, [`room-${key}`, key, name, combo]);
  }
  await q(`INSERT INTO "User"(id,name,email,"passwordHash",role,status,gender,"cardLast4","cardExpiry","updatedAt") VALUES
    ('u-admin','Admin','admin@example.test','x','ADMIN','APPROVED','MALE',NULL,NULL,now()),
    ('u-a','Client A','a@example.test','x','CLIENT','APPROVED','MALE','4242','12/29',now()),
    ('u-b','Client B','b@example.test','x','CLIENT','APPROVED','FEMALE',NULL,NULL,now()),
    ('u-c','Client C','c@example.test','x','CLIENT','PENDING','MALE',NULL,NULL,now())`);
  await q(`INSERT INTO "PaymentMethod"(id,"userId",provider,environment,token,last4,expiry) VALUES ('pm-1','u-a','mock','SANDBOX','tok_fake','4242','12/29')`);
  await q(`INSERT INTO "Appointment"(id,"userId","roomId","startTime","endTime",status,source,"paymentStatus","paidFromBalanceMinutes","paidCashAgorot","updatedAt") VALUES
    ('ap-1','u-a','room-ROOM3', now() + interval '3 day', now() + interval '3 day 1 hour','CONFIRMED','WEB','PAID',60,0,now()),
    ('ap-2','u-a','room-ROOM1_2', now() + interval '4 day', now() + interval '4 day 1 hour','CONFIRMED','WEB','PAID',0,15000,now()),
    ('ap-3','u-b','room-ROOM4', now() - interval '2 day', now() - interval '2 day' + interval '1 hour','CONFIRMED','ADMIN','DEBT',0,0,now()),
    ('ap-4','u-b','room-ROOM4', now() + interval '1 day', now() + interval '1 day 1 hour','CANCELLED','WEB','NOT_REQUIRED',0,0,now())`);
  await q(`INSERT INTO "Payment"(id,"userId",purpose,"amountAgorot",status,environment,provider,"providerPaymentId","idempotencyKey","packageHours","appointmentId","paymentMethodId","paidAt","updatedAt") VALUES
    ('pay-pkg','u-a','PACKAGE',30000,'SUCCEEDED','SANDBOX','make-grow','prov-1','k-1',5,NULL,NULL,now(),now()),
    ('pay-bk','u-a','BOOKING',15000,'SUCCEEDED','SANDBOX','make-grow','prov-2','k-2',NULL,'ap-2','pm-1',now(),now()),
    ('pay-pend','u-b','PACKAGE',30000,'PENDING','SANDBOX','make-grow','prov-3','k-3',5,NULL,NULL,NULL,now())`);
  await q(`INSERT INTO "HoursPackage"(id,"userId",hours,"pricePaidAgorot","minutesTotal","minutesRemaining","purchasedAt","expiresAt","paymentId") VALUES ('pkg-1','u-a',5,30000,300,240,now(),now() + interval '300 day','pay-pkg')`);
  await q(`INSERT INTO "PackageUsage"(id,"packageId",kind,minutes,"appointmentId") VALUES ('pu-1','pkg-1','CONSUME',60,'ap-1')`);
  await q(`INSERT INTO "Credit"(id,"userId","minutesTotal","minutesRemaining","expiresAt",reason) VALUES ('cr-1','u-b',90,90,now() + interval '20 day','restored_from_expired_balance')`);
  await q(`INSERT INTO "Debt"(id,"userId","appointmentId","amountAgorot",status,"createdById") VALUES ('debt-1','u-b','ap-3',7500,'OPEN','u-admin')`);
  await q(`INSERT INTO "Refund"(id,"paymentId","amountAgorot",status,"idempotencyKey") VALUES ('rf-1','pay-bk',5000,'SUCCEEDED','rk-1')`);
  await q(`INSERT INTO "PaymentAuthorization"(id,"userId","appointmentId",action,"amountAgorot","packageMinutes","expiresAt") VALUES ('auth-old','u-a','ap-1','PAY_CARD',7500,0,now())`).catch(() => undefined);
  await q(`INSERT INTO "Shift"(id,"userId","roomId",weekday,"windowId","startDate","endDate",status,"occurrencePriceAgorot","monthlyPriceAgorot","createdById","paymentMethodId","paymentMode","updatedAt") VALUES ('sh-1','u-a','room-ROOM3',1,'MORNING','2026-11-30','2027-02-27','ACTIVE',12000,48000,'u-admin','pm-1','MANUAL',now())`);
  const dates = []; for (let d = new Date("2026-11-30T00:00:00Z"); d <= new Date("2027-02-27T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 7)) dates.push(d.toISOString().slice(0, 10));
  for (const [i, date] of dates.entries()) {
    const month = date < "2026-12-30" ? "2026-11" : date < "2027-01-30" ? "2026-12" : "2027-01";
    await q(`INSERT INTO "Appointment"(id,"userId","roomId","startTime","endTime",status,source,"updatedAt") VALUES ($1,'u-a','room-ROOM3',$2::text::date + interval '5 hour',$2::text::date + interval '9 hour','CONFIRMED','SHIFT',now())`, [`sap-${i}`, date]);
    await q(`INSERT INTO "ShiftOccurrence"(id,"shiftId",date,month,"startTime","endTime","priceAgorot","appointmentId","updatedAt") VALUES ($1,'sh-1',$2::text,$3,$2::text::date + interval '5 hour',$2::text::date + interval '9 hour',12000,$4,now())`, [`so-${i}`, date, month, `sap-${i}`]);
  }
  await q(`INSERT INTO "ShiftCharge"(id,"shiftId",month,"dueDate","amountAgorot","occurrenceCount","isFirst",status,"manualAmountAgorot","manualPaidOn","paidAt","updatedAt") VALUES
    ('sc-1','sh-1','2026-11','2026-11-30',48000,5,true,'PAID',48000,'2026-11-30',now(),now()),
    ('sc-2','sh-1','2026-12','2026-12-30',48000,4,false,'PENDING',NULL,NULL,NULL,now()),
    ('sc-3','sh-1','2027-01','2027-01-30',48000,4,false,'PENDING',NULL,NULL,NULL,now())`);

  const count = async (t, where = "") => Number((await q(`SELECT count(*)::int AS n FROM "${t}" ${where}`)).rows[0].n);
  const tables = ["User", "Appointment", "Payment", "HoursPackage", "PackageUsage", "Credit", "Debt", "Refund", "Shift", "ShiftOccurrence", "ShiftCharge"];
  const before = Object.fromEntries(await (async () => { const out = []; for (const t of tables) out.push([t, await count(t)]); return out; })());
  const sums = async () => (await q(`SELECT (SELECT sum("minutesRemaining") FROM "HoursPackage")::int AS pkg, (SELECT sum("minutesRemaining") FROM "Credit")::int AS cr, (SELECT sum("amountAgorot") FROM "Payment" WHERE status='SUCCEEDED')::int AS paid, (SELECT sum("amountAgorot") FROM "Debt")::int AS debt, (SELECT count(*) FROM "ShiftCharge" WHERE status='PAID')::int AS paidCharges`)).rows[0];
  const sumsBefore = await sums();

  const cols = async (t) => (await q(`SELECT column_name FROM information_schema.columns WHERE table_name=$1`, [t])).rows.map((r) => r.column_name);
  const rowsOf = async () => Object.fromEntries(await (async () => { const out = []; for (const t of tables) out.push([t, await count(t)]); return out; })());

  // ───────── שלב A (expand): prisma/migrations בלבד, כמו בהשקה ─────────
  deploy(path.join(root, "prisma/migrations"));
  console.log(`phase A: applied ${migrations.length - base.length} migrations: ${migrations.filter((m) => !base.includes(m)).join(", ")}`);
  const afterA = await rowsOf();
  for (const t of tables) check(before[t] === afterA[t], `A: ${t}: ${before[t]} -> ${afterA[t]} rows preserved`);
  check(JSON.stringify(sumsBefore) === JSON.stringify(await sums()), "A: balances/payments/debts/paid charges unchanged");
  // אחרי שלב B ב-0338895 (prisma/deferred-migrations ריקה) מיגרציית הסרת נתוני הכרטיס כבר חלק מ-prisma/migrations
  const contractDone = deferred.length === 0;
  if (contractDone) {
    check(!(await cols("User")).includes("cardLast4") && (await q(`SELECT to_regclass('"PaymentMethod"') AS t`)).rows[0].t === null, "A: stored card data removed by the already-applied contract migration (intended)");
    check((await count("PaymentAuthorization", `WHERE action::text='PAY_CARD'`)) === 0, "A: PAY_CARD authorizations removed (short-lived, intended)");
  } else {
  check((await cols("User")).includes("cardLast4") && (await count("User", `WHERE "cardLast4"='4242'`)) === 1, "A: old card columns and values still present (previous code keeps working)");
  check((await count("PaymentMethod")) === 1 && (await count("Payment", `WHERE "paymentMethodId"='pm-1'`)) === 1, "A: PaymentMethod and its references still present");
  check((await count("PaymentAuthorization", `WHERE action::text='PAY_CARD'`)) === 1, "A: PAY_CARD authorization untouched (removed only in phase B)");
  }
  if (!contractDone) {
  check((await count("Shift", `WHERE "paymentMode"='MANUAL'`)) === 1, "A: existing session paymentMode unchanged");
  const def = (await q(`SELECT column_default FROM information_schema.columns WHERE table_name='Shift' AND column_name='paymentMode'`)).rows[0]?.column_default ?? "";
  check(def.includes("MANUAL"), `A: new sessions default to MANUAL, never AUTO (default=${def})`);
  }
  check(driftExit() === (contractDone ? 0 : 2), "A: schema still differs from schema.prisma until phase B (expected: old card columns kept)");

  // ───────── שלב B (contract): + prisma/deferred-migrations ─────────
  const full = folderOf([...migrations, ...deferred]);
  deploy(full);
  rmSync(full, { recursive: true, force: true });
  console.log(`phase B: applied ${deferred.join(", ")}`);
  check(driftExit() === 0, "B: final schema identical to schema.prisma (no drift)");

  const after = await rowsOf();
  for (const t of tables) check(before[t] === after[t], `B: ${t}: ${before[t]} -> ${after[t]} rows preserved`);
  const sumsAfter = await sums();
  check(JSON.stringify(sumsBefore) === JSON.stringify(sumsAfter), `B: balances/payments/debts/paid charges unchanged ${JSON.stringify(sumsAfter)}`);
  check(!(await cols("User")).includes("cardLast4") && !(await cols("User")).includes("cardExpiry"), "card last4/expiry columns removed (intended, destructive)");
  check((await q(`SELECT to_regclass('"PaymentMethod"') AS t`)).rows[0].t === null, "PaymentMethod table (saved card tokens) removed (intended, destructive)");
  check((await count("PaymentAuthorization", `WHERE action::text='PAY_CARD'`)) === 0, "PAY_CARD authorizations removed (short-lived, intended)");
  check((await count("Shift", `WHERE "sessionModel"='MONTHS_3'`)) === 1, "existing session stays MONTHS_3 until conversion");
  check((await count("Debt", `WHERE kind='BOOKING'`)) === 1, "existing debt gets kind BOOKING");
  check((await count("Appointment", `WHERE "agreedPriceAgorot" IS NULL`)) === after.Appointment, "existing bookings have no agreed price (no guessing)");
  check((await count("User", `WHERE "adultDeclaredAt" IS NULL`)) === after.User, "existing users not auto-declared 18+ (asked before next action)");
  check((await count("HoursPackage", `WHERE "regularHourlyAgorotAtPurchase" IS NULL`)) === after.HoursPackage, "existing cards need admin-verified hourly price for refunds");
  check((await count("ShiftCharge", `WHERE status='PAID' AND "manualPaidOn"='2026-11-30'`)) === 1, "manual session payment record intact");
  // dry-run של המרת המשמרות על הנתונים שהוגרו (קריאה בלבד)
  const dry = spawnSync(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "scripts/convert-sessions.ts"], { cwd: root, env: { ...process.env, DATABASE_URL: url }, encoding: "utf8" });
  console.log((dry.stdout || "").split(String.fromCharCode(10)).filter((l) => l.includes("outcome") || l.includes("DRY-RUN")).map((l) => l.slice(0, 400)).join(String.fromCharCode(10)));
  if (dry.status !== 0) console.log((dry.stderr || "").slice(-1500));
  check(dry.status === 0 && (dry.stdout || "").includes('"manualReview":1'), "sessions conversion dry-run runs on migrated data (13-session legacy session -> manual review, nothing written)");
  check((await count("Shift", `WHERE "sessionModel"='MONTHS_3' AND "conversionNote" IS NULL`)) === 1, "dry-run wrote nothing");
  await db.end();
} catch (err) {
  problems.push(err instanceof Error ? err.message : String(err));
  console.error(err);
} finally {
  await pg.stop().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}
console.log(problems.length ? `\nFAILED (${problems.length})` : "\nALL CHECKS PASSED");
process.exit(problems.length ? 1 : 0);
