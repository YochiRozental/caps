import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { RunningApp } from "@/ivr/test-harness";

// בדיקות הקו מקצה לקצה: נתב ימות המשיח האמיתי, הזרימות האמיתיות ו-PostgreSQL מקומי ייעודי, בבקשות HTTP אמיתיות.
// רצות רק כש-IVR_TEST_DATABASE_URL מצביע על מסד מקומי בשם *_test (npm run test:db -- ivr).
const testUrl = process.env.IVR_TEST_DATABASE_URL;

function assertLocalTestDatabase(url: string) {
  const parsed = new URL(url);
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (!local || !parsed.pathname.endsWith("_test")) throw new Error("IVR_TEST_DATABASE_URL חייב להצביע על מסד מקומי ששמו מסתיים ב-_test");
}

const SECRET = "http-test-secret-xyz";
const PASSWORD = "739182";
const PHONE = "0501110011";
const STRANGER = "0501110099";
const OUTSIDER = "0501110077";
const NEWCOMER = "0501110055";
const UNVERIFIED = "0501110044";

/** השעון של סגירת שבת וחג בלבד: יום חול קבוע, כדי שהבדיקות ירוצו גם בשבת */
const WEEKDAY = new Date("2026-12-28T10:00:00Z");
let closureNow = WEEKDAY;
const closureClock = () => closureNow;

