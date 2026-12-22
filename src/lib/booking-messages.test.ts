import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  BOOKING_MESSAGES,
  MESSAGE_CODES,
  bookingErrorBody,
  isMessageCode,
  messageBody,
  messagesByCategory,
  msg,
  paymentAttemptError,
  renderMessage,
  type MessageCode,
} from "@/lib/booking-messages";
import { renderMessagesDoc } from "@/lib/booking-messages-doc";
import { BookingError } from "@/lib/booking-error";
import { PaymentFlowError } from "@/lib/payments/shared";
import { ShiftError } from "@/lib/shifts/errors";
import { FinanceError } from "@/lib/finance/errors";
import { closedDayViolation, hoursRejection, type HoursWindow } from "@/lib/opening-hours";
import { EMAIL_NOT_VERIFIED_BODY } from "@/lib/email-verification-policy";

const SRC = path.join(process.cwd(), "src");

function sourceFiles(dir = SRC, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "generated" || name === "node_modules") continue;
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}
const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");

const SAMPLE_PARAMS = { min: 15, max: 3, minutes: 10, step: 15, hours: "5, 10", note: "חג", workshop: false, canPayCash: false };

test("קטלוג: כל קוד יציב, בעל קטגוריה ותקין, וכל הודעה בעברית", () => {
  assert.ok(MESSAGE_CODES.length > 40);
  for (const code of MESSAGE_CODES) {
    assert.match(code, /^[A-Z][A-Z0-9_]+$/, code);
    const text = renderMessage(code, "client", SAMPLE_PARAMS);
    assert.ok(text.length > 3, code);
    assert.match(text, /[א-ת]/, code);
    assert.doesNotMatch(text, /undefined|NaN|\[object|\{|\}/, `${code}: ${text}`);
    assert.ok(Object.keys(messagesByCategory()).includes(BOOKING_MESSAGES[code].category), code);
  }
  assert.equal(new Set(MESSAGE_CODES).size, MESSAGE_CODES.length);
});

test("קטלוג: כל שבע הקטגוריות קיימות ולכל אחת הודעות", () => {
  const byCat = messagesByCategory();
  for (const cat of ["account", "availability", "rooms", "packages", "payments", "sessions", "general"] as const) {
    assert.ok(byCat[cat].length > 0, cat);
  }
});

test("אין דליפת מידע פנימי או טכני בהודעות (מסלול, מגדר, ספק, שמות מערכת, אנגלית)", () => {
  const forbidden = [/בנים/, /בנות/, /מגדר/, /Grow/i, /Make/i, /ספק/, /טוקן/, /token/i, /processId/i, /מזהה/, /מפתח/, /idempot/i, /stack/i, /prisma/i, /\bapi\b/i];
  for (const code of MESSAGE_CODES) {
    for (const audience of ["client", "ivr"] as const) {
      const text = renderMessage(code, audience, SAMPLE_PARAMS);
      for (const re of forbidden) assert.doesNotMatch(text, re, `${code} (${audience}): ${text}`);
      assert.doesNotMatch(text, /[A-Za-z]/, `${code} (${audience}) מכיל אותיות לטיניות: ${text}`);
    }
  }
});

test("ערכים כמו מכסת החזקות, זמן פקיעה ומכסת ססיות מגיעים מפרמטרים ולא נכתבים בהודעה", () => {
  for (const code of ["HOLD_LIMIT", "SESSION_LIMIT", "DURATION_TOO_SHORT", "DURATION_TOO_LONG", "DURATION_STEP"] as const) {
    assert.doesNotMatch(renderMessage(code), /\d/, `${code} מכיל מספר קשיח`);
  }
  assert.match(renderMessage("HOLD_LIMIT", "client", { max: 7, minutes: 33 }), /7.*33/);
  assert.match(renderMessage("SESSION_LIMIT", "client", { max: 9 }), /9/);
  assert.match(renderMessage("DURATION_TOO_SHORT", "client", { min: 45 }), /45/);
  // המקורות בקוד מעבירים את הקבועים הקיימים
  const booking = read("lib/booking.ts");
  assert.match(booking, /HOLD_LIMIT", \{ max: MAX_ACTIVE_HOLDS_PER_USER, minutes: HOLD_DURATION_MINUTES \}/);
  assert.match(booking, /DURATION_TOO_SHORT", \{ min: MIN_DURATION_MINUTES \}/);
  assert.match(booking, /DURATION_TOO_LONG", \{ max: MAX_DURATION_MINUTES \}/);
  assert.match(read("lib/shifts/purchase.ts"), /SESSION_LIMIT", \{ max: MAX_OPEN_SHIFTS_PER_USER \}/);
  assert.match(read("lib/shifts/schedule.ts"), /SESSION_LIMIT", \{ max: MAX_OPEN_SHIFTS_PER_USER \}/);
});

test("ניסוח טלפוני נפרד קיים רק כשיש בו צורך, ואינו מפנה למסך או לכפתור", () => {
  const withIvr = MESSAGE_CODES.filter((c) => (BOOKING_MESSAGES[c] as { ivr?: unknown }).ivr !== undefined);
  assert.deepEqual(withIvr.sort(), ["DAY_CLOSED", "HOLD_LIMIT", "OUTSIDE_HOURS", "ROOM_TAKEN"]);
  for (const code of withIvr) {
    const ivr = renderMessage(code, "ivr", SAMPLE_PARAMS);
    assert.notEqual(ivr, renderMessage(code, "client", SAMPLE_PARAMS));
    assert.doesNotMatch(ivr, /מוצגות|מסך|כפתור|לחצו|עמוד|[()]/);
    assert.ok(ivr.length <= 110, `${code} ארוך להקראה: ${ivr}`);
  }
  // בלי ניסוח נפרד: אותו טקסט בשני הערוצים
  assert.equal(renderMessage("PAST_TIME", "ivr"), renderMessage("PAST_TIME", "client"));
});

test("חסימות אינן מציעות פעולה שאינה זמינה, ואינן מעודדות תשלום נוסף כשמצב התשלום אינו ידוע", () => {
  for (const code of ["PAYMENT_STATE_UNKNOWN", "PAYMENT_VERIFY_FAILED", "PAYMENT_IN_PROGRESS"] as const) {
    const text = renderMessage(code);
    assert.doesNotMatch(text, /נסו שוב|לשלם שוב|בכסף/, `${code}: ${text}`);
  }
  assert.match(renderMessage("PAYMENT_STATE_UNKNOWN"), /אין לבצע תשלום נוסף/);
  // הצעת תשלום בכסף רק כשהיא זמינה באותו מסלול
  assert.doesNotMatch(renderMessage("INSUFFICIENT_BALANCE"), /בכסף/);
  assert.doesNotMatch(renderMessage("INSUFFICIENT_BALANCE", "client", { canPayCash: false }), /בכסף/);
  assert.match(renderMessage("INSUFFICIENT_BALANCE", "client", { canPayCash: true }), /בכסף/);
  // חדר סדנאות מקבל הסבר נפרד מכרטיסייה רגילה
  assert.match(renderMessage("INSUFFICIENT_BALANCE", "client", { workshop: true }), /סדנאות/);
  assert.doesNotMatch(renderMessage("INSUFFICIENT_BALANCE", "client", { workshop: false }), /סדנאות/);
  // לא כותבים שנשלח קוד אימות ולא מבטיחים עדכון
  assert.doesNotMatch(renderMessage("EMAIL_NOT_VERIFIED"), /שלחנו|נשלח/);
  for (const code of MESSAGE_CODES) assert.doesNotMatch(renderMessage(code, "client", SAMPLE_PARAMS), /נעדכן|נחזור אליכם|פנינו/, code);
});

test("שגיאות נושאות קוד יציב מהקטלוג והטקסט נגזר ממנו", () => {
  const b = new BookingError(msg("ROOM_TAKEN"));
  assert.equal(b.code, "ROOM_TAKEN");
  assert.equal(b.message, renderMessage("ROOM_TAKEN"));
  assert.equal(b.ivrMessage(), renderMessage("ROOM_TAKEN", "ivr"));
  assert.deepEqual(bookingErrorBody(b), { error: renderMessage("ROOM_TAKEN"), code: "ROOM_TAKEN" });
  // מחרוזת חופשית (הגדרות ניהול) נתמכת, בלי קוד
  const legacy = new BookingError("הודעת ניהול");
  assert.equal(legacy.code, undefined);
  assert.equal(legacy.ivrMessage(), "הודעת ניהול");
  assert.deepEqual(bookingErrorBody(legacy), { error: "הודעת ניהול" });

  const p = new PaymentFlowError(msg("HOLD_EXPIRED"), "EXPIRED");
  assert.equal(p.code, "EXPIRED");
  assert.equal(p.reason, "HOLD_EXPIRED");
  assert.equal(p.message, renderMessage("HOLD_EXPIRED"));
  assert.equal(new PaymentFlowError("טקסט", "INVALID").reason, undefined);

  const s = new ShiftError(msg("SESSION_LIMIT", { max: 4 }), "CONFLICT");
  assert.equal(s.reason, "SESSION_LIMIT");
  assert.match(s.message, /4/);
  assert.equal(new FinanceError(msg("DEBT_AMOUNT_CHANGED"), "CONFLICT").reason, "DEBT_AMOUNT_CHANGED");
});

test("גוף תגובת API אחיד: error + code, והקודים הקיימים לצרכנים נשמרים", () => {
  assert.deepEqual(messageBody("AUTH_REQUIRED"), { error: renderMessage("AUTH_REQUIRED"), code: "AUTH_REQUIRED" });
  assert.deepEqual(EMAIL_NOT_VERIFIED_BODY, { error: renderMessage("EMAIL_NOT_VERIFIED"), code: "EMAIL_NOT_VERIFIED" });
  // הקודים שהלקוח והנתיבים הקיימים מסתמכים עליהם נשארים בקטלוג באותו שם
  for (const code of [
    "AUTH_REQUIRED",
    "PROFILE_INCOMPLETE",
    "ACCOUNT_SETUP_PENDING",
    "NOT_APPROVED",
    "EMAIL_NOT_VERIFIED",
    "PAYMENT_REQUIRED",
    "PAYMENT_UNAVAILABLE",
    "NO_CLINIC_AVAILABLE",
    "INSUFFICIENT_BALANCE",
  ]) {
    assert.ok(isMessageCode(code), code);
  }
  assert.equal(isMessageCode("NOPE"), false);
});

test("דחיית שעות פעילות: ללקוח הודעה כללית בלי חשיפת המסלול, שבת ויום סגור בהודעות ייעודיות", () => {
  const girlsOnly: HoursWindow[] = [
    { id: "w", weekday: 0, date: null, startMinutes: 9 * 60, endMinutes: 12 * 60, closed: false, activity: "GIRLS", note: null, dayDefault: false } as HoursWindow,
  ];
  // יום ראשון 2030-01-06 (שעון ירושלים), 10:00 מול מסלול בנים
  const start = new Date("2030-01-06T08:00:00Z");
  const end = new Date("2030-01-06T09:00:00Z");
  const rejection = hoursRejection(girlsOnly, start, end, "WEB", "BOYS");
  assert.deepEqual(rejection, msg("OUTSIDE_HOURS"));
  assert.doesNotMatch(renderMessage(rejection!), /בנים|בנות/);
  assert.equal(hoursRejection(girlsOnly, start, end, "ADMIN", "BOYS"), null);

  const sat = closedDayViolation(new Date("2030-01-05T08:00:00Z"), new Date("2030-01-05T09:00:00Z"));
  assert.deepEqual(sat, msg("SHABBAT_CLOSED"));
});

test("כל הפניה לקוד בקוד המקור (msg / messageBody / renderMessage / BookingError) קיימת בקטלוג, וכל קוד בקטלוג בשימוש", () => {
  const files = sourceFiles().filter((f) => !f.endsWith("booking-messages.ts"));
  const used = new Set<string>();
  const refRe = /\b(?:msg|messageBody|renderMessage)\(\s*"([A-Z0-9_]+)"/g;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(refRe)) {
      assert.ok(isMessageCode(m[1]), `${path.relative(SRC, file)}: קוד לא קיים בקטלוג: ${m[1]}`);
      used.add(m[1]);
    }
  }
  // קודים שנצרכים כמחרוזת בצד הלקוח (בדיקת code === "...") נחשבים בשימוש
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const code of MESSAGE_CODES) if (new RegExp(`code === "${code}"`).test(text) || new RegExp(`"${code}"`).test(text)) used.add(code);
  }
  const unused = MESSAGE_CODES.filter((c: MessageCode) => !used.has(c));
  assert.deepEqual(unused, [], `קודים בקטלוג שאינם בשימוש: ${unused.join(", ")}`);
});

/**
 * בקבצים שעברו מעבר מלא אין ניסוח עברי חופשי להודעות חסימה: הכול מהקטלוג. (הודעות ניהול כספי, ביטולים והגדרות
 * ניהוליות שמחוץ למסלולי ההזמנה והרכישה נשארו במקומן, ומתועדות בממצאים הפתוחים.)
 */
const MIGRATED_FILES = [
  "lib/opening-hours.ts",
  "lib/payments/flow.ts",
  "lib/payments/unavailable.ts",
  "lib/payments/online-scope.ts",
  "lib/payments/balances.ts",
  "lib/payments/views.ts",
  "lib/shifts/http.ts",
  "lib/shifts/purchase.ts",
  "lib/shifts/schedule.ts",
  "lib/finance/http.ts",
  "lib/finance/debt-booking.ts",
  "app/api/appointments/route.ts",
  "app/api/appointments/auto-clinic/route.ts",
  "app/api/payments/holds/route.ts",
  "app/api/admin/payments/holds/route.ts",
  "app/api/admin/appointments/route.ts",
  "app/api/payments/packages/purchase/route.ts",
];

test("בקבצי ההזמנה והרכישה אין הודעות חסימה בעברית שנכתבו ידנית מחוץ לקטלוג", () => {
  const throwRe = /new (?:BookingError|PaymentFlowError|ShiftError|FinanceError)\(\s*(?:"[^"]*[א-ת]|`[^`]*[א-ת])/;
  const jsonRe = /\berror:\s*(?:"[^"]*[א-ת]|`[^`]*[א-ת])/;
  for (const rel of MIGRATED_FILES) {
    const text = read(rel);
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      assert.doesNotMatch(line, throwRe, `${rel}:${i + 1} ${line.trim()}`);
      assert.doesNotMatch(line, jsonRe, `${rel}:${i + 1} ${line.trim()}`);
    });
  }
  // bookingBlockBody בקובץ הפרופיל נבנה מהקטלוג
  assert.match(read("lib/profile.ts"), /messageBody\("PROFILE_INCOMPLETE"\)/);
  assert.match(read("lib/profile.ts"), /messageBody\("ACCOUNT_SETUP_PENDING"\)/);
});

