import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createIvrApp } from "@/ivr/app";
import { closureSpeech } from "@/ivr/closure";
import { lineHandler } from "@/ivr/flows/entry";
import { send, startApp, type RunningApp } from "@/ivr/test-harness";
import { nextClosure } from "@/lib/shabbat/times";

// סגירת הקו בשבת וביום טוב. בלי מסד נתונים: בזמן סגירה הקו אינו ניגש אליו כלל

const SECRET = "closure-test-secret";
const UNLISTED = "0501110077";
const config = { testers: new Set(["0501110011"]) } as unknown as Parameters<typeof lineHandler>[0];

const shabbat = nextClosure(new Date("2026-12-28T10:00:00Z"));
let now = shabbat.start;
let app: RunningApp;
let counter = 0;

before(async () => {
  app = await startApp(createIvrApp({ secret: SECRET, line: lineHandler(config, undefined, () => now) }));
});
after(() => app.close());

const call = async (phone: string) =>
  (await send(app.base, `/line-${SECRET}`, "POST", [["ApiPhone", phone], ["ApiDID", "1"], ["ApiExtension", ""], ["ApiCallId", `closed-${counter++}`]])).text;

function assertClosed(reply: string) {
  assert.match(reply, /הקו סגור/, reply);
  assert.ok(reply.endsWith("&go_to_folder=hangup"), reply);
  assert.ok(!reply.includes("read="), reply);
}

describe("סגירת הקו", () => {
  test("מרגע הכניסה ועד היציאה: הודעה וניתוק לכל מתקשר, בלי תפריט ובלי העברה", async () => {
    for (const at of [shabbat.start, new Date(shabbat.end.getTime() - 1000)]) {
      now = at;
      for (const phone of ["0501110011", UNLISTED, ""]) assertClosed(await call(phone));
    }
  });

  test("שנייה לפני הכניסה וברגע היציאה הקו פתוח, בלי הפעלה מחדש", async () => {
    for (const at of [new Date(shabbat.start.getTime() - 1000), shabbat.end]) {
      now = at;
      assert.equal(await call(UNLISTED), "go_to_folder=/1");
    }
  });

  test("כשל בחישוב הזמנים: הקו נשאר סגור", async (t) => {
    t.mock.method(console, "error", () => {});
    now = new Date(Number.NaN);
    assertClosed(await call(UNLISTED));
  });

  test("הנוסח בלי תווים שימות אינה מקריאה", () => {
    for (const closure of [shabbat, null]) assert.doesNotMatch(closureSpeech(closure), /[.\-"=&|]/);
  });
});