describe("הקו מול מסד אמיתי", { skip: !testUrl && "IVR_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let h: typeof import("@/ivr/test-harness");
  let app: RunningApp;
  let userId: string;
  let bookingDate: string;
  let packageId: string;

  let bcrypt: typeof import("bcryptjs").default;

  before(async () => {
    bcrypt = (await import("bcryptjs")).default;
    assertLocalTestDatabase(testUrl!);
    process.env.DATABASE_URL = testUrl;
    Object.assign(process.env, {
      IVR_PAYMENTS_ENABLED: "true",
      IVR_SIMULATED_PAYMENTS: "true",
      ONLINE_BOOKING_PAYMENT_ENABLED: "true",
      SHIFTS_ENABLED: "true",
      ONLINE_SHIFT_PAYMENT_ENABLED: "true",
      IVR_TEST_CALLERS: `${PHONE},${STRANGER},${NEWCOMER},${UNVERIFIED},0501110066,0501110088,0501110033,0501110022`,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "test-key",
      EMAIL_STAGING_ALLOWLIST: "@example.com",
      AUTH_SECRET: "test-auth-secret",
      PAYMENT_PROVIDER: "none",
      PHONE_RESET_TZINTUK_ENABLED: "true",
      YEMOT_TZINTUK_API_KEY: "test-tzintuk-key",
      PHONE_RESET_PEPPER: "p".repeat(40),
    });
    delete process.env.RENDER_EXTERNAL_HOSTNAME;
    delete process.env.SMTP_HOST;
    ({ prisma } = await import("@/lib/prisma"));
    h = await import("@/ivr/test-harness");
    const { createIvrApp } = await import("@/ivr/app");
    const { readLineConfig } = await import("@/ivr/config");
    const { lineHandler } = await import("@/ivr/flows/entry");
    const { hashPassword } = await import("@/lib/password");
    const { ensureRooms } = await import("@/lib/rooms-db");
    const { TEST_DATABASE_MARKER, databaseTarget } = await import("@/lib/payments/sim-provider");
    const { jerusalemTodayIso } = await import("@/lib/jerusalem-time");

    await prisma.mockProviderRecord.upsert({ where: { key: TEST_DATABASE_MARKER }, create: { key: TEST_DATABASE_MARKER, data: databaseTarget()! }, update: { data: databaseTarget()! } });
    await ensureRooms();
    const user = await prisma.user.create({
      data: {
        name: "שרה כהן", firstName: "שרה", lastName: "כהן", phone: PHONE, idNumber: "123456782", gender: "FEMALE",
        status: "APPROVED", adultDeclaredAt: new Date(), passwordHash: await hashPassword(PASSWORD),
      },
    });
    userId = user.id;
    packageId = (
      await prisma.hoursPackage.create({
        data: { userId, hours: 5, pricePaidAgorot: 13000, minutesTotal: 300, minutesRemaining: 300, expiresAt: new Date(Date.now() + 300 * 86_400_000) },
      })
    ).id;

    // יום עתידי (לפחות 3 ימים, לא שבת) עם חלון פתוח מפורש
    let at = Date.parse(`${jerusalemTodayIso()}T00:00:00Z`) + 3 * 86_400_000;
    // לא שבת, לא חג ולא ערב (שבהם ההזמנות מוגבלות)
    const { dayLimit } = await import("@/lib/shabbat/rules");
    while (dayLimit(new Date(at).toISOString().slice(0, 10))) at += 86_400_000;
    bookingDate = new Date(at).toISOString().slice(0, 10);
    await prisma.openingWindow.create({ data: { date: bookingDate, startMinutes: 8 * 60, endMinutes: 20 * 60, activity: "GIRLS" } });
    // שעות שבועיות לאותו יום: בסיס למשמרת של 12 שבועות
    await prisma.openingWindow.create({ data: { weekday: new Date(at).getUTCDay(), startMinutes: 8 * 60, endMinutes: 20 * 60, activity: "GIRLS" } });

    app = await h.startApp(createIvrApp({ secret: SECRET, line: lineHandler(readLineConfig(), undefined, closureClock) }));
  });

  // המיילים נתפסים כאן ואינם יוצאים לשום מקום
  const mails: { to: string[]; text: string }[] = [];
  // ימות מדומה: הצינתוק לא יוצא לשום מקום, והקוד שהיא "מחזירה" נקבע בבדיקה
  const tzCalls: URLSearchParams[] = [];
  let tzCode = "0482";
  const realFetch = globalThis.fetch;
  before(() => {
    globalThis.fetch = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(url).startsWith("https://www.call2all.co.il/ym/api/RunTzintuk")) {
        tzCalls.push(new URLSearchParams(String(init?.body)));
        return new Response(JSON.stringify({ responseStatus: "OK", verifyCode: tzCode }), { status: 200 });
      }
      if (!String(url).startsWith("https://api.resend.com/")) return realFetch(url, init);
      mails.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: "test" }), { status: 200 });
    }) as typeof fetch;
  });
  const mailedCode = () => mails.findLast((m) => /\b\d{6}\b/.test(m.text))!.text.match(/\b\d{6}\b/)![0];

  after(async () => {
    globalThis.fetch = realFetch;
    await app?.close();
    await prisma?.$disconnect();
  });

  let counter = 0;
  /** שיחה כמו בימות: כל הקשה נוספת מצטברת לפרמטרים. press מחזיר את תשובת השרת הבאה */
  const REC = "<record>";

  test("הקלטת מערכת קיימת מושמעת במקום הקראה, והשאר מוקרא", async () => {
    const { createIvrApp } = await import("@/ivr/app");
    const { lineHandler } = await import("@/ivr/flows/entry");
    const { readLineConfig } = await import("@/ivr/config");
    const recordings = { find: (file: string) => (file === "/90/2/001" ? file : undefined), refreshIfStale() {} };
    const other = await h.startApp(createIvrApp({ secret: SECRET, line: lineHandler(readLineConfig(), recordings, closureClock) }));
    const { text } = await h.send(other.base, `/line-${SECRET}`, "POST", [["ApiPhone", "0501110066"], ["ApiDID", "1"], ["ApiExtension", ""], ["ApiCallId", "rec-1"]]);
    assert.match(text, /^read=f-\/90\/2\/001\.t-/, text);
    assert.ok(!text.includes("ברוכים הבאים"), text);
    await h.send(other.base, `/line-${SECRET}`, "POST", [["ApiPhone", "0501110066"], ["ApiCallId", "rec-1"], ["hangup", "yes"]]);
    await other.close();
  });

  async function dial(phone = PHONE, extension = "") {
    const callId = `line-${Date.now()}-${counter++}`;
    const params: [string, string][] = [["ApiPhone", phone], ["ApiDID", "035551234"], ["ApiExtension", extension], ["ApiCallId", callId]];
    let base = app.base;
    const request = async () => (await h.send(base, `/line-${SECRET}`, "POST", params)).text;
    let last = await request();
    const call = {
      get reply() {
        return last;
      },
      async press(...answers: string[]) {
        for (const answer of answers) {
          const name = h.nextValName(last);
          assert.ok(name, `אין קלט ממתין, התשובה: ${last}`);
          // REC = כמו ימות: הקובץ נשמר בתיקייה ובשם שהקו ביקש
          const [, folder, file] = answer === REC ? (last.match(/,record,([^,]*),([^,]*),/) ?? []) : [];
          params.push([name, answer === REC ? `${folder}/${file}.wav` : answer]);
          last = await request();
        }
        return last;
      },
      /** פריסה או קריסה באמצע שיחה: הבקשה הבאה מגיעה לשרת שאין לו זיכרון ממנה */
      moveTo(other: string) {
        base = other;
      },
      async hangup() {
        params.push(["hangup", "yes"]);
        await request();
        await h.sleep(300);
      },
    };
    return call;
  }

  const ddmm = () => `${bookingDate.slice(8)}${bookingDate.slice(5, 7)}`;
  const remaining = async () => (await prisma.hoursPackage.findUniqueOrThrow({ where: { id: packageId } })).minutesRemaining;
  const appointments = (status: "CONFIRMED" | "PENDING_PAYMENT" | "CANCELLED") =>
    prisma.appointment.findMany({ where: { userId, status }, include: { room: true }, orderBy: { startTime: "asc" } });

  test("מספר שאינו בודק או חסוי מועבר לשלוחה /1 בלי הודעה, לפני זיהוי במסד", async (t) => {
    // שורת הזיהוי נרשמת אחרי כל פנייה לזיהוי לקוח במסד: בלעדיה לא היה זיהוי
    const log = t.mock.method(console, "log");
    for (const phone of [OUTSIDER, ""]) {
      const call = await dial(phone);
      assert.equal(call.reply, "go_to_folder=/1");
    }
    assert.ok(!log.mock.calls.some((c) => String(c.arguments[0]).includes("caller identity=")));
  });

  test("שיחה שהתחילה לפני כניסת השבת נסגרת בהקשה הבאה, בלי לבצע אותה", async (t) => {
    t.after(() => {
      closureNow = WEEKDAY;
    });
    const call = await dial();
    assert.match(call.reply, /להתחברות הקישו סיסמה/);
    closureNow = new Date("2027-01-02T10:00:00Z");
    await call.press(PASSWORD);
    assert.match(call.reply, /הקו סגור/, call.reply);
    assert.ok(call.reply.endsWith("&go_to_folder=hangup"), call.reply);
    assert.ok(!call.reply.includes("שלום שרה"), call.reply);
  });

  test("שיחה עם נציג מעבירה לשלוחה /3", async () => {
    const call = await dial(STRANGER);
    await call.press("9");
    await call.press("1");
    assert.equal(call.reply, "go_to_folder=/3");
  });

  test("חזרה מניתוב שלא נענה: בלי ברכה וסיסמה, אותו תהליך של השארת הודעה", async () => {
    await prisma.lineInquiry.deleteMany({});
    const call = await dial(PHONE, "3/2");
    assert.match(call.reply, /^read=t-לא הצלחנו לענות כרגע/, call.reply);
    assert.match(call.reply, /המספר לחזרה הוא.*לאישור 1, למספר אחר 2/, call.reply);
    assert.ok(!call.reply.includes("סיסמה"), call.reply);
    await call.press("1");
    assert.match(call.reply, /אמרו את שמכם המלא/, call.reply);
    await call.press(REC, "1", REC, "1");
    assert.match(call.reply, /ההודעה נשלחה/);
    assert.ok(call.reply.endsWith("&go_to_folder=hangup"), call.reply);
    const inquiry = await prisma.lineInquiry.findFirstOrThrow();
    assert.equal(inquiry.kind, "MESSAGE");
    assert.equal(inquiry.userId, userId);
    assert.match(inquiry.recordingPath ?? "", /^\/99\/inquiries\/L[0-9A-F]+\.wav$/);
    assert.match(inquiry.nameRecordingPath ?? "", /^\/99\/inquiries\/nameL[0-9A-F]+\.wav$/);
    assert.ok(inquiry.callId);
    await prisma.lineInquiry.deleteMany({});
  });

  test("בודק לא רשום שומע את תפריט הפתיחה", async () => {
    const call = await dial(STRANGER);
    assert.match(call.reply, /להרשמה הקישו 1/);
  });

  test("פתיחה: ההנחיה הממותגת, ובסיסמה נכונה: שלום והתפריט באותה השמעה", async () => {
    const call = await dial();
    assert.match(call.reply, /ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה/);
    assert.match(call.reply, /להתחברות הקישו סיסמה וסולמית, לעזרה הקישו כוכבית/);
    assert.ok(!call.reply.includes("ובסיומה"), call.reply);
    await call.press(PASSWORD);
    assert.match(call.reply, /^read=t-שלום שרה[^=]*להזמנת קליניקה 1/, call.reply);
  });

  test("סיסמה שגויה: חזרה ישירה להקשת הסיסמה, בלי תפריט עזרה, והמגבלה נשמרת", async () => {
    await prisma.pinThrottle.deleteMany({ where: { scope: "IVR_LOGIN" } });
    const call = await dial();
    assert.ok(!call.reply.includes("שרה"), "אין שם לפני אימות");
    await call.press("111222");
    assert.match(call.reply, /^read=t-הסיסמה שגויה, נסו שוב, לעזרה הקישו כוכבית=/, call.reply);
    assert.ok(!call.reply.includes("לאיפוס סיסמה"), call.reply);
    assert.ok(!call.reply.includes("נותרו"), call.reply);
    await call.press("111223", "111224", "111225");
    assert.match(call.reply, /^read=t-הסיסמה שגויה, נסו שוב/, call.reply);
    // הכישלון החמישי: אי אפשר לנסות שוב, ולכן נשמעת העזרה
    await call.press("111226");
    assert.match(call.reply, /הסיסמה שגויה/);
    assert.match(call.reply, /לאיפוס סיסמה הקישו 4, להסבר הקישו 7, למחירונים הקישו 8, לשירות לקוחות הקישו 9, לחזרה הקישו כוכבית/, call.reply);
    await call.press("*");
    await call.press(PASSWORD);
    assert.match(call.reply, /בוצעו יותר מדי ניסיונות/);
    await call.hangup();
    await prisma.pinThrottle.deleteMany({ where: { scope: "IVR_LOGIN" } });
  });

  test("כוכבית פותחת עזרה, וכוכבית בעזרה חוזרת להנחיית ההתחברות", async () => {
    const call = await dial();
    await call.press("*");
    assert.match(call.reply, /לאיפוס סיסמה הקישו 4, להסבר הקישו 7/);
    await call.press("*");
    assert.match(call.reply, /^read=t-להתחברות הקישו סיסמה וסולמית, לעזרה הקישו כוכבית=/, call.reply);
    await call.press(PASSWORD);
    assert.match(call.reply, /שלום שרה/);
  });

  /** ניתוק בפקודה נפרדת. g- בתוך ההשמעה הוא מעבר לשלוחה, וימות משמיעה "אין הגדרות" */
  function hungUp(reply: string, message: RegExp) {
    assert.match(reply, message, reply);
    assert.ok(reply.endsWith("&go_to_folder=hangup"), reply);
    assert.ok(!reply.includes("g-hangup"), reply);
  }

  /** ההנחיה בלבד, בלי שם משתנה הקלט */
  const spoken = (reply: string) => reply.replace(/=val_\d+,.*$/, "");

  /** ארבע שתיקות משמיעות שוב את אותה הנחיה עם אותה המתנה, והחמישית מנתקת */
  async function silentUntilHangup(call: Awaited<ReturnType<typeof dial>>, prompt: RegExp, secWait: number) {
    let previous = "";
    for (let play = 2; play <= 5; play++) {
      await call.press("NONE");
      assert.match(call.reply, prompt, call.reply);
      assert.match(call.reply, new RegExp(`=val_\\d+,[^,]*,[^,]*,[^,]*,${secWait},`), call.reply);
      assert.ok(!call.reply.includes("לא התקבלה"), call.reply);
      if (previous) assert.equal(spoken(call.reply), previous);
      previous = spoken(call.reply);
    }
    await call.press("NONE");
    hungUp(call.reply, /^id_list_message=t-לא התקבלה הקשה, תודה ולהתראות&/);
  }

  test("בלי הקשה בתפריט הראשי: חמש השמעות של התפריט בלבד, ואז ניתוק", async () => {
    const call = await dial();
    await call.press(PASSWORD);
    await silentUntilHangup(call, /^read=t-להזמנת קליניקה 1/, 10);
  });

  test("בלי הקשה בסיסמה: חמש השמעות בלי הברכה, בלי מעבר לעזרה, ואז ניתוק", async () => {
    const call = await dial();
    await silentUntilHangup(call, /^read=t-להתחברות הקישו סיסמה וסולמית, לעזרה הקישו כוכבית=/, 10);
  });

  test("מונה השתיקות מתאפס בשלב חדש", async () => {
    const call = await dial();
    await call.press("NONE", "NONE", "NONE", "NONE", "*");
    assert.match(call.reply, /לאיפוס סיסמה הקישו 4/, call.reply);
    await call.press("NONE", "NONE", "NONE", "NONE");
    assert.match(call.reply, /^read=t-לאיפוס סיסמה הקישו 4/, call.reply);
    await call.press("*");
    await call.press("NONE", "NONE", "NONE", "NONE", PASSWORD);
    assert.match(call.reply, /שלום שרה/, call.reply);
    await call.hangup();
  });

  test("בלי הקשה בהקלדה ובסיסמה הנוכחית: אותו כלל", async () => {
    const typing = await dial();
    await typing.press(PASSWORD, "6", "5");
    assert.match(typing.reply, /HebrewKeyboard/, typing.reply);
    await silentUntilHangup(typing, /^read=t-הקלידו את השם הפרטי החדש/, 20);

    const secret = await dial();
    await secret.press(PASSWORD, "6", "4");
    await silentUntilHangup(secret, /^read=t-הקישו את הסיסמה הנוכחית/, 10);
  });

  test("איפוס: תפריט אחיד גם בלי דואר מאומת, פנייה להנהלה נשלחת בלי אישור ביניים", async () => {
    await prisma.user.update({ where: { id: userId }, data: { email: null, emailVerifiedAt: null } });
    await prisma.lineInquiry.deleteMany({});
    const call = await dial();
    await call.press("*", "4");
    assert.match(call.reply, /^read=t-לקבלת קוד בשיחת טלפון הקישו 1, לקבלת קוד בדואר האלקטרוני הרשום הקישו 2, לפנייה להנהלה הקישו 3, לחזרה כוכבית=/, call.reply);
    await call.press("3");
    assert.match(call.reply, /אמרו את שמכם ומספר לחזרה, וסיימו בסולמית/);
    await call.press(REC);
    assert.match(call.reply, /הפנייה נרשמה, ניצור קשר לאחר אימות/, call.reply);
    assert.ok(!call.reply.includes("לשליחה 1"), call.reply);
    assert.match(call.reply, /להתחברות הקישו סיסמה וסולמית/);
    assert.equal((await prisma.lineInquiry.findFirstOrThrow()).kind, "PASSWORD_RESET");
    await call.hangup();
  });

  test("איפוס: בלי דואר מאומת (או דואר לא מאומת) אין שליחת קוד, וההשמעה זהה", async () => {
    for (const data of [{ email: null }, { email: "unverified@example.com" }]) {
      await prisma.user.update({ where: { id: userId }, data: { ...data, emailVerifiedAt: null } });
      const sent = mails.length;
      const call = await dial();
      await call.press("*", "4", "2");
      assert.match(call.reply, /^read=t-אם רשום דואר אלקטרוני בחשבון, נשלח אליו קוד\.t-הקישו את שש הספרות וסולמית=/, call.reply);
      assert.equal(mails.length, sent);
      await call.hangup();
    }
    await prisma.user.update({ where: { id: userId }, data: { email: null, emailVerifiedAt: null } });
  });

  test("סיסמה לא נקלטת ב-GET", async () => {
    const r = await h.send(app.base, `/line-${SECRET}`, "GET", [["ApiPhone", PHONE], ["ApiDID", "1"], ["ApiExtension", ""], ["ApiCallId", "get-1"]]);
    assert.match(r.text, /אימות בסיסמה אינו זמין/);
  });

  test("ניתוק לפני אישור: אין ניכוי והקליניקה משתחררת", async () => {
    const call = await dial();
    await call.press(PASSWORD, "1", "4", ddmm(), "09", "3");
    assert.match(call.reply, /קפסולה 3, יום [^=]*משעה 9 עד 10, תנוכה שעה מהיתרה, יישארו 4 שעות/, call.reply);
    assert.equal((await appointments("PENDING_PAYMENT")).length, 1);
    await call.hangup();
    assert.equal((await appointments("PENDING_PAYMENT")).length, 0);
    assert.equal(await remaining(), 300);
  });

  test("שמירה קיימת: ממשיכים בה בלי לאפס, מועד אחר רק באישור, ותשלום פתוח אינו משוחרר", async () => {
    const { createBookingHold } = await import("@/lib/booking");
    const { jerusalemWallInstant } = await import("@/lib/jerusalem-time");
    const startTime = jerusalemWallInstant(bookingDate, 9 * 60);
    const hold = (source: "WEB" | "IVR") => createBookingHold({ userId, roomKey: "ROOM3", startTime, endTime: new Date(startTime.getTime() + 3_600_000), source });
    const apptOf = (id: string) => prisma.appointment.findUniqueOrThrow({ where: { id } });
    const held = await hold("WEB");

    // אותו מועד: אותה הזמנה, וניתוק לא משחרר ולא מאריך
    const same = await dial();
    await same.press(PASSWORD, "1", "4", ddmm(), "09", "3");
    assert.match(same.reply, /הקפסולה שמורה עבורך, נותרו/, same.reply);
    await same.hangup();
    assert.equal((await apptOf(held.id)).status, "PENDING_PAYMENT");
    assert.equal((await apptOf(held.id)).holdExpiresAt!.getTime(), held.holdExpiresAt!.getTime());

    // מועד אחר: 2 משאיר
    const keep = await dial();
    await keep.press(PASSWORD, "1", "4", ddmm(), "10", "3");
    assert.match(keep.reply, /יש לך קליניקה שמורה/, keep.reply);
    await keep.press("2");
    assert.match(keep.reply, /נשארת שמורה/, keep.reply);
    assert.equal((await appointments("PENDING_PAYMENT")).length, 1);
    await keep.hangup();

    // תשלום פתוח מהאתר: לא משוחררת, לא במועד אחר ולא בשאריות של שיחה קודמת
    const payment = await prisma.payment.create({
      data: { userId, appointmentId: held.id, purpose: "BOOKING", amountAgorot: 7500, status: "PENDING", environment: "SANDBOX", provider: "mock", idempotencyKey: `booking:${held.id}:1` },
    });
    await prisma.appointment.update({ where: { id: held.id }, data: { source: "IVR" } });
    for (const hour of ["09", "10"]) {
      const paying = await dial();
      await paying.press(PASSWORD, "1", "4", ddmm(), hour, "3");
      assert.match(paying.reply, /תשלום שלא הסתיים/, paying.reply);
      await paying.hangup();
    }
    assert.equal((await apptOf(held.id)).status, "PENDING_PAYMENT");
    await prisma.payment.delete({ where: { id: payment.id } });
    await prisma.appointment.update({ where: { id: held.id }, data: { source: "WEB" } });

    // 1 מחליף, ורק את ההחזקה שנוצרה בשיחה משחררים בניתוק
    const replace = await dial();
    await replace.press(PASSWORD, "1", "4", ddmm(), "10", "3", "1");
    assert.match(replace.reply, /לאישור לפי התקנון והמדיניות 1/, replace.reply);
    assert.equal((await apptOf(held.id)).status, "CANCELLED");
    await replace.hangup();
    assert.equal((await appointments("PENDING_PAYMENT")).length, 0);
    assert.equal(await remaining(), 300);
  });

  test("שמירה של כמה שעות מהאתר: ההקראה כוללת את שעת הסיום בפועל, ו-2 משאיר אותה כמו שהיא", async () => {
    const { createBookingHold } = await import("@/lib/booking");
    const { jerusalemWallInstant } = await import("@/lib/jerusalem-time");
    const startTime = jerusalemWallInstant(bookingDate, 9 * 60);
    const endTime = new Date(startTime.getTime() + 3 * 3_600_000);
    const held = await createBookingHold({ userId, roomKey: "ROOM3", startTime, endTime, source: "WEB" });

    const call = await dial();
    await call.press(PASSWORD, "1", "4", ddmm(), "13", "3");
    assert.match(call.reply, /יש לך קליניקה שמורה, [^=]*משעה 9 עד 12, המשך להזמנה החדשה/, call.reply);
    await call.press("2");
    await call.hangup();
    const after = await prisma.appointment.findUniqueOrThrow({ where: { id: held.id } });
    assert.equal(after.status, "PENDING_PAYMENT");
    assert.equal(after.endTime.getTime(), endTime.getTime());
    assert.equal((await appointments("PENDING_PAYMENT")).length, 1);
    await prisma.appointment.delete({ where: { id: held.id } });
  });

  test("קוד כניסה: נאמר תו אחר תו אחרי אישור ההזמנה בלבד, ולא בחזרה מפרטי ההזמנה", async () => {
    const { setEntryCode } = await import("@/lib/entry-code");
    await setEntryCode(userId, "007#*");
    const before = await remaining();
    const earlier = (await prisma.appointment.findMany({ where: { userId }, select: { id: true } })).map((a) => a.id);
    try {
      const call = await dial();
      await call.press(PASSWORD, "1", "4", ddmm(), "09", "3");
      assert.ok(!call.reply.includes("הקוד לכניסה"), "לא לפני אישור ההזמנה");
      await call.press("1");
      assert.match(call.reply, /הזמנתכם אושרה בהצלחה/, call.reply);
      assert.match(call.reply, /הקוד לכניסה לקפסולה הינו, 0, 0, 7, סולמית, כוכבית/, call.reply);
      await call.press("1");
      assert.ok(!call.reply.includes("הקוד לכניסה"), call.reply);
      await call.hangup();
    } finally {
      await setEntryCode(userId, "");
      // השעה והיתרה חוזרות לבדיקות הבאות
      await prisma.appointment.deleteMany({ where: { userId, id: { notIn: earlier } } });
      await prisma.hoursPackage.update({ where: { id: packageId }, data: { minutesRemaining: before } });
    }
  });

  test("הזמנה מהיתרה לקפסולה 3, בשעה הנכונה לפי ירושלים", async () => {
    const call = await dial();
    await call.press(PASSWORD, "1", "4", ddmm(), "09", "3", "1");
    assert.match(call.reply, /הזמנתכם אושרה בהצלחה, לפרטי ההזמנה הקישו 1, להזמנה נוספת הקישו 2, לתפריט הראשי הקישו 0/, call.reply);
    const [booked] = await appointments("CONFIRMED");
    assert.equal(booked.room.key, "ROOM3");
    assert.equal(booked.source, "IVR");
    const local = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", hour: "2-digit", hourCycle: "h23" }).format(booked.startTime);
    assert.equal(local, "09");
    assert.equal(await remaining(), 240);
  });

  test("פרטי ההזמנה אחרי האישור, וכוכבית ואפס בכל שלב בלי לאבד נתונים", async () => {
    const call = await dial();
    await call.press(PASSWORD, "1", "4", ddmm());
    assert.match(call.reply, /הקישו את שעת ההתחלה בשתי ספרות/, call.reply);
    // סולמית מיותרת אחרי ארבע ספרות נבלעת
    await call.press("NONE");
    assert.ok(!call.reply.includes("לא התקבלה הקשה"), call.reply);
    await call.press("11");
    assert.match(call.reply, /לבחירה אוטומטית הקישו 7, לקפסולה 1 הקישו 1/, call.reply);
    assert.match(call.reply, /לקפסולה 1 ו2 יחד הקישו 5, לקפסולת סדנאות|לקפסולה 1 ו2 יחד הקישו 5/, call.reply);
    await call.press("2");
    assert.match(call.reply, /קפסולה 2, /, call.reply);
    assert.ok(!call.reply.includes("ביטול בפחות"), call.reply);
    await call.press("*");
    assert.match(call.reply, /לבחירה אוטומטית הקישו 7/, call.reply);
    assert.equal((await appointments("PENDING_PAYMENT")).length, 0);
    await call.press("*");
    assert.match(call.reply, /הקישו את שעת ההתחלה/, call.reply);
    await call.press("*");
    assert.match(call.reply, /הקישו יום וחודש/, call.reply);
    await call.press("*");
    assert.match(call.reply, /להיום 1, למחר 2/, call.reply);
    await call.press("4", ddmm(), "0");
    assert.match(call.reply, /להזמנת קליניקה 1/, call.reply);
  });

  test("שעה מחוץ לפעילות ושעה תפוסה: סיבה אחת, וחלופות עם הקישו", async () => {
    const closed = await dial();
    await closed.press(PASSWORD, "1", "4", ddmm(), "05");
    assert.match(closed.reply, /מחוץ לשעות הפעילות/, closed.reply);
    assert.ok(!closed.reply.includes("אין קליניקה פנויה"), closed.reply);
    assert.match(closed.reply, /לשעה 8 הקישו 1, לשעה 9 הקישו 2/, closed.reply);

    const { createAppointment } = await import("@/lib/booking");
    const { jerusalemWallInstant } = await import("@/lib/jerusalem-time");
    const other = await prisma.user.create({ data: { name: "אחרת", gender: "FEMALE", status: "APPROVED" } });
    const startTime = jerusalemWallInstant(bookingDate, 15 * 60);
    const endTime = new Date(startTime.getTime() + 3_600_000);
    for (const roomKey of ["ROOM1", "ROOM2", "ROOM3", "ROOM4", "WORKSHOP"] as const) await createAppointment({ userId: other.id, roomKey, startTime, endTime, source: "ADMIN" });
    const taken = await dial();
    await taken.press(PASSWORD, "1", "4", ddmm(), "15");
    assert.match(taken.reply, /אין קליניקה פנויה בשעה 15\.t-לשעה 14 הקישו 1, לשעה 16 הקישו 2/, taken.reply);
    await taken.press("1");
    assert.match(taken.reply, /לבחירה אוטומטית הקישו 7/, taken.reply);
    await taken.press("*");
    assert.match(taken.reply, /^read=t-לשעה 14 הקישו 1/, taken.reply);
    await taken.hangup();
    await prisma.appointment.deleteMany({ where: { userId: other.id } });
  });

  test("הרשמה בטלפון בלי דואר אלקטרוני: אחרי אישור ההנהלה אפשר להזמין", async () => {
    const { createPhoneRegistration } = await import("@/lib/registration");
    const { hashPassword } = await import("@/lib/password");
    const created = await createPhoneRegistration(prisma, { phone: "0501110022", idNumber: "000000018", passwordHash: await hashPassword(PASSWORD), nameRecordings: [] });
    assert.equal(created.kind, "created");
    const id = (created as { userId: string }).userId;
    // מה שההנהלה משלימה באישור: שם, מגדר וסטטוס
    await prisma.user.update({ where: { id }, data: { name: "רות לוי", firstName: "רות", lastName: "לוי", gender: "FEMALE", status: "APPROVED" } });
    await prisma.hoursPackage.create({ data: { userId: id, hours: 1, pricePaidAgorot: 3000, minutesTotal: 60, minutesRemaining: 60, expiresAt: new Date(Date.now() + 30 * 86_400_000) } });
    const call = await dial("0501110022");
    await call.press(PASSWORD, "1", "4", ddmm(), "12", "7");
    assert.match(call.reply, /תנוכה שעה מהיתרה, לא תישאר יתרה/, call.reply);
    await call.press("1");
    assert.match(call.reply, /הזמנתכם אושרה בהצלחה/, call.reply);
    await call.press("1");
    assert.match(call.reply, /משעה 12 עד 13[^=]*לשמיעה חוזרת הקישו 1/, call.reply);
    await call.hangup();
    assert.equal(await prisma.appointment.count({ where: { userId: id, status: "CONFIRMED" } }), 1);
    await prisma.appointment.deleteMany({ where: { userId: id } });
  });

  test("חלון משפחות: מזמינים בקו גם גבר וגם לקוח בלי מגדר; בלי מגדר, בחלון אחר אין הזמנה", async () => {
    const window = { date: bookingDate };
    const setUser = (gender: "MALE" | "FEMALE" | null) => prisma.user.update({ where: { id: userId }, data: { gender } });
    const balance = await remaining();
    const earlier = (await appointments("CONFIRMED")).map((a) => a.id);
    try {
      await prisma.openingWindow.updateMany({ where: window, data: { activity: "FAMILIES" } });
      for (const [gender, hour] of [["MALE", "10"], [null, "11"]] as const) {
        await setUser(gender);
        const call = await dial();
        await call.press(PASSWORD, "1", "4", ddmm(), hour, "3", "1");
        assert.match(call.reply, /הזמנתכם אושרה בהצלחה/, `${gender}: ${call.reply}`);
        await call.hangup();
      }
      assert.equal((await appointments("CONFIRMED")).length, earlier.length + 2);

      await prisma.openingWindow.updateMany({ where: window, data: { activity: "GIRLS" } });
      const call = await dial();
      await call.press(PASSWORD, "1", "4", ddmm(), "12");
      assert.ok(!call.reply.includes("לבחירה אוטומטית"), call.reply);
      await call.hangup();
    } finally {
      await setUser("FEMALE");
      await prisma.openingWindow.updateMany({ where: window, data: { activity: "GIRLS" } });
      await prisma.appointment.deleteMany({ where: { userId, id: { notIn: earlier } } });
      await prisma.hoursPackage.update({ where: { id: packageId }, data: { minutesRemaining: balance } });
    }
  });

  test("ביטול מעל 24 שעות מחזיר את השעה", async () => {
    const call = await dial();
    await call.press(PASSWORD, "2");
    assert.match(call.reply, /קפסולה 3/);
    await call.press("3");
    assert.match(call.reply, /שעה תוחזר ליתרה/);
    await call.press("1");
    assert.match(call.reply, /ההזמנה בוטלה/);
    assert.equal(await remaining(), 300);
  });

  test("תשלום מדומה: כשל אינו יוצר הזמנה, הצלחה יוצרת, וביטול מחזיר", async () => {
    const fail = await dial();
    await fail.press(PASSWORD, "1", "4", ddmm(), "10", "7", "5");
    assert.match(fail.reply, /לתשלום/);
    await fail.press("1");
    assert.match(fail.reply, /עסקת בדיקה/);
    await fail.press("2");
    assert.match(fail.reply, /התשלום לא בוצע/);
    assert.equal((await appointments("CONFIRMED")).length, 0);

    const ok = await dial();
    await ok.press(PASSWORD, "1", "4", ddmm(), "10", "7", "5", "1");
    // כוכבית במסך התשלום חוזרת לסיכום, ואפשר לאשר שוב בלי לבחור מחדש
    await ok.press("*");
    assert.match(ok.reply, /לאישור לפי התקנון והמדיניות 1/, ok.reply);
    await ok.press("1", "1");
    assert.match(ok.reply, /הזמנתכם אושרה בהצלחה/);
    const [booked] = await appointments("CONFIRMED");
    assert.ok(booked.paidCashAgorot > 0);
    assert.equal(booked.paidFromBalanceMinutes, 0);
    assert.equal(await remaining(), 300);

    const cancel = await dial();
    await cancel.press(PASSWORD, "2", "3", "1");
    assert.match(cancel.reply, /התשלום הוחזר/);
    const payment = await prisma.payment.findFirstOrThrow({ where: { appointmentId: booked.id, status: "SUCCEEDED" }, include: { refunds: true } });
    assert.equal(payment.provider, "ivr-sim");
    assert.equal(payment.environment, "SANDBOX");
    assert.equal(payment.refunds[0].status, "SUCCEEDED");
  });

  test("רכישת כרטיסייה בתשלום מדומה: ביטול, ואז הצלחה פעם אחת", async () => {
    const cancel = await dial();
    await cancel.press(PASSWORD, "3", "2", "1", "1", "3");
    assert.equal(await prisma.payment.count({ where: { userId, purpose: "PACKAGE", status: "PENDING" } }), 0);

    const buy = await dial();
    await buy.press(PASSWORD, "3", "2", "2", "1", "1");
    assert.match(buy.reply, /הכרטיסייה הופעלה/);
    assert.equal(await prisma.hoursPackage.count({ where: { userId, hours: 10 } }), 1);
  });

  test("אחרי 5 סיסמאות שגויות החשבון חסום גם בחיוג חדש", async () => {
    for (let i = 0; i < 5; i++) {
      const call = await dial();
      await call.press("000111");
    }
    const call = await dial();
    await call.press(PASSWORD);
    assert.match(call.reply, /יותר מדי ניסיונות/);
    await prisma.pinThrottle.deleteMany({});
  });

  test("שלוחה 7: מידע, שעות פעילות ותקנון סעיף אחר סעיף", async () => {
    const call = await dial(STRANGER);
    await call.press("7");
    assert.match(call.reply, /איך משתמשים בקו 3/);
    await call.press("4");
    assert.match(call.reply, /פתוח משעה|סגור/);
    await call.press("5", "1");
    assert.match(call.reply, /סעיפים/);
    await call.press("1");
    assert.match(call.reply, /לסעיף הבא 1/);
    await call.press("*");
    assert.match(call.reply, /להצהרת הנגישות 4/);
  });

  test("שלוחה 8: מחיר שעה ומחירי כרטיסיות", async () => {
    const call = await dial(STRANGER);
    await call.press("8", "1");
    assert.match(call.reply, /שעה בקפסולה/);
    await call.press("*", "2", "1");
    assert.match(call.reply, /לשעה, סך הכל/);
  });

  test("שלוחה 8: מחיר פרטני לחדר מוקרא בקו", async () => {
    await prisma.roomPrice.create({ data: { id: "line-room", roomKey: "ROOM3", hourlyAgorot: 9000 } });
    try {
      const call = await dial(STRANGER);
      await call.press("8", "1");
      assert.match(call.reply, /בקפסולה 3 90 שקלים/, call.reply);
    } finally {
      await prisma.roomPrice.delete({ where: { id: "line-room" } });
    }
  });

  test("שלוחה 8: כרטיסייה שנוספה או הושבתה בקטלוג משתקפת מיד בקו", async () => {
    await prisma.packageCatalogItem.create({ data: { id: "line-7", name: "שבע", hours: 7, priceAgorot: 42000 } });
    await prisma.packageCatalogItem.update({ where: { id: "regular-20" }, data: { active: false } });
    try {
      const call = await dial(STRANGER);
      await call.press("8", "2", "1");
      assert.match(call.reply, /7 שעות, 60 שקלים לשעה, סך הכל 420 שקלים/, call.reply);
      assert.doesNotMatch(call.reply, /20 שעות/, call.reply);
    } finally {
      await prisma.packageCatalogItem.delete({ where: { id: "line-7" } });
      await prisma.packageCatalogItem.update({ where: { id: "regular-20" }, data: { active: true } });
    }
  });

  test("שלוחה 9: ניתוק בכל שלב לפני האישור הסופי לא שומר פנייה", async () => {
    await prisma.lineInquiry.deleteMany({});
    const steps = ["1", "/99/inquiries/name1.wav", "1", "/99/inquiries/b.wav", "2"];
    for (let count = 0; count <= steps.length; count++) {
      const call = await dial(STRANGER);
      await call.press("9", "2", ...steps.slice(0, count));
      await call.hangup();
    }
    assert.equal(await prisma.lineInquiry.count(), 0);
  });

  test("שלוחה 9: מספר חלופי מושמע ומאושר, השם וההודעה מוקלטים מחדש, והאזנה לפני אישור", async () => {
    await prisma.lineInquiry.deleteMany({});
    const call = await dial(STRANGER);
    await call.press("9", "2");
    assert.ok(call.reply.includes([...STRANGER].join(" ")), "המספר המתקשר מושמע במלואו");
    await call.press("2", "0524444444");
    assert.ok(call.reply.includes("0 5 2 4 4 4 4 4 4 4"), call.reply);
    await call.press("2", "0525555555");
    assert.ok(call.reply.includes("0 5 2 5 5 5 5 5 5 5"), call.reply);
    await call.press("1", "/99/inquiries/name1.wav");
    assert.match(call.reply, /לאישור 1, להקלטה מחדש 2/, call.reply);
    await call.press("2", "/99/inquiries/name2.wav", "1", "/99/inquiries/m1.wav");
    assert.match(call.reply, /לאישור ושליחה 1, להאזנה 2, להקלטה מחדש 3/, call.reply);
    await call.press("2");
    assert.match(call.reply, /f-\/99\/inquiries\/m1\b/, call.reply);
    await call.press("3", "/99/inquiries/m2.wav");
    assert.equal(await prisma.lineInquiry.count(), 0, "לפני האישור הסופי אין פנייה");
    await call.press("1");
    assert.match(call.reply, /ההודעה נשלחה/);
    const [inquiry, ...rest] = await prisma.lineInquiry.findMany();
    assert.equal(rest.length, 0);
    assert.deepEqual(
      [inquiry.callerPhone, inquiry.callbackPhone, inquiry.nameRecordingPath, inquiry.recordingPath, inquiry.userId],
      [STRANGER, "0525555555", "/99/inquiries/name2.wav", "/99/inquiries/m2.wav", null],
    );
  });

  test("שלוחה 9: לקוח מחובר שמזין מספר לחזרה נשאר משויך, והמספר בחשבון לא משתנה; כוכבית מבטלת", async () => {
    await prisma.lineInquiry.deleteMany({});
    const phoneBefore = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone;
    const cancelled = await dial();
    await cancelled.press(PASSWORD, "9", "2", "1", "/99/inquiries/name3.wav", "*");
    assert.match(cancelled.reply, /להשארת הודעה 2/, cancelled.reply);
    await cancelled.hangup();
    assert.equal(await prisma.lineInquiry.count(), 0);

    const call = await dial();
    await call.press(PASSWORD, "9", "2", "2", "0524444444", "1", "/99/inquiries/name4.wav", "1", "/99/inquiries/m3.wav", "1");
    assert.match(call.reply, /ההודעה נשלחה/);
    const inquiry = await prisma.lineInquiry.findFirstOrThrow();
    assert.deepEqual([inquiry.userId, inquiry.callbackPhone], [userId, "0524444444"]);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone, phoneBefore);
    await prisma.lineInquiry.deleteMany({});
  });

  test("שלוחה 9: הודעה בלי התחברות ממספר של לקוח רשום משויכת ללקוח", async () => {
    await prisma.lineInquiry.deleteMany({});
    const call = await dial();
    await call.press("*", "9", "2", "1", "/99/inquiries/name5.wav", "1", "/99/inquiries/m4.wav", "1");
    assert.match(call.reply, /ההודעה נשלחה/, call.reply);
    assert.equal((await prisma.lineInquiry.findFirstOrThrow()).userId, userId);
    await prisma.lineInquiry.deleteMany({});
  });

  test("שלוחה 9: הקלטה שלא נקלטה: אפשר לנסות שוב או לבטל", async () => {
    await prisma.lineInquiry.deleteMany({});
    const call = await dial(STRANGER);
    await call.press("9", "2", "1", "NONE");
    assert.match(call.reply, /לא נקלטה הקלטה.*להקלטה מחדש 2, לביטול 3/, call.reply);
    await call.press("3");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    assert.equal(await prisma.lineInquiry.count(), 0);
  });

  test("שלוחה 9: בקשת ביטול עסקה אינה משנה דבר ומוסרת מספר פנייה", async () => {
    await prisma.lineInquiry.deleteMany({});
    const before = await prisma.appointment.count({ where: { userId, status: "CANCELLED" } });
    const call = await dial();
    await call.press(PASSWORD, "9", "3", "2", "1", "/99/inquiries/c.wav", "1");
    assert.match(call.reply, /בקשת הביטול נמסרה/);
    const [inquiry] = await prisma.lineInquiry.findMany();
    assert.equal(inquiry.kind, "CANCEL_TRANSACTION");
    assert.equal(inquiry.userId, userId);
    assert.equal(inquiry.detail, "כרטיסיית שעות");
    assert.equal(await prisma.appointment.count({ where: { userId, status: "CANCELLED" } }), before);
  });

  // הרשמה (הודעת הפרטיות והקלטת שם פרטי), שם משפחה, ובסיום מגיעים להקשת הזהות
  const REGISTRATION = ["1", REC, REC];
  const SUCCESS = /t-הרשמתכם לקפסולה התקבלה בהצלחה וממתינה לאישור ההנהלה, תודה ולהתראות/;
  const played = (reply: string) => [...reply.matchAll(/f-(\/99\/inquiries\/[^.=]+)/g)].map((m) => m[1]);
  const freshQuota = () => prisma.pinThrottle.deleteMany({ where: { scope: { startsWith: "PHONE_REGISTER" } } });

  test("הרשמה בטלפון: ניתוק לפני שליחה לא שומר, ושליחה יוצרת לקוח ממתין עם אישורים", async () => {
    const dropped = await dial(NEWCOMER);
    await dropped.press(...REGISTRATION, "111111118", "284917", "284917");
    assert.match(dropped.reply, /להשלמת ההרשמה הקישו 1/);
    await dropped.hangup();
    assert.equal(await prisma.user.count({ where: { phone: NEWCOMER } }), 0);

    const call = await dial(NEWCOMER);
    await call.press(...REGISTRATION, "111111118", "284917", "284917", "1");
    assert.match(call.reply, SUCCESS);
    const user = await prisma.user.findUniqueOrThrow({ where: { phone: NEWCOMER } });
    assert.equal(user.status, "PENDING");
    assert.equal(user.name, "שם להשלמה");
    assert.equal(user.firstName, null);
    const recordings = await prisma.lineInquiry.findMany({ where: { userId: user.id, kind: "REGISTRATION_NAME" }, orderBy: { detail: "desc" } });
    assert.deepEqual(recordings.map((r) => r.detail), ["שם פרטי", "שם משפחה"]);
    for (const recording of recordings) assert.match(recording.recordingPath!, /^\/99\/inquiries\/name[0-9A-ZL]+\.wav$/);
    assert.equal(user.email, null);
    assert.equal(user.gender, null);
    assert.equal(user.adultDeclarationSource, "PHONE");
    assert.equal(await prisma.legalAcceptance.count({ where: { userId: user.id, method: "PHONE" } }), 2);

    const again = await dial(NEWCOMER);
    await again.press("284917");
    assert.match(again.reply, /ממתין לאישור/);
    assert.ok(!again.reply.includes("להזמנת קליניקה 1"));
    await again.press("6", "1");
    assert.match(again.reply, /מצב החשבון ממתין/);
  });

  const CONSENT = "בני 18 ומעלה שקראו או שמעו את התקנון ואת מדיניות הפרטיות ומסכימים לתקנון, להשלמת ההרשמה הקישו 1, לשמיעת התקנון הקישו 2, לשמיעת מדיניות הפרטיות הקישו 3, לתיקון הפרטים הקישו 4";

  test("רצף מלא כמו בשיחה: הנוסח המדויק של כל שלב, הסכמה רק בסוף, בלי {privacy}", async () => {
    await freshQuota();
    const phone = "0501110088";
    const call = await dial(phone);
    const replies = [call.reply];
    for (const answer of ["1", REC, REC, "222222226", "284917", "284917"]) replies.push(await call.press(answer));
    const [opening, first, last, id, password, confirm, summary] = replies.slice(0, 1).concat(replies.slice(1));
    // לפני ההסכמה הסופית אין משתמש במסד
    assert.equal(await prisma.user.count({ where: { phone } }), 0);
    const done = await call.press("1");

    assert.match(opening, /^read=t-ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה\.t-להרשמה הקישו 1, להסבר על המערכת הקישו 7, למחירונים הקישו 8, לשירות לקוחות הקישו 9=/, opening);
    // הודעת הפרטיות והקלטת השם הפרטי באותה השמעה, בלי הקשה
    assert.match(first, /^id_list_message=t-הפרטים שתמסרו נדרשים להרשמה ונמסרים מרצונכם הם ישמשו לניהול החשבון ולמתן שירות, ויהיו נגישים להנהלת הקפסולה ולספקי השירות שלה\.t-אמרו את שמכם הפרטי לאחר הצפצוף, לסיום הקישו סולמית&read=t-,=val_\d+,no,record,/, first);
    // כל הנחיה נשמעת פעם אחת בדיוק (ב-id_list_message שלפני ההקלטה), וקריאת ההקלטה נושאת רק פסיק שאינו מוקרא
    for (const [reply, prompt] of [[first, "אמרו את שמכם הפרטי לאחר הצפצוף, לסיום הקישו סולמית"], [last, "אמרו את שם המשפחה לאחר הצפצוף, לסיום הקישו סולמית"]]) {
      assert.equal(reply.split(prompt).length - 1, 1, reply);
      assert.ok(reply.indexOf(prompt) < reply.indexOf("&read="), reply);
      assert.match(reply, /&read=t-,=val_\d+,no,record,/, reply);
    }
    assert.match(last, /^id_list_message=t-אמרו את שם המשפחה לאחר הצפצוף, לסיום הקישו סולמית&read=t-,=val_\d+,no,record,/, last);
    // תשע ספרות בדיוק, בלי צורך בסולמית
    assert.match(id, /^read=t-הקישו את מספר הזהות שלכם, תשע ספרות=val_\d+,no,9,1,/, id);
    assert.match(password, /^read=t-בחרו סיסמה בת שש ספרות לפחות, ובסיומה הקישו סולמית=/, password);
    assert.match(confirm, /^read=t-הקישו שוב את הסיסמה ובסיומה סולמית=/, confirm);
    // הסיכום וההסכמה בהשמעה אחת, ואחריה אין אישור נוסף
    assert.match(summary, /^read=t-השם שהוקלט\.f-\/99\/inquiries\/name[0-9A-ZL]+\.f-\/99\/inquiries\/name[0-9A-ZL]+\.t-מספר הזהות שהוקש\.t-2 2 2 2 2 2 2 2 6\.t-/, summary);
    assert.ok(summary.includes(CONSENT.replace(/,/g, ",")) || summary.includes(CONSENT), summary);
    assert.match(done, SUCCESS);
    hungUp(done, /^id_list_message=/);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { phone } })).status, "PENDING");
    // ההקלטות מושמעות פעם אחת בלבד, בסיכום
    assert.deepEqual(replies.map((r) => played(r).length).filter(Boolean), [2]);
    for (const reply of [...replies, done]) assert.ok(!/[{}]/.test(reply), reply);
  });

  test("שמיעת תקנון ומדיניות חוזרת ישר לתפריט ההסכמה, בלי השמעה חוזרת של השמות והזהות", async () => {
    await freshQuota();
    const call = await dial("0501110066");
    await call.press(...REGISTRATION, "123456782", "284917", "284917");
    assert.ok(call.reply.includes("השם שהוקלט"));
    await call.press("2");
    assert.match(call.reply, /לסעיף הבא 1/);
    await call.press("*");
    assert.match(call.reply, /^read=t-בני 18 ומעלה/, call.reply);
    await call.press("3", "0");
    assert.match(call.reply, /^read=t-בני 18 ומעלה/, call.reply);
    assert.equal(played(call.reply).length, 0);
    // שמיעה עד הסוף חוזרת לאותו תפריט
    await call.press("2");
    let guard = 0;
    while (/לסעיף הבא/.test(call.reply) && guard++ < 40) await call.press("1");
    ends(call.reply, ", סוף המסמך, לקודם 2");
    assert.match(call.reply, /,1,3,/, "המתנה קצרה בסעיף האחרון");
    await call.press("1");
    assert.match(call.reply, /ההקשה אינה תקינה/, call.reply);
    await call.press("2");
    assert.match(call.reply, /לסעיף הבא 1, לקודם 2|לסעיף הבא 1.t-לקודם 2/, call.reply);
    await call.press("1", "NONE");
    assert.match(call.reply, /^read=t-בני 18 ומעלה/, call.reply);
    // מדיניות הפרטיות: אותה התנהגות
    await call.press("3");
    guard = 0;
    while (/לסעיף הבא/.test(call.reply) && guard++ < 40) await call.press("1");
    await call.press("NONE");
    assert.match(call.reply, /^read=t-בני 18 ומעלה/, call.reply);
    await call.hangup();
    assert.equal(await prisma.user.count({ where: { phone: "0501110066" } }), 0);
  });

  test("הודעת ביטול עסקה בשירות לא מקריאה סוגריים", async () => {
    const call = await dial("0501110066");
    await call.press("9", "3");
    assert.match(call.reply, /פרטים נוספים במדיניות הפרטיות/, call.reply);
    assert.ok(!/[{}]/.test(call.reply), call.reply);
    await call.hangup();
  });

  test("כוכבית: שלב אחד אחורה, והנתונים שנאספו נשמרים", async () => {
    await freshQuota();
    const call = await dial("0501110066");
    await call.press(...REGISTRATION, "123456782", "284917", "*");
    assert.match(call.reply, /בחרו סיסמה/);
    await call.press("*");
    assert.match(call.reply, /מספר הזהות שלכם/);
    await call.press("*");
    assert.match(call.reply, /שם המשפחה/);
    await call.press(REC, "222222226", "284917", "284917", "*");
    assert.match(call.reply, /הקישו שוב את הסיסמה/);
    // אימות חוזר מול הסיסמה שכבר נבחרה, ומשם שוב לסיכום
    await call.press("284917");
    assert.match(call.reply, /2 2 2 2 2 2 2 2 6/);
    await call.hangup();
  });

  test("תיקון מהסיכום חוזר ישר לסיכום", async () => {
    await freshQuota();
    const call = await dial("0501110066");
    await call.press(...REGISTRATION, "123456782", "284917", "284917");
    const names = played(call.reply);
    await call.press("4");
    assert.match(call.reply, /^read=t-לתיקון השם הקישו 1, לתיקון מספר הזהות הקישו 2=/, call.reply);
    await call.press("1");
    assert.match(call.reply, /שמכם הפרטי/);
    await call.press(REC);
    assert.match(call.reply, /שם המשפחה/);
    await call.press(REC);
    assert.match(call.reply, /להשלמת ההרשמה הקישו 1/);
    assert.notDeepEqual(played(call.reply), names);
    await call.press("4", "2");
    assert.match(call.reply, /מספר הזהות שלכם/);
    await call.press("222222226");
    assert.match(call.reply, /2 2 2 2 2 2 2 2 6\.t-בני 18 ומעלה/, call.reply);
    await call.press("4", "*");
    assert.match(call.reply, /להשלמת ההרשמה הקישו 1/, call.reply);
    await call.hangup();
  });

  test("אפס: ביטול רק באישור, והמשך חוזר לאותו שלב. ביטול לא שומר כלום", async () => {
    await freshQuota();
    const phone = "0501110066";
    const call = await dial(phone);
    for (const [before, prompt] of [
      [["1", REC, REC], /מספר הזהות שלכם/],
      [["123456782"], /בחרו סיסמה/],
      [["284917"], /הקישו שוב את הסיסמה/],
      [["284917"], /להשלמת ההרשמה הקישו 1/],
    ] as const) {
      await call.press(...before, "0");
      assert.match(call.reply, /לביטול ההרשמה הקישו 1, להמשך 2, בביטול ההרשמה לא תישמר/, call.reply);
      await call.press("2");
      assert.match(call.reply, prompt);
    }
    await call.press("0", "1");
    assert.match(call.reply, /הפעולה בוטלה, לא בוצע שינוי\.t-ברוכים|הפעולה בוטלה, לא בוצע שינוי\.t-להרשמה/, call.reply);
    await call.hangup();
    assert.equal(await prisma.user.count({ where: { phone } }), 0);
  });

  test("קלט שגוי ושתיקה נשארים בשלב, עם מגבלת ניסיונות", async () => {
    await freshQuota();
    const phone = "0501110066";
    const call = await dial(phone);
    await call.press("1", "NONE");
    assert.match(call.reply, /^id_list_message=t-לא נקלטה הקלטה\.t-אמרו את שמכם הפרטי[^&]*&read=t-,=/, call.reply);
    assert.ok(!call.reply.includes("הפרטים שתמסרו"), call.reply);
    await call.press(REC, REC, "123456789");
    assert.match(call.reply, /מספר הזהות אינו תקין, נסו שוב\.t-הקישו את מספר הזהות/, call.reply);
    await call.press("12345");
    assert.match(call.reply, /מספר הזהות אינו תקין/);
    await call.press("123456782", "111111");
    assert.match(call.reply, /הסיסמה פשוטה מדי[^=]*בחרו סיסמה בת/, call.reply);
    await call.press("284917", "284918");
    assert.match(call.reply, /שתי ההקשות אינן זהות[^=]*בחרו סיסמה בת/, call.reply);
    assert.ok(!call.reply.includes("מספר הזהות"), call.reply);
    await call.press("284917", "284917", "7");
    assert.match(call.reply, /ההקשה אינה תקינה\.t-בני 18/, call.reply);
    await call.press("NONE");
    assert.match(call.reply, /^read=t-בני 18/, call.reply);
    assert.ok(!call.reply.includes("השם שהוקלט"), call.reply);
    await call.hangup();

    // פעם שלישית באותו שלב: ההרשמה מבוטלת
    const failing = await dial(phone);
    await failing.press(...REGISTRATION, "284917");
    assert.match(failing.reply, /מספר הזהות אינו תקין/);
    await failing.press("1", "2");
    assert.match(failing.reply, /הפעולה בוטלה, לא בוצע שינוי/, failing.reply);
    await failing.hangup();

    const silent = await dial(phone);
    await silent.press("1", REC, REC, "NONE", "NONE", "NONE", "NONE", "NONE");
    hungUp(silent.reply, /^id_list_message=t-לא התקבלה הקשה, תודה ולהתראות&/);
    assert.equal(await prisma.user.count({ where: { phone } }), 0);
  });

  test("לוגי השרת: בלי סיסמה, זהות, טלפון, הקלטות או הסוד, ועם זמני תשובה", async (t) => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      t.mock.method(console, method, (...args: unknown[]) => lines.push(args.map(String).join(" ")));
    }
    await prisma.pinThrottle.deleteMany({ where: { scope: { startsWith: "PHONE_REGISTER" } } });
    const phone = "0501110033";
    const call = await dial(phone);
    await call.press(...REGISTRATION, "123456782", "735192", "735192", "1");
    await call.hangup();
    const login = await dial(PHONE);
    await login.press("908172");
    await login.hangup();
    const out = lines.join("\n");
    for (const secret of ["735192", "908172", "123456782", phone, PHONE, SECRET, "/99/inquiries", "val_"]) {
      assert.ok(!out.includes(secret), `בלוג מופיע: ${secret}`);
    }
    assert.match(out, /\[ivr\] answered callId=line-[\d-]+ step=\d+ status=200 ms=\d+/);
  });

  test("השרת הוחלף באמצע שיחה: לא חוזרים לתפריט הפתיחה כאילו זו שיחה חדשה", async (t) => {
    const { createIvrApp } = await import("@/ivr/app");
    const { lineHandler } = await import("@/ivr/flows/entry");
    const { readLineConfig } = await import("@/ivr/config");
    const restarted = await h.startApp(createIvrApp({ secret: SECRET, line: lineHandler(readLineConfig(), undefined, closureClock) }));
    // הסגירה גם בכשל, אחרת תהליך הבדיקות לא מסתיים
    t.after(() => restarted.close());
    const call = await dial("0501110033");
    await call.press(...REGISTRATION);
    call.moveTo(restarted.base);
    await call.press("123456782");
    assert.match(call.reply, /השיחה נקטעה/, call.reply);
    hungUp(call.reply, /^id_list_message=/);
    assert.ok(!call.reply.includes("ברוכים הבאים"), call.reply);
    assert.equal(await prisma.user.count({ where: { phone: "0501110033" } }), 0);
  });

  test("סולמית אחרי תשע ספרות של זהות נבלעת: אין \"לא התקבלה הקשה\" והסיסמה נשארת לפני המתקשרת", async () => {
    await freshQuota();
    const call = await dial("0501110066");
    await call.press(...REGISTRATION, "123456782");
    assert.match(call.reply, /בחרו סיסמה בת שש ספרות/, call.reply);
    // הסולמית מגיעה מיד כהקשה ריקה לשלב הבא
    await call.press("NONE");
    assert.match(call.reply, /^read=t-בחרו סיסמה בת שש ספרות לפחות, ובסיומה הקישו סולמית=/, call.reply);
    assert.ok(!call.reply.includes("לא התקבלה הקשה"), call.reply);
    // הסולמית שנבלעה אינה נספרת: אחריה עוד ארבע שתיקות לפני ניתוק
    await call.press("NONE", "NONE", "NONE", "NONE");
    assert.match(call.reply, /^read=t-בחרו סיסמה/, call.reply);
    await call.press("284917", "284917");
    assert.match(call.reply, /בני 18/, call.reply);
  });

  test("מגבלת ההרשמה: שיחה שנקטעה לפני שליחה לא נספרת, ושליחות כן", async () => {
    const phone = "0501110033";
    await prisma.pinThrottle.deleteMany({ where: { scope: { startsWith: "PHONE_REGISTER" } } });
    for (let i = 0; i < 4; i++) {
      const dropped = await dial(phone);
      await dropped.press("1");
      assert.match(dropped.reply, /אמרו את שמכם הפרטי/, dropped.reply);
      await dropped.hangup();
    }
    // שלוש שליחות עם זהות קיימת: כל אחת נספרת
    for (let i = 0; i < 3; i++) {
      const call = await dial(phone);
      await call.press(...REGISTRATION, "123456782", "284917", "284917", "1");
      assert.match(call.reply, /לא ניתן להשלים את ההרשמה/, call.reply);
      await call.hangup();
    }
    const blocked = await dial(phone);
    await blocked.press("1");
    assert.match(blocked.reply, /לא ניתן להירשם כרגע/, blocked.reply);
  });

  test("הרשמה עם זהות קיימת: לא נוצר חשבון, לא מתגלה דבר, ונפתחת פנייה", async () => {
    await prisma.lineInquiry.deleteMany({});
    const before = await prisma.user.count();
    const call = await dial(STRANGER);
    await call.press(...REGISTRATION, "123456782", "284917", "284917", "1");
    assert.match(call.reply, /לא ניתן להשלים את ההרשמה בטלפון/);
    assert.equal(await prisma.user.count(), before);
    const inquiry = await prisma.lineInquiry.findFirstOrThrow();
    assert.equal(inquiry.kind, "EXISTING_ID");
    // להנהלה: שתי הקלטות השמות, ואיזה פרט תפוס ועל ידי מי. כאן רק הזהות (המספר המתקשר אינו רשום)
    assert.ok(inquiry.recordingPath && inquiry.secondRecordingPath && inquiry.recordingPath !== inquiry.secondRecordingPath);
    assert.equal(inquiry.phoneMatchUserId, null);
    assert.equal(inquiry.idMatchUserId, (await prisma.user.findFirstOrThrow({ where: { idNumber: "123456782" } })).id);
  });

  test("איפוס סיסמה בקוד מהמייל: קוד שגוי נדחה, קוד נכון מחליף ומנתק התחברויות", async () => {
    await prisma.user.update({ where: { id: userId }, data: { email: "sara@example.com", emailVerifiedAt: new Date() } });
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const call = await dial();
    await call.press("*", "4", "2");
    const code = mailedCode();
    await call.press(code === "000000" ? "000001" : "000000");
    assert.match(call.reply, /הקוד שגוי/);
    await call.press(code, "111111");
    assert.match(call.reply, /פשוטה מדי/);
    await call.press("918273", "918273");
    assert.match(call.reply, /^read=t-הסיסמה הוחלפה, להתחברות הקישו אותה וסולמית=/, call.reply);
    await call.press("918273");
    assert.match(call.reply, /להזמנת קליניקה 1/);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(after.sessionVersion, before.sessionVersion + 1);
  });

  const clearTz = async () => {
    await prisma.phoneResetCode.deleteMany({ where: { userId } });
    await prisma.pinThrottle.deleteMany({ where: { scope: { startsWith: "PHRESET_" } } });
    tzCalls.length = 0;
  };

  test("איפוס בצינתוק: שליחה למספר הרשום, חיוג חוזר, קוד שגוי ונכון, והחלפת סיסמה", async () => {
    await clearTz();
    tzCode = "0482";
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const { result: first, output } = await h.captureConsole(async () => {
      const call = await dial();
      await call.press("*", "4", "1");
      return call;
    });
    // השיחה נשארת פעילה: קוראים ארבע ספרות, והמתנה ארוכה
    assert.match(first.reply, /נשלחה אליכם שיחת אימות.*הקישו את ארבע הספרות.*לחייג אלינו שוב/);
    assert.match(first.reply, /=val_\d+,no,4,1,30,/);
    assert.ok(!first.reply.includes("hangup"), first.reply);
    await first.hangup();
    assert.ok(!output.includes("0482"), "הקוד אינו נרשם בלוג");
    assert.equal(tzCalls.length, 1);
    assert.equal(tzCalls[0].get("phones"), PHONE);
    assert.equal(tzCalls[0].get("callerId"), "RAND");
    const stored = await prisma.phoneResetCode.findFirstOrThrow({ where: { userId } });
    assert.notEqual(stored.codeHmac, "0482");
    assert.equal(stored.codeHmac.length, 64);
    assert.ok(stored.expiresAt.getTime() - stored.createdAt.getTime() === 5 * 60_000);

    const again = await dial();
    assert.match(again.reply, /יש לכם איפוס סיסמה פעיל/);
    await again.press("1");
    await again.press("9999");
    assert.match(again.reply, /הקוד שגוי/);
    await again.press("0482");
    assert.match(again.reply, /הקוד אומת/);
    await again.press("918274", "918274");
    assert.match(again.reply, /הסיסמה הוחלפה/);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(after.sessionVersion, before.sessionVersion + 1);
    // אין צינון: כמו אחרי איפוס במייל
    assert.equal(after.coolingOffUntil, null);
    assert.ok(!again.reply.includes("24 שעות"), again.reply);
    assert.ok((await prisma.phoneResetCode.findFirstOrThrow({ where: { userId } })).usedAt);
    assert.equal(await prisma.auditLog.count({ where: { userId, action: "PASSWORD_RESET_TZINTUK_SENT" } }), 1);

    const login = await dial();
    assert.match(login.reply, /להתחברות הקישו סיסמה/);
    await login.press("918274");
    assert.match(login.reply, /להזמנת קליניקה 1/);
    // הקוד חד-פעמי
    const { verifyPhoneReset } = await import("@/lib/phone-reset");
    assert.equal(await verifyPhoneReset(prisma, { userId, code: "0482" }), "none");
  });

  test("איפוס בצינתוק באותה שיחה: אימות בלי סולמית ובלי צינתוק נוסף, וסולמית מיותרת נבלעת", async () => {
    await clearTz();
    tzCode = "7310";
    const call = await dial();
    await call.press("*", "4", "1");
    await call.press("7310");
    assert.match(call.reply, /הקוד אומת/);
    await call.press("NONE");
    assert.match(call.reply, /בחרו סיסמה/);
    await call.press(PASSWORD, PASSWORD);
    assert.match(call.reply, /הסיסמה הוחלפה/);
    assert.equal(tzCalls.length, 1);
  });

  test("איפוס בצינתוק: שלושה קודים שגויים מבטלים את הקוד, וקוד חדש מבטל את הקודם", async () => {
    await clearTz();
    tzCode = "1357";
    const c1 = await dial();
    await c1.press("*", "4", "1");
    await prisma.phoneResetCode.updateMany({ where: { userId }, data: { createdAt: new Date(Date.now() - 120_000) } });
    tzCode = "2468";
    const c2 = await dial();
    assert.match(c2.reply, /יש לכם איפוס סיסמה פעיל/);
    // 2 = התחלה מחדש, ואז 1 = קוד בשיחת טלפון
    await c2.press("2", "1");
    assert.match(c2.reply, /נשלחה אליכם שיחת אימות/);
    const rows = await prisma.phoneResetCode.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
    assert.equal(rows.length, 2);
    assert.ok(rows[0].invalidatedAt, "הקוד הקודם בוטל");
    assert.equal(rows.filter((r) => !r.invalidatedAt && !r.usedAt).length, 1);

    const c3 = await dial();
    await c3.press("1", "1111", "2222", "3333");
    assert.match(c3.reply, /יותר מדי ניסיונות/);
    const { verifyPhoneReset } = await import("@/lib/phone-reset");
    assert.equal(await verifyPhoneReset(prisma, { userId, code: "2468" }), "none");
  });

  test("איפוס בצינתוק: חשבון חסום ומנהל אינם זכאים, כשל ימות לא שומר קוד, ותקרות", async () => {
    const { requestPhoneReset } = await import("@/lib/phone-reset");
    await clearTz();
    const sent: string[] = [];
    const ok = async (phone: string) => (sent.push(phone), { ok: true as const, code: "1234" });

    await prisma.user.update({ where: { id: userId }, data: { status: "BLOCKED" } });
    assert.equal((await requestPhoneReset(prisma, { userId, send: ok })).outcome, "ineligible");
    await prisma.user.update({ where: { id: userId }, data: { status: "APPROVED", role: "ADMIN" } });
    assert.equal((await requestPhoneReset(prisma, { userId, send: ok })).outcome, "ineligible");
    await prisma.user.update({ where: { id: userId }, data: { role: "CLIENT" } });
    assert.equal(sent.length, 0);

    const t0 = new Date();
    const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
    const failed = await requestPhoneReset(prisma, { userId, now: t0, send: async () => ({ ok: false as const, reason: "no_code" as const }) });
    assert.equal(failed.outcome, "failed");
    assert.equal(await prisma.phoneResetCode.count({ where: { userId } }), 0);
    assert.equal((await requestPhoneReset(prisma, { userId, now: at(1), send: ok })).outcome, "sent");
    assert.equal((await requestPhoneReset(prisma, { userId, now: at(10), send: ok })).outcome, "cooldown");
    assert.equal((await requestPhoneReset(prisma, { userId, now: at(130), send: ok })).outcome, "sent");
    // התקרה לשעה: שלוש שליחות (כולל הכושלת) ואז חסימה
    assert.deepEqual(await requestPhoneReset(prisma, { userId, now: at(260), send: ok }), { outcome: "limited", retryAfterSeconds: 3340 });
    assert.deepEqual(sent, [PHONE, PHONE]);

    // דחייה מפורשת של ימות לא מנצלת את מכסת השליחות, אבל נספרת כניסיון: שישה בשעה
    await clearTz();
    await prisma.phoneResetCode.deleteMany({ where: { userId } });
    const rejected = async () => ({ ok: false as const, reason: "rejected" as const, notSent: true });
    for (let i = 0; i < 6; i++) assert.equal((await requestPhoneReset(prisma, { userId, now: t0, send: rejected })).outcome, "failed");
    const count = async (scope: string) => (await prisma.pinThrottle.findFirst({ where: { scope } }))?.failedCount;
    assert.equal(await count("PHRESET_USER_H"), 0);
    assert.equal(await count("PHRESET_ALL_D"), 0);
    assert.deepEqual(await requestPhoneReset(prisma, { userId, now: at(60), send: ok }), { outcome: "limited", retryAfterSeconds: 3540 });
    assert.equal(sent.length, 2, "מעבר למכסת הניסיונות לא פונים לימות");

    // אחרי ארבעה ניסיונות נוספים מוצתה גם המכסה היומית, וההמתנה היא לפיה
    for (let i = 0; i < 4; i++) await requestPhoneReset(prisma, { userId, now: at(3600), send: rejected });
    assert.deepEqual(await requestPhoneReset(prisma, { userId, now: at(3660), send: ok }), { outcome: "limited", retryAfterSeconds: 82740 });

    const { waitText } = await import("@/ivr/flows/password");
    assert.deepEqual([30, 120, 3340, 3600, 7200, 82740].map(waitText), ["דקה", "שתי דקות", "56 דקות", "שעה", "שעתיים", "23 שעות"]);

    await clearTz();
    sent.length = 0;
    const cap = { PHONE_RESET_TZINTUK_DAILY_CAP: "1" };
    assert.equal((await requestPhoneReset(prisma, { userId, send: ok, env: cap })).outcome, "sent");
    await prisma.phoneResetCode.updateMany({ where: { userId }, data: { createdAt: new Date(Date.now() - 120_000) } });
    // התקרה הכללית אינה "מגבלה שלכם", ולכן בלי זמן המתנה
    assert.deepEqual(await requestPhoneReset(prisma, { userId, send: ok, env: cap }), { outcome: "limited" });
    assert.equal(sent.length, 1);
    await clearTz();
  });

  const accountUser = () => prisma.user.findUniqueOrThrow({ where: { id: userId } });
  /** לכל בדיקה: סיסמה ידועה, בלי חסימות, ושיחה מחוברת בתוך שלוחה 6 */
  async function inAccount(data: { status?: "APPROVED" | "BLOCKED" } = {}) {
    const { hashPassword } = await import("@/lib/password");
    await prisma.pinThrottle.deleteMany({});
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(PASSWORD), status: "APPROVED", mustChangePassword: false, ...data } });
    const call = await dial();
    await call.press(PASSWORD, "6");
    assert.match(call.reply, /לשינוי סיסמה 4/, call.reply);
    return call;
  }

  test("שלוחה 6: שינוי סיסמה, השיחה נשארת מחוברת, התחברויות אחרות מבוטלות ונרשם תיעוד", async () => {
    const call = await inAccount();
    const before = await accountUser();
    await call.press("4");
    assert.match(call.reply, /הקישו את הסיסמה הנוכחית/, call.reply);
    await call.press(PASSWORD, "864209", "864209");
    assert.match(call.reply, /הסיסמה הוחלפה, היא משמשת גם באתר.*לשינוי סיסמה 4/, call.reply);
    assert.ok(!call.reply.includes("864209") && !call.reply.includes("8 6 4"), "הסיסמה אינה מוקראת");
    const after = await accountUser();
    assert.equal(after.sessionVersion, before.sessionVersion + 1);
    assert.ok(await bcrypt.compare("864209", after.passwordHash!));
    assert.ok(await prisma.auditLog.findFirst({ where: { userId, action: "PASSWORD_CHANGED_BY_PHONE", reason: "current_password" } }));
    await call.press("1");
    assert.match(call.reply, /מצב החשבון מאושר/, call.reply);
  });

  test("שלוחה 6: כוכבית בכל שלב מבטלת בלי שינוי, ואפס חוזר לתפריט הראשי", async () => {
    const call = await inAccount();
    const before = await accountUser();
    for (const keys of [["4", "*"], ["4", PASSWORD, "*"], ["4", PASSWORD, "864209", "*"]]) {
      await call.press(...keys);
      assert.match(call.reply, /הפעולה בוטלה, לא בוצע שינוי.*לשינוי סיסמה 4/, call.reply);
    }
    await call.press("4", "0");
    assert.match(call.reply, /להזמנת קליניקה 1/, call.reply);
    const after = await accountUser();
    assert.equal(after.passwordHash, before.passwordHash);
    assert.equal(after.sessionVersion, before.sessionVersion);
  });

  test("שלוחה 6: סיסמה חדשה חלשה או שאינה זהה בפעם השנייה", async () => {
    const call = await inAccount();
    const before = await accountUser();
    await call.press("4", PASSWORD, "111111");
    assert.match(call.reply, /פשוטה מדי/, call.reply);
    await call.press("864209", "864208");
    assert.match(call.reply, /אינן זהות/, call.reply);
    await call.press("123");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    assert.equal((await accountUser()).passwordHash, before.passwordHash);
  });

  test("שלוחה 6: סיסמה נוכחית שגויה, ומגבלת הניסיונות משותפת עם הכניסה", async () => {
    const call = await inAccount();
    const before = await accountUser();
    await call.press("4", "000001");
    assert.match(call.reply, /הסיסמה שגויה, נסו שוב/, call.reply);
    for (let i = 2; i <= 5; i++) await call.press(`00000${i}`);
    assert.match(call.reply, /הסיסמה שגויה.*לשינוי סיסמה 4/, call.reply);
    await call.press("4", PASSWORD);
    assert.match(call.reply, /יותר מדי ניסיונות/, call.reply);
    assert.equal((await accountUser()).passwordHash, before.passwordHash);
    assert.equal(await prisma.auditLog.count({ where: { userId, action: "PASSWORD_CHANGE_BY_PHONE_DENIED" } }), 6);
    // גם חיוג חדש חסום: אותו מונה
    const again = await dial();
    await again.press(PASSWORD);
    assert.match(again.reply, /יותר מדי ניסיונות/, again.reply);
    await prisma.pinThrottle.deleteMany({});
  });

  test("שלוחה 6: חשבון חסום אינו מחליף סיסמה", async () => {
    const call = await inAccount({ status: "BLOCKED" });
    await call.press("4");
    assert.match(call.reply, /הפעולה אינה זמינה בחשבון שלכם/, call.reply);
    await prisma.user.update({ where: { id: userId }, data: { status: "APPROVED" } });
  });

  test("שלוחה 6: איפוס מהניהול באמצע ההקשה מסיים את ההתחברות בלי לדרוס", async () => {
    const call = await inAccount();
    await call.press("4", PASSWORD, "864209");
    const reset = await prisma.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
    await call.press("864209");
    assert.match(call.reply, /ההתחברות הסתיימה/, call.reply);
    assert.equal((await accountUser()).passwordHash, reset.passwordHash);
  });

  const auditCount = (action: string) => prisma.auditLog.count({ where: { userId, action } });
  async function resetAccountLimits() {
    await prisma.pinThrottle.deleteMany({});
    await prisma.emailVerification.deleteMany({ where: { userId } });
  }

  test("שלוחה 6: שינוי שם פרטי ושם משפחה במקלדת עברית, עם הקראה, תיקון ואישור", async () => {
    await resetAccountLimits();
    const call = await inAccount();
    const before = await accountUser();
    await call.press("5");
    assert.match(call.reply, /הקלידו את השם הפרטי החדש.*HebrewKeyboard/, call.reply);
    await call.press("רבקה");
    assert.match(call.reply, /השם הפרטי שהוקלד.*רבקה.*באיות.*ר, ב, ק, ה.*לאישור ושמירה/, call.reply);
    assert.equal((await accountUser()).firstName, "שרה", "לפני אישור לא נשמר דבר");
    await call.press("4");
    assert.match(call.reply, /ר, ב, ק, ה/, call.reply);
    await call.press("2", "לאה", "1");
    assert.match(call.reply, /השם עודכן, הוא מופיע גם באתר/, call.reply);
    await call.press("6", "לוי", "1");
    const after = await accountUser();
    assert.deepEqual([after.firstName, after.lastName, after.name], ["לאה", "לוי", "לאה לוי"]);
    assert.equal(after.sessionVersion, before.sessionVersion);
    const { checkSession } = await import("@/lib/session-version");
    const check = await checkSession(prisma, userId, after.sessionVersion);
    assert.equal(check.state === "ok" && check.claims.name, "לאה לוי", "האתר מתרענן מהמסד");
    assert.ok(await auditCount("CUSTOMER_DETAILS_CHANGED"));
    await prisma.user.update({ where: { id: userId }, data: { firstName: "שרה", lastName: "כהן", name: "שרה כהן" } });
  });

  test("שלוחה 6: ביטול וקלט שגוי בשם לא משנים דבר, ומגבלת השינויים", async () => {
    await resetAccountLimits();
    const call = await inAccount();
    await call.press("5", "רבקה", "3");
    assert.match(call.reply, /הפעולה בוטלה.*לשינוי שם פרטי 5/, call.reply);
    await call.press("5", "רבקה", "*");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    await call.press("5", "");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    await call.press("5", "א1");
    assert.match(call.reply, /השם אינו תקין/, call.reply);
    await call.press("ב", "@@");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    await call.press("5", "שרה");
    assert.match(call.reply, /זה השם הרשום כבר/, call.reply);
    await prisma.pinThrottle.create({ data: { scope: "PHONE_NAME_CHANGE", subject: userId, failedCount: 5, windowStart: new Date() } });
    await call.press("5", "רבקה", "1");
    assert.match(call.reply, /מגבלת השינויים/, call.reply);
    assert.equal((await accountUser()).name, "שרה כהן");
  });

  /** עד המסך של הקשת הקוד */
  async function requestEmailCode(address: string) {
    const call = await inAccount();
    await call.press("7", PASSWORD, address, "1");
    assert.match(call.reply, /הקישו את שש הספרות שנשלחו לכתובת החדשה/, call.reply);
    return call;
  }
  const otherCode = (code: string) => (code === "000000" ? "000001" : "000000");
  const setEmail = (email: string | null) => prisma.user.update({ where: { id: userId }, data: { email, emailVerifiedAt: email ? new Date() : null } });

  test("שלוחה 6: הוספה ושינוי דואר: סיסמה, הקלדה, הקראה, קוד, ורק אז שמירה", async () => {
    await resetAccountLimits();
    await setEmail("old@example.com");
    await prisma.passwordResetToken.create({ data: { userId, tokenHash: "phone-change-token", expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.oAuthAccount.create({ data: { provider: "google", providerAccountId: "sub-phone", email: "old@example.com", userId } });
    const before = await accountUser();
    const sentBefore = mails.length;
    const call = await inAccount();
    await call.press("7");
    assert.match(call.reply, /הקישו את הסיסמה הנוכחית/, call.reply);
    await call.press(PASSWORD);
    assert.match(call.reply, /EmailKeyboard/, call.reply);
    await call.press("New.Name1@Example.com");
    assert.match(call.reply, /הכתובת שהוקלדה.*n, e, w, נקודה.*כרוכית.*לאישור ושליחת קוד/, call.reply);
    assert.equal(mails.length, sentBefore, "לפני אישור לא נשלח קוד");
    await call.press("1");
    assert.deepEqual(mails.at(-1)!.to, ["new.name1@example.com"]);
    const code = mailedCode();
    assert.equal((await accountUser()).email, "old@example.com");

    // הקוד אינו מתקבל במסך האימות באתר
    const { verifyCode } = await import("@/lib/email-verification");
    assert.equal((await verifyCode(prisma, { email: "new.name1@example.com", code })).ok, false);

    await call.press(otherCode(code));
    assert.match(call.reply, /הקוד שגוי/, call.reply);
    await call.press(code);
    assert.match(call.reply, /כתובת הדואר עודכנה ואומתה.*לשינוי סיסמה 4/, call.reply);
    const after = await accountUser();
    assert.equal(after.email, "new.name1@example.com");
    assert.ok(after.emailVerifiedAt);
    assert.equal(after.passwordHash === null, false);
    assert.equal(after.sessionVersion, before.sessionVersion + 1);
    assert.ok((await prisma.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: "phone-change-token" } })).usedAt);
    assert.ok(await auditCount("CUSTOMER_EMAIL_CHANGED"));
    for (let i = 0; i < 50 && !mails.slice(sentBefore).some((m) => m.to.includes("old@example.com")); i++) await h.sleep(20);
    assert.ok(mails.slice(sentBefore).some((m) => m.to.includes("old@example.com")), "התראה לכתובת הקודמת");
    const { resolveGoogleLogin } = await import("@/lib/google-auth");
    assert.deepEqual(await resolveGoogleLogin({ sub: "sub-phone", email: "old@example.com", emailVerified: true }, null, prisma), { ok: true, userId });
    await prisma.oAuthAccount.deleteMany({ where: { userId } });

    // הוספה לחשבון בלי כתובת
    await resetAccountLimits();
    await setEmail(null);
    const add = await requestEmailCode("first@example.com");
    await add.press(mailedCode());
    assert.match(add.reply, /כתובת הדואר עודכנה/, add.reply);
    assert.equal((await accountUser()).email, "first@example.com");
  });

  test("שלוחה 6: דואר: ביטול, כתובת שגויה, כפולה ואותה כתובת", async () => {
    await resetAccountLimits();
    await setEmail("sara@example.com");
    const other = await prisma.user.create({ data: { name: "אחרת", email: "taken@example.com" } });
    const sentBefore = mails.length;
    const call = await inAccount();
    await call.press("7", "*");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    await call.press("7", PASSWORD, "x@example.com", "3");
    assert.match(call.reply, /הפעולה בוטלה/, call.reply);
    await call.press("7", PASSWORD, "not-an-email");
    assert.match(call.reply, /כתובת הדואר אינה תקינה/, call.reply);
    await call.press("TAKEN@example.com", "1");
    assert.match(call.reply, /לא ניתן להשתמש בכתובת הזו/, call.reply);
    await call.press("sara@example.com");
    assert.match(call.reply, /זו הכתובת הרשומה כבר/, call.reply);
    assert.equal(mails.length, sentBefore);

    // ביטול בזמן הקשת הקוד מבטל גם את הקוד
    const pending = await requestEmailCode("later@example.com");
    const code = mailedCode();
    await pending.press("*");
    assert.match(pending.reply, /הפעולה בוטלה/, pending.reply);
    const { verifyCode } = await import("@/lib/email-verification");
    assert.equal((await verifyCode(prisma, { email: "later@example.com", code, purpose: "CHANGE_EMAIL", userId })).ok, false);
    assert.equal((await accountUser()).email, "sara@example.com");
    await prisma.user.delete({ where: { id: other.id } });
  });

  test("שלוחה 6: דואר: סיסמה שגויה, חמישה קודים שגויים, קוד של חשבון אחר וחשבון חסום", async () => {
    await resetAccountLimits();
    await setEmail("sara@example.com");
    const call = await inAccount();
    await call.press("7", "000001");
    assert.match(call.reply, /הסיסמה שגויה, נסו שוב/, call.reply);
    assert.ok(await auditCount("EMAIL_CHANGE_BY_PHONE_DENIED"));

    const guess = await requestEmailCode("guess@example.com");
    const code = mailedCode();
    for (let i = 0; i < 5; i++) await guess.press(otherCode(code));
    assert.match(guess.reply, /הקוד אינו תקף עוד/, guess.reply);
    assert.equal((await accountUser()).email, "sara@example.com");

    // חשבון אחר ביקש קוד לאותה כתובת אחריי: הקוד שלו לא משנה את החשבון שלי, ושלי עדיין תקף
    await resetAccountLimits();
    const mine = await requestEmailCode("shared@example.com");
    const myCode = mailedCode();
    const other = await prisma.user.create({ data: { name: "אחרת" } });
    const { sendVerificationCode } = await import("@/lib/email-verification-flow");
    await sendVerificationCode(prisma, { userId: other.id, email: "shared@example.com", purpose: "CHANGE_EMAIL" });
    const theirCode = mailedCode();
    if (theirCode !== myCode) {
      await mine.press(theirCode);
      assert.match(mine.reply, /הקוד שגוי/, mine.reply);
    }
    await mine.press(myCode);
    assert.match(mine.reply, /כתובת הדואר עודכנה/, mine.reply);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).email, null);
    await prisma.user.delete({ where: { id: other.id } });

    await resetAccountLimits();
    const blocked = await inAccount({ status: "BLOCKED" });
    for (const key of ["5", "6", "7"]) {
      await blocked.press(key);
      assert.match(blocked.reply, /הפעולה אינה זמינה בחשבון שלכם/, blocked.reply);
    }
    await prisma.user.update({ where: { id: userId }, data: { status: "APPROVED", email: "sara@example.com", emailVerifiedAt: new Date() } });
    await resetAccountLimits();
  });

  test("סיסמה זמנית מהניהול: ספרות בלבד, וחובה להחליף בקו", async () => {
    const { setTemporaryPassword, updateCustomerDetails } = await import("@/lib/admin-customer-tools");
    const temporary = await setTemporaryPassword("admin-test", userId);
    assert.ok(temporary.ok && /^\d{8}$/.test(temporary.temporaryPassword));
    const call = await dial();
    await call.press(temporary.temporaryPassword);
    assert.match(call.reply, /זו סיסמה זמנית/);
    await call.press(PASSWORD, PASSWORD);
    assert.match(call.reply, /להזמנת קליניקה 1/);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mustChangePassword, false);

    const taken = await updateCustomerDetails("admin-test", userId, { phone: NEWCOMER });
    assert.equal(taken.ok, false);

    // שינוי טלפון: רק עם תיעוד אימות; מבטל סשנים וקודי איפוס פתוחים, ונרשם ביומן
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await prisma.passwordResetToken.create({ data: { userId, tokenHash: "admin-phone-change", expiresAt: new Date(Date.now() + 60_000) } });
    assert.equal((await updateCustomerDetails("admin-test", userId, { phone: "0509998877" })).ok, false);
    assert.deepEqual(await updateCustomerDetails("admin-test", userId, { phone: "0509998877", verification: "שיחה חוזרת" }), { ok: true });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(after.sessionVersion, before.sessionVersion + 1);
    assert.ok((await prisma.passwordResetToken.findFirstOrThrow({ where: { tokenHash: "admin-phone-change" } })).usedAt);
    assert.ok((await prisma.auditLog.findMany({ where: { userId, action: "CUSTOMER_DETAILS_CHANGED" } })).some((row) => row.reason === "verified: שיחה חוזרת"));
    assert.equal((await updateCustomerDetails("admin-test", userId, { phone: before.phone!, verification: "שיחה חוזרת" })).ok, true);
  });

  test("שינוי מייל בניהול נשמר רק אחרי אימות הקוד", async () => {
    const { sendEmailCode, confirmEmailCode } = await import("@/lib/admin-customer-tools");
    // קישור איפוס שנשלח לכתובת הקודמת, וקישור Google קיים
    await prisma.passwordResetToken.create({ data: { userId, tokenHash: "old-address-token", expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.oAuthAccount.create({ data: { provider: "google", providerAccountId: "sub-sara", email: "sara@example.com", userId } });
    assert.equal((await sendEmailCode("admin-test", userId, "new@example.com")).ok, true);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email, "sara@example.com");
    assert.equal((await confirmEmailCode("admin-test", userId, "new@example.com", mailedCode())).ok, true);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email, "new@example.com");
    assert.ok((await prisma.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: "old-address-token" } })).usedAt, "הקישור לכתובת הקודמת מבוטל");
    const { resolveGoogleLogin } = await import("@/lib/google-auth");
    assert.deepEqual(await resolveGoogleLogin({ sub: "sub-sara", email: "sara@example.com", emailVerified: true }, null, prisma), { ok: true, userId });
    await prisma.oAuthAccount.deleteMany({ where: { userId } });
  });

  test("הרשמה מהאתר שלא אומתה: משלימים אימות בקו, בלי כניסה לחשבון", async () => {
    const pending = await prisma.user.create({
      data: { name: "רות", phone: UNVERIFIED, email: "ruth@example.com", signupPending: true, passwordHash: "x" },
    });
    const call = await dial(UNVERIFIED);
    assert.match(call.reply, /ההרשמה שלכם לא הושלמה/);
    await call.press("1");
    await call.press(mailedCode());
    assert.match(call.reply, /האימות הושלם/);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    assert.equal(after.signupPending, false);
    assert.ok(after.emailVerifiedAt);
    assert.equal(after.status, "PENDING");
  });

  test("משמרת: ביטול בתשלום משחרר את המפגשים, הצלחה מפעילה, ובקשת ביטול נרשמת", async () => {
    // משמרת שבתוך שעות הפעילות ופנויה ל-12 המפגשים
    const { quoteShiftPurchase } = await import("@/lib/shifts/purchase");
    const { listShiftWindows } = await import("@/lib/shifts/windows-db");
    let free = 0;
    for (const [i, w] of (await listShiftWindows({ activeOnly: true })).entries()) {
      const quote = await quoteShiftPurchase({ userId, roomKey: "ROOM1", windowId: w.id, startDate: bookingDate });
      if (!quote.conflicts.length) {
        free = i + 1;
        break;
      }
    }
    assert.ok(free, "אין משמרת פנויה לבדיקה");
    const toPayment = [PASSWORD, "4", "3", "1", String(free), ddmm(), "1"];
    const cancelled = await dial();
    await cancelled.press(...toPayment);
    assert.match(cancelled.reply, /עסקת בדיקה/);
    await cancelled.press("3");
    assert.equal(await prisma.appointment.count({ where: { userId, source: "SHIFT", status: { not: "CANCELLED" } } }), 0);

    const { setEntryCode } = await import("@/lib/entry-code");
    await setEntryCode(userId, "0aB#");
    const call = await dial();
    await call.press(...toPayment);
    assert.ok(!call.reply.includes("הקוד לכניסה"), "לא לפני אימות התשלום");
    await call.press("1");
    assert.match(call.reply, /המשמרת הופעלה/);
    assert.match(call.reply, /הקוד לכניסה לקפסולה הינו, 0, אות קטנה אֵיי, אות גדולה בִּי, סולמית/, call.reply);
    await setEntryCode(userId, "");
    const [shift] = await prisma.shift.findMany({ where: { userId, status: "ACTIVE" } });
    assert.equal(await prisma.appointment.count({ where: { userId, source: "SHIFT", status: "CONFIRMED" } }), 12);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: shift.purchasePaymentId! } });
    assert.equal(payment.provider, "ivr-sim");
    assert.equal(payment.status, "SUCCEEDED");

    const view = await dial();
    await view.press(PASSWORD, "4", "1");
    assert.match(view.reply, /נותרו 12 מפגשים/);
    await view.press("2");
    assert.match(view.reply, /שולמה בעסקה אחת/);
    await view.press("5", "1");
    assert.match(view.reply, /הבקשה נרשמה/);
    assert.equal(await prisma.shiftChangeRequest.count({ where: { shiftId: shift.id, kind: "CANCEL", status: "PENDING" } }), 1);
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: shift.id } })).status, "ACTIVE");
  });

  test("שלוחה 5: היסטוריית התנועות, ורכישה פתוחה מהאתר אפשר לבטל", async () => {
    const history = await dial();
    await history.press(PASSWORD, "5", "2");
    assert.match(history.reply, /לשמיעה חוזרת 3=/);
    assert.doesNotMatch(history.reply, /לקודמת/);

    const { startPackagePurchase } = await import("@/lib/payments/packages");
    const { SimPaymentProvider } = await import("@/lib/payments/sim-provider");
    const started = await startPackagePurchase({ userId, hours: 5, clientKey: "site-open-0001", provider: new SimPaymentProvider(prisma) });
    const call = await dial();
    await call.press(PASSWORD, "5");
    assert.match(call.reply, /יש רכישה שממתינה לתשלום/);
    await call.press("2");
    assert.match(call.reply, /הרכישה בוטלה/);
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status, "CANCELLED");
  });

  const TAIL = "לחזרה לתפריט הקודם הקישו 0";
  const ALL = (all: string) => `סיימתם לשמוע את ${all} שלכם, להשמעה חוזרת של כל ההזמנות הקישו 1, ${TAIL}=`;
  const SINGLE = `סיימתם לשמוע את ההזמנה שלכם, להשמעה חוזרת הקישו 1, ${TAIL}=`;

  /** מחליף את כל ההזמנות של המשתמשת: future הזמנות עתידיות ו-past שהסתיימו */
  async function setBookings(future: number, past: number) {
    // הזמנות קודמות מועברות למשתמש צדדי (לא נמחקות: תשלומים מצביעים עליהן)
    const aside = await prisma.user.upsert({ where: { phone: "0501110002" }, create: { name: "צד", phone: "0501110002" }, update: {} });
    await prisma.appointment.updateMany({ where: { userId }, data: { userId: aside.id } });
    const [room] = await prisma.room.findMany({ take: 1 });
    const hour = 3_600_000;
    const starts = [
      ...Array.from({ length: future }, (_, i) => Date.now() + (400 + i) * 24 * hour),
      ...Array.from({ length: past }, (_, i) => Date.now() - (400 + i) * 24 * hour),
    ];
    for (const start of starts) {
      await prisma.appointment.create({ data: { userId, roomId: room.id, startTime: new Date(start), endTime: new Date(start + hour), status: "CONFIRMED" } });
    }
  }

  test("ההזמנות שלי: הודעת הסיום נשמעת עם ההזמנה האחרונה, והניווט מוצע רק כשיש לאן", async () => {
    await setBookings(3, 0);
    const call = await dial();
    await call.press(PASSWORD, "2");
    assert.match(call.reply, /^read=t-יש 3 הזמנות קרובות/, call.reply);
    assert.match(call.reply, /, לבאה 1, לביטול 3, לפרטים 4, להיסטוריה 5=/, call.reply);
    assert.doesNotMatch(call.reply, /לקודמת|סיימתם/);
    const first = call.reply.match(/t-([^.=]+), לבאה 1/)?.[1];
    assert.ok(first, call.reply);
    await call.press("2");
    assert.match(call.reply, /ההקשה אינה תקינה/);
    await call.press("1");
    assert.match(call.reply, /, לבאה 1, לקודמת 2, לביטול 3, לפרטים 4, להיסטוריה 5=/, call.reply);
    await call.press("1");
    assert.ok(call.reply.includes(`, לקודמת 2, לביטול 3, לפרטים 4, להיסטוריה 5, ${ALL("כל 3 ההזמנות")}`), call.reply);
    assert.doesNotMatch(call.reply, /לבאה/);
    // פרטים וביטול זמינים גם בהזמנה האחרונה
    await call.press("4");
    assert.match(call.reply, /טרם שולמה/, call.reply);
    assert.ok(call.reply.includes(ALL("כל 3 ההזמנות")), call.reply);
    await call.press("3");
    assert.match(call.reply, /לאישור 1, להשארה 2/, call.reply);
    await call.press("2");
    assert.ok(call.reply.includes(ALL("כל 3 ההזמנות")), call.reply);
    await call.press("1");
    assert.match(call.reply, /^read=t-יש 3 הזמנות קרובות/, call.reply);
    assert.ok(call.reply.includes(first), call.reply);
    await call.press("1", "1", "0");
    assert.match(call.reply, /להזמנת קליניקה 1/, call.reply);
    await call.press("2", "1", "1", "*");
    assert.match(call.reply, /להזמנת קליניקה 1/, call.reply);
    await call.hangup();
  });

  test("ההזמנות שלי: הזמנה אחת, ואין הזמנות", async () => {
    await setBookings(1, 0);
    const one = await dial();
    await one.press(PASSWORD, "2");
    assert.match(one.reply, /^read=t-יש הזמנה קרובה אחת/, one.reply);
    assert.ok(one.reply.includes(`, לביטול 3, לפרטים 4, להיסטוריה 5, ${SINGLE}`), one.reply);
    assert.doesNotMatch(one.reply, /לבאה|לקודמת/);
    await one.press("2");
    assert.match(one.reply, /ההקשה אינה תקינה/);
    await one.press("1");
    assert.match(one.reply, /^read=t-יש הזמנה קרובה אחת/, one.reply);
    await one.hangup();

    await setBookings(0, 0);
    const none = await dial();
    await none.press(PASSWORD, "2");
    assert.match(none.reply, /אין הזמנות עתידיות, להזמנה 1, להיסטוריה 5, לתפריט 0/, none.reply);
    assert.doesNotMatch(none.reply, /סיימתם/);
    await none.press("5");
    assert.match(none.reply, /אין היסטוריה/, none.reply);
    assert.doesNotMatch(none.reply, /סיימתם/);
    await none.hangup();
  });

  test("היסטוריית ההזמנות: הודעת סיום לפי מספר ההזמנות שהושמעו", async () => {
    const cases = [
      { count: 1, end: SINGLE },
      { count: 2, end: ALL("שתי ההזמנות") },
      { count: 3, end: ALL("כל 3 ההזמנות") },
      { count: 30, end: ALL("כל 30 ההזמנות") },
      { count: 31, end: `סיימתם לשמוע את 30 ההזמנות האחרונות שלכם, להשמעה חוזרת הקישו 1, ${TAIL}=` },
    ];
    for (const { count, end } of cases) {
      await setBookings(0, count);
      const call = await dial();
      await call.press(PASSWORD, "2", "5");
      const first = call.reply.match(/t-([^.=]+?), (?:לבאה 1|סיימתם)/)?.[1];
      assert.ok(first, call.reply);
      assert.doesNotMatch(call.reply, /לקודמת/);
      const next = Array<string>(Math.min(count, 30) - 1).fill("1");
      if (next.length) {
        assert.match(call.reply, /, לבאה 1, לחזרה כוכבית=/, call.reply);
        await call.press(...next);
        assert.match(call.reply, /, לקודמת 2, סיימתם/, call.reply);
      }
      assert.ok(call.reply.includes(end), call.reply);
      assert.doesNotMatch(call.reply, /לבאה/);
      await call.press("1");
      assert.ok(call.reply.includes(first), call.reply);
      await call.press(...next, "0");
      assert.match(call.reply, /אין הזמנות עתידיות, להזמנה 1/, call.reply);
      await call.hangup();
    }
  });

  // ───── כל הרשימות: פריט יחיד, ראשון, אמצעי, אחרון ורשימה ריקה ─────

  /** משתמש צדדי שאליו מועברים נתונים קודמים (לא נמחקים: רשומות אחרות מצביעות עליהם) */
  const aside = () => prisma.user.upsert({ where: { phone: "0501110002" }, create: { name: "צד", phone: "0501110002" }, update: {} });

  /** מחליף את כרטיסיות המשתמשת: active כרטיסיות פעילות ו-expired שפגו */
  async function setCards(active: number, expired: number) {
    const other = await aside();
    await prisma.hoursPackage.updateMany({ where: { userId }, data: { userId: other.id } });
    await prisma.credit.updateMany({ where: { userId }, data: { userId: other.id } });
    const day = 86_400_000;
    for (let i = 0; i < active + expired; i++) {
      const expiresAt = new Date(Date.now() + (i < active ? 100 + i : -10 - i) * day);
      await prisma.hoursPackage.create({ data: { userId, hours: 5, pricePaidAgorot: 13000, minutesTotal: 300, minutesRemaining: 300, expiresAt } });
    }
  }

  /** ההנחיה האחרונה מסתיימת בדיוק בנוסח הזה */
  const ends = (reply: string, tail: string) => assert.ok(reply.replace(/\.t-/g, " ").includes(`${tail}=`), `ציפינו לסיום "${tail}": ${reply}`); // הקראה ארוכה מפוצלת לקטעים
  /** מקש שאינו מוצע נדחה */
  async function rejects(call: Awaited<ReturnType<typeof dial>>, ...keys: string[]) {
    for (const key of keys) {
      await call.press(key);
      assert.match(call.reply, /ההקשה אינה תקינה/, `המקש ${key} היה אמור להידחות: ${call.reply}`);
    }
  }

  test("כרטיסיות: הניווט והביטול לפי מצב הפריט, בפעילות ובישנות", async () => {
    await setCards(3, 3);
    const call = await dial();
    await call.press(PASSWORD, "3", "1");
    ends(call.reply, ", לבאה 1, לבקשת ביטול 3, לשנוצלו או פגו 4");
    await rejects(call, "2");
    await call.press("1");
    ends(call.reply, ", לבאה 1, לקודמת 2, לבקשת ביטול 3, לשנוצלו או פגו 4");
    await call.press("1");
    ends(call.reply, ", לקודמת 2, לבקשת ביטול 3, לשנוצלו או פגו 4");
    assert.doesNotMatch(call.reply, /לבאה/);
    await rejects(call, "1");
    await call.press("4");
    ends(call.reply, "לא נוצלו, לבאה 1, לחזרה כוכבית");
    await rejects(call, "2");
    await call.press("1");
    ends(call.reply, ", לבאה 1, לקודמת 2, לחזרה כוכבית");
    await call.press("1");
    ends(call.reply, "לא נוצלו, לקודמת 2, לחזרה כוכבית");
    await rejects(call, "1");
    await call.hangup();
  });

  test("כרטיסיות: כרטיסייה יחידה, זיכוי, בקשה ממתינה, ורשימה ריקה", async () => {
    await setCards(1, 0);
    const single = await dial();
    await single.press(PASSWORD, "3", "1");
    ends(single.reply, "נרכשה ב" + single.reply.split("נרכשה ב")[1]?.split("=")[0]);
    assert.doesNotMatch(single.reply, /לבאה|לקודמת|לשנוצלו/);
    assert.match(single.reply, /לבקשת ביטול 3=/, single.reply);
    await rejects(single, "1", "2");
    await single.hangup();

    // אחרי בקשה ממתינה הביטול לא מוצע שוב, גם לא בתפריט הביטול
    const request = await dial();
    await request.press(PASSWORD, "3", "1", "3", "1");
    assert.match(request.reply, /הבקשה נרשמה/, request.reply);
    assert.doesNotMatch(request.reply, /לבקשת ביטול 3/, request.reply);
    assert.match(request.reply, /לחזרה כוכבית=/, request.reply);
    await rejects(request, "3");
    await request.press("*");
    ends(request.reply, "לפרטים 1, לרכישה 2");
    await rejects(request, "3");
    await request.hangup();

    await setCards(0, 0);
    await prisma.credit.create({ data: { userId, minutesTotal: 60, minutesRemaining: 60, expiresAt: new Date(Date.now() + 20 * 86_400_000) } });
    const credit = await dial();
    await credit.press(PASSWORD, "3", "1");
    assert.match(credit.reply, /זיכוי של שעה/, credit.reply);
    assert.doesNotMatch(credit.reply, /לבאה|לקודמת|לבקשת ביטול|לשנוצלו/);
    // שלוש הקשות שגויות מחזירות אחורה, ולכן שתיים בכל כניסה
    await rejects(credit, "1", "2");
    const creditAgain = await dial();
    await creditAgain.press(PASSWORD, "3", "1");
    await rejects(creditAgain, "3", "4");
    await creditAgain.hangup();
    await credit.hangup();

    await setCards(0, 0);
    const none = await dial();
    await none.press(PASSWORD, "3", "1");
    assert.match(none.reply, /אין כרטיסייה פעילה/, none.reply);
    ends(none.reply, "לפרטים 1, לרכישה 2");
    assert.doesNotMatch(none.reply, /לביטול כרטיסייה|לבאה|לקודמת|לשנוצלו/);
    await rejects(none, "3");
    await none.hangup();

    await setCards(0, 1);
    const onlyPast = await dial();
    await onlyPast.press(PASSWORD, "3", "1");
    assert.match(onlyPast.reply, /^read=t-אין כרטיסייה פעילה, לשנוצלו או פגו 4=/, onlyPast.reply);
    await rejects(onlyPast, "1", "3");
    await onlyPast.press("4");
    ends(onlyPast.reply, "לא נוצלו, לחזרה כוכבית");
    await rejects(onlyPast, "1", "2");
    await onlyPast.hangup();
  });

  test("תפריט הכרטיסיות: ביטול רק כשיש כרטיסייה שאפשר לבקש את ביטולה", async () => {
    const menu = async () => {
      const call = await dial();
      await call.press(PASSWORD, "3");
      return call;
    };
    const request = async (status: "PENDING" | "APPROVED" | "REJECTED") => {
      const pack = await prisma.hoursPackage.findFirstOrThrow({ where: { userId, cancellationRequests: { none: {} } } });
      await prisma.packageCancellationRequest.create({ data: { packageId: pack.id, userId, status } });
    };
    const offered = async () => {
      const call = await menu();
      ends(call.reply, "לפרטים 1, לרכישה 2, לביטול כרטיסייה 3");
      await call.hangup();
    };
    const withheld = async () => {
      const call = await menu();
      ends(call.reply, "לפרטים 1, לרכישה 2");
      await rejects(call, "3");
      await call.hangup();
    };

    await setCards(1, 0);
    await offered();
    await request("REJECTED");
    await offered();
    for (const status of ["PENDING", "APPROVED"] as const) {
      await setCards(1, 0);
      await request(status);
      await withheld();
    }
    // כרטיסייה שפגה אינה זכאית
    await setCards(0, 1);
    await withheld();
    // אחת עם בקשה ואחת בלי: הביטול מוצע, ורק לזו שבלי
    await setCards(2, 0);
    await request("PENDING");
    const mixed = await menu();
    await mixed.press("3");
    assert.match(mixed.reply, /הקישו 1=/, mixed.reply);
    assert.doesNotMatch(mixed.reply, /הקישו 2/);
    await mixed.hangup();
  });

  async function setPayments(count: number) {
    const other = await aside();
    await prisma.payment.updateMany({ where: { userId }, data: { userId: other.id } });
    await prisma.hoursPackage.updateMany({ where: { userId }, data: { userId: other.id } });
    await prisma.credit.updateMany({ where: { userId }, data: { userId: other.id } });
    for (let i = 0; i < count; i++) {
      await prisma.payment.create({
        data: { userId, purpose: "PACKAGE", packageHours: 5, amountAgorot: 13000, status: "SUCCEEDED", environment: "SANDBOX", provider: "ivr-sim", idempotencyKey: `list-${Date.now()}-${i}` },
      });
    }
  }

  test("היסטוריית התנועות: ניווט לפי מקום ברשימה, ורשימה ריקה", async () => {
    await setPayments(3);
    const call = await dial();
    await call.press(PASSWORD, "5", "2");
    ends(call.reply, ", לבאה 1, לשמיעה חוזרת 3");
    await rejects(call, "2");
    await call.press("1");
    ends(call.reply, ", לבאה 1, לקודמת 2, לשמיעה חוזרת 3");
    await call.press("1");
    ends(call.reply, ", לקודמת 2, לשמיעה חוזרת 3");
    assert.doesNotMatch(call.reply, /לבאה/);
    await rejects(call, "1");
    await call.hangup();

    await setPayments(1);
    const single = await dial();
    await single.press(PASSWORD, "5", "2");
    ends(single.reply, ", לשמיעה חוזרת 3");
    assert.doesNotMatch(single.reply, /לבאה|לקודמת/);
    await rejects(single, "1", "2");
    await single.hangup();

    await setPayments(0);
    const none = await dial();
    await none.press(PASSWORD, "5", "2");
    assert.match(none.reply, /אין עדיין תנועות/, none.reply);
    assert.doesNotMatch(none.reply, /לבאה|לקודמת|לשמיעה חוזרת/);
    await none.hangup();
  });

  async function setShifts(count: number) {
    const other = await aside();
    await prisma.shift.updateMany({ where: { userId }, data: { userId: other.id } });
    const [room] = await prisma.room.findMany({ take: 1 });
    const { listShiftWindows } = await import("@/lib/shifts/windows-db");
    const [window] = await listShiftWindows({ activeOnly: true });
    for (let i = 0; i < count; i++) {
      await prisma.shift.create({
        data: { userId, roomId: room.id, weekday: i, windowId: window.id, startDate: "2027-01-03", endDate: "2027-03-31", status: "ACTIVE", occurrencePriceAgorot: 1000, createdById: userId },
      });
    }
  }

  test("המשמרות שלכם: הבאה 1 וקודמת 6 רק כשיש לאן, ורשימה ריקה", async () => {
    await setShifts(3);
    const call = await dial();
    await call.press(PASSWORD, "4", "1");
    assert.match(call.reply, /לבאה 1, לתשלומים 2/, call.reply);
    assert.doesNotMatch(call.reply, /לקודמת/);
    await rejects(call, "6");
    await call.press("1");
    assert.match(call.reply, /לבאה 1, לקודמת 6, לתשלומים 2/, call.reply);
    await call.press("1");
    assert.match(call.reply, /לקודמת 6, לתשלומים 2/, call.reply);
    assert.doesNotMatch(call.reply, /לבאה/);
    await rejects(call, "1");
    await call.press("6", "6");
    assert.doesNotMatch(call.reply, /לקודמת/);
    await call.hangup();

    await setShifts(1);
    const single = await dial();
    await single.press(PASSWORD, "4", "1");
    assert.match(single.reply, /לתשלומים 2/, single.reply);
    assert.doesNotMatch(single.reply, /לבאה|לקודמת/);
    await rejects(single, "1", "6");
    await single.hangup();

    await setShifts(0);
    const none = await dial();
    await none.press(PASSWORD, "4", "1");
    assert.match(none.reply, /אין לכם משמרות/, none.reply);
    assert.doesNotMatch(none.reply, /לבאה|לקודמת|לתשלומים/);
    await none.hangup();
  });

  test("סעיפי מסמך: בסעיף הראשון רק הבא, באמצעי שניהם, באחרון רק הקודם", async () => {
    const { documentOf } = await import("@/ivr/flows/legal");
    const count = documentOf("terms").sections.length;
    const call = await dial(STRANGER);
    await call.press("7", "5", "1");
    ends(call.reply, ", לסעיף הבא 1, לשמיעה חוזרת 3, לסעיף לפי מספר 4");
    await rejects(call, "2");
    await call.press("1");
    ends(call.reply, ", לסעיף הבא 1, לקודם 2, לשמיעה חוזרת 3, לסעיף לפי מספר 4");
    await call.press(...Array<string>(count - 2).fill("1"));
    ends(call.reply, ", סוף המסמך, לקודם 2, לשמיעה חוזרת 3, לסעיף לפי מספר 4");
    assert.doesNotMatch(call.reply, /לסעיף הבא/);
    await rejects(call, "1");
    await call.hangup();
  });
});