test("מסך ההזמנה: אין ניסוח חסימה ידני, וכפתור מושבת מקבל הסבר צמוד", () => {
  const page = read("app/booking/page.tsx");
  assert.doesNotMatch(page, /"המועד אינו זמין להזמנה"/);
  assert.doesNotMatch(page, /הזינו תאריך תקין/);
  assert.doesNotMatch(page, /"השעה כבר עברה"/);
  assert.doesNotMatch(page, /השעה מתנגשת עם הזמנה קיימת/);
  assert.match(page, /aria-describedby=\{submitBlockReason \? "booking-block-reason"/);
  assert.match(page, /id="booking-block-reason"/);
  const availability = read("lib/booking-availability.ts");
  for (const reason of ["AUTO_PICK_STALE", "SELECT_VALID_DATE", "ROOM_TAKEN"]) assert.match(availability, new RegExp(`renderMessage\\("${reason}"\\)`));
  assert.match(page, /EMAIL_NOT_VERIFIED/);
  // Alert בעיצוב soft במסלול ההזמנה, בלי שינוי ברירת המחדל של הרכיב
  assert.match(page, /<Alert variant="soft"/);
  assert.match(read("components/ui.tsx"), /variant = "legacy"/);
});

test('התיעוד docs/booking-messages.md נגזר מהקטלוג ואינו מקור נוסף (מסונכרן, ומצהיר שנוצר אוטומטית)', () => {
  const file = readFileSync(path.join(process.cwd(), "docs", "booking-messages.md"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(file, renderMessagesDoc(), "הריצו: npm run docs:messages");
  assert.match(file, /נוצר אוטומטית/);
  for (const code of MESSAGE_CODES) assert.ok(file.includes(`\`${code}\``), code);
});

test("הקפסולה: המונח 'המכון' אינו מופיע בהודעות ללקוח", () => {
  for (const code of MESSAGE_CODES) for (const a of ["client", "ivr"] as const) assert.doesNotMatch(renderMessage(code, a, SAMPLE_PARAMS), /המכון|מכון/, code);
  assert.match(renderMessage("SHABBAT_CLOSED"), /הקפסולה סגורה בשבת/);
});

test("טלפון: הודעות שמגיעות ל-IVR אינן מפנות למסכים, לכפתורים או לאתר, וה-IVR משתמש בניסוח הטלפוני", () => {
  const reachable: MessageCode[] = [
    "INVALID_DATETIME", "END_BEFORE_START", "START_NOT_ON_HOUR", "DURATION_TOO_SHORT", "DURATION_TOO_LONG", "PAST_TIME",
    "SHABBAT_CLOSED", "DAY_CLOSED", "OUTSIDE_HOURS", "ACCOUNT_SETUP_PENDING", "ROOM_UNAVAILABLE", "ROOM_TAKEN", "HOLD_LIMIT",
  ];
  for (const code of reachable) {
    const text = renderMessage(code, "ivr", SAMPLE_PARAMS);
    assert.doesNotMatch(text, /מסך|כפתור|לחצו|ללחוץ|עמוד|באתר|קישור|הזמנות שלי|אימות המייל|״/, `${code}: ${text}`);
  }
  for (const rel of ["ivr/booking-flow.ts", "ivr/payment-flow.ts"]) {
    const src = read(rel);
    assert.match(src, /ivrMessage\(\)/, rel);
    assert.doesNotMatch(src, /instanceof BookingError\s*\?\s*err\.message/, rel);
  }
});

test("GENERIC_ERROR אינו מוצג אחרי ניסיון תשלום: מצב התשלום אינו ידוע ולכן אין עידוד לנסות שוב", () => {
  assert.doesNotMatch(renderMessage("PAYMENT_ERROR_UNKNOWN"), /נסו|נסה|לנסות|שוב/);
  assert.match(renderMessage("PAYMENT_ERROR_UNKNOWN"), /אין לבצע תשלום נוסף/);
  assert.equal(paymentAttemptError({ status: 0, data: { error: renderMessage("NETWORK_ERROR") } }), renderMessage("PAYMENT_ERROR_UNKNOWN"));
  assert.equal(paymentAttemptError({ status: 500, data: {} }), renderMessage("PAYMENT_ERROR_UNKNOWN"));
  assert.equal(paymentAttemptError({ status: 410, data: { error: "טקסט שרת" } }), "טקסט שרת");
  // הודעות שמעודדות ניסיון חוזר מוגבלות לקודים שבהם לא נפתח תשלום
  const retryCodes = MESSAGE_CODES.filter((c) => /לנסות שוב|נסו שוב/.test(renderMessage(c, "client", SAMPLE_PARAMS)));
  for (const c of retryCodes) assert.ok(!["PAYMENT_STATE_UNKNOWN", "PAYMENT_VERIFY_FAILED", "PAYMENT_ERROR_UNKNOWN", "PAYMENT_IN_PROGRESS", "PURCHASE_UNDER_REVIEW", "RESTART_BLOCKED_PAYMENT_UNKNOWN"].includes(c), c);
  // נתיבי הפעלת תשלום מחזירים את ההודעה הזהירה במקום GENERIC_ERROR
  for (const rel of [
    "app/api/payments/holds/[id]/pay/route.ts",
    "app/api/admin/payments/holds/[id]/pay/route.ts",
    "app/api/payments/packages/purchase/route.ts",
    "app/api/payments/packages/[id]/restart/route.ts",
    "app/api/payments/[id]/route.ts",
  ]) assert.match(read(rel), /paymentAttempt: true/, rel);
  assert.match(read("lib/shifts/http.ts"), /paymentErrorResponse\(err, opts\)/);
  // נקודות הלקוח שמפעילות תשלום משתמשות ב-paymentAttemptError
  for (const rel of ["components/payments/checkout.tsx", "components/payments/admin-checkout.tsx", "components/payments/hours-center.tsx", "components/shifts/purchase-panel.tsx", "components/shifts/shifts-center.tsx"]) {
    assert.match(read(rel), /paymentAttemptError\(res\)/, rel);
  }
});

test("הודעות לפני שליחת בקשה (לקוח) מגיעות מהקטלוג", () => {
  const page = read("app/booking/page.tsx");
  assert.doesNotMatch(page, /הזינו תאריך תקין/);
  assert.doesNotMatch(page, /"טוען שעות פעילות/);
  assert.match(read("lib/booking-availability.ts"), /renderMessage\("HOURS_LOADING"\)/);
  assert.match(read("components/shifts/purchase-panel.tsx"), /renderMessage\("SESSION_SELECT_SLOT"\)/);
  assert.match(read("components/payments/hours-center.tsx"), /renderMessage\("PURCHASE_UNDER_REVIEW"\)/);
  assert.doesNotMatch(read("lib/payments/client.ts"), /error: "[^"]*[א-ת]/);
});

test("רכישה פתוחה: ההודעה אינה מציעה רכישה מחדש או ביטול (מצב התשלום עלול להיות לא ידוע)", () => {
  for (const code of ["PACKAGE_PURCHASE_OPEN", "SESSION_PURCHASE_OPEN"] as const) {
    const text = renderMessage(code);
    assert.doesNotMatch(text, /להתחיל מחדש|לבטל|נסו|לנסות/, code);
    assert.match(text, /לבדוק את מצבה/, code);
  }
});

test("PAYMENT_UNAVAILABLE מותאמת להקשר: הזמנה, כרטיסייה או ססיה", () => {
  assert.match(renderMessage("PAYMENT_UNAVAILABLE"), /ההזמנה לא נקבעה/);
  assert.match(renderMessage("PAYMENT_UNAVAILABLE", "client", { context: "package" }), /הכרטיסייה לא נרכשה/);
  assert.match(renderMessage("PAYMENT_UNAVAILABLE", "client", { context: "session" }), /הססיה לא נרכשה/);
});

test("DAY_CLOSED: ההערה שמוצגת היא 'הערה לציבור' שהמנהל מזין ביודעין; ללא הערה אין סוגריים; בטלפון אין סוגריים", () => {
  assert.equal(renderMessage("DAY_CLOSED"), "הקפסולה סגורה בתאריך זה. יש לבחור תאריך אחר.");
  assert.match(renderMessage("DAY_CLOSED", "client", { note: "חג" }), /\(חג\)/);
  assert.doesNotMatch(renderMessage("DAY_CLOSED", "ivr", { note: "חג" }), /[()]/);
  assert.match(readFileSync(path.join(process.cwd(), "src", "app", "admin", "hours", "page.tsx"), "utf8"), /הערה לציבור/);
});

test("NOT_APPROVED אינו טוען שהחשבון ממתין לאישור (הקוד משמש גם חשבון חסום במסלולי הרכישה)", () => {
  assert.doesNotMatch(renderMessage("NOT_APPROVED"), /ממתין|ממתינ|בבדיקה|ימתין/);
});

test("עמוד ההזמנות: כל הודעות החסימה מוצגות במקום אחד בלבד (הסרגל התחתון), בלי כפילות באזורי הבחירה", () => {
  const page = read("app/booking/page.tsx");
  assert.doesNotMatch(page, /אין מועדים פנויים ביום זה/);
  assert.doesNotMatch(page, /booking-date-error/);
  assert.doesNotMatch(page, /auto-clinic-error|auto-clinic-stale/);
  assert.doesNotMatch(page, /autoDisabledReason/);
  // Alert של חסימה מופיע רק פעם אחת, בסרגל התחתון
  assert.equal((page.match(/\{submitBlockReason\}/g) ?? []).length, 1);
  assert.equal((page.match(/<Alert variant="soft" tone="(?:error|warning)"/g) ?? []).length, 1);
  // כל מקור חסימה מזין את הסרגל: תאריך, שעות/יום סגור, טווח, בחירה אוטומטית (ישנה ושגיאה), תפוסה, פרופיל, שגיאת שרת
  const block = page.slice(page.indexOf("const submitBlockReason"), page.indexOf("function handleManualDate"));
  for (const part of ["dateDraftInvalid", "selectedReason", "rangeError", "autoStale", "autoErrorText", "conflict", "profileIncomplete", "error", "signedOut", "pendingApproval", "roomInactive"]) assert.match(block, new RegExp(part));
  // מידע שאינו חסימה נשמר: שעות פעילות וסימון שעות שאינן זמינות
  assert.match(page, /שעות פעילות ביום זה/);
  assert.match(page, /unavailable=\{\(m\) => unavailableReason\(m\) !== null\}/);
});

test("עמוד ההזמנות: אין הודעה קבועה על שעות שעברו, ואין מסגרת ריקה כשאין שעות פעילות", () => {
  const page = read("app/booking/page.tsx");
  assert.doesNotMatch(page, /שעות שעברו אינן זמינות/);
  // המסגרת של שעות הפעילות מוצגת רק בטעינה או כשיש שעות
  assert.match(page, /\{\(!dayHours \|\| availableWindows\.length > 0\) && \(\s*<div\s+className="mb-5 text-sm rounded-xl bg-cream-50/);
  // סימון השעות שאינן זמינות (אפור וחסימת בחירה) נשמר
  assert.match(page, /unavailable=\{\(m\) => unavailableReason\(m\) !== null\}/);
});
