import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** כרטיס המשתמש בניהול: פרטים באזור אחד, נגני ההקלטות ליד שדות השם, ושינוי מגדר שנרשם ביומן. בלי מסד ובלי דפדפן */

mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh() {}, push() {} }) } });

const audits: { action: string; after?: unknown }[] = [];
const updates: Record<string, unknown>[] = [];
let stored = { id: "u1", firstName: "שרה", lastName: "כהן", phone: "0501110066", idNumber: "123456782", email: null, gender: null as string | null, signupPending: false };
const prismaStub = {
  user: {
    findFirst: async ({ where }: { where: { id?: unknown } }) => (where.id === "u1" ? stored : null),
    update: async ({ data }: { data: Record<string, unknown> }) => {
      updates.push(data);
      return {};
    },
  },
  $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaStub),
};
mock.module("@/lib/prisma", { namedExports: { prisma: prismaStub } });
mock.module("@/lib/finance/audit", { namedExports: { writeAudit: async (_tx: unknown, entry: { action: string; after?: unknown }) => void audits.push(entry) } });

const base = {
  id: "u1", signupPending: true, firstName: null, lastName: null, phone: "0501110066", idNumber: "123456782", email: null, gender: null, joined: "15 בדצמ׳ 2026",
  recordingsAvailable: true,
} as const;

async function render(props: Record<string, unknown>) {
  const { UserDetails } = await import("@/app/admin/users/[id]/user-details");
  return renderToStaticMarkup(createElement(UserDetails, { ...base, ...props } as never));
}

test("לקוח שנרשם בטלפון: כל שדה שם מופיע פעם אחת, ונגן ההקלטה סמוך לו", async () => {
  const html = await render({ firstNameRecording: { id: "r1", path: "/99/inquiries/nameLA.wav" }, lastNameRecording: { id: "r2", path: "/99/inquiries/nameLB.wav" } });
  assert.equal(html.split("שם פרטי").length - 1, 2, "תווית אחת ו-aria-label אחד של הנגן, לא שני שדות");
  assert.equal(html.split("שם משפחה").length - 1, 2);
  assert.equal(html.split("<audio").length - 1, 2);
  assert.ok(html.indexOf("הקלטת שם פרטי") < html.indexOf("שם משפחה"), "נגן השם הפרטי לפני השדה של שם המשפחה");
  assert.ok(html.indexOf("/api/admin/inquiries/r1/recording") < html.indexOf("/api/admin/inquiries/r2/recording"));
  assert.ok(!html.includes("כלי ניהול ללקוח"));
});

test("בלי הקלטות אין נגן ואין אזור הקלטות", async () => {
  const html = await render({ signupPending: false, firstName: "שרה", lastName: "כהן" });
  assert.ok(!html.includes("<audio"));
  assert.ok(!html.includes("הקלטות"));
  assert.ok(!html.includes("הקלטת שם"));
});

test("בלי חיבור לימות מוצג נתיב הקובץ במקום נגן", async () => {
  const html = await render({ recordingsAvailable: false, firstNameRecording: { id: "r1", path: "/99/inquiries/nameLA.wav" } });
  assert.ok(!html.includes("<audio"));
  assert.ok(html.includes("/99/inquiries/nameLA.wav"));
});

test("עדכון מגדר נרשם ביומן ולא מנתק את הלקוח; שינוי שם מנתק", async () => {
  const { updateCustomerDetails } = await import("@/lib/admin-customer-tools");
  assert.deepEqual(await updateCustomerDetails("a1", "u1", { gender: "FEMALE" }), { ok: true });
  assert.equal(updates[0]?.gender, "FEMALE");
  assert.ok(!("sessionVersion" in (updates[0] ?? {})));
  assert.deepEqual(audits[0]?.after, { fields: ["gender"] });
  assert.deepEqual(await updateCustomerDetails("a1", "u1", { firstName: "רות", lastName: "לוי" }), { ok: true });
  assert.equal(updates[1]?.name, "רות לוי");
  assert.deepEqual(updates[1]?.sessionVersion, { increment: 1 });
  stored = { ...stored, gender: "FEMALE" };
  assert.equal((await updateCustomerDetails("a1", "u1", { gender: "FEMALE" })).ok, false, "אין שינוי לשמור");
});

test("לקוח בלי שם או בלי מגדר שמור אינו ניתן לאישור בממשק, ומוצגת הסיבה", async () => {
  const { UserActions } = await import("@/app/admin/users/[id]/user-actions");
  const view = (props: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(UserActions, { id: "u1", name: "שם להשלמה", status: "PENDING", isSelf: false, gender: "FEMALE", namePending: true, role: "CLIENT", ...props } as never));
  const approve = (html: string) => /<button[^>]*>אישור<\/button>/.exec(html)?.[0] ?? "";
  assert.match(approve(view({})), /disabled/);
  assert.match(view({}), /יש להשלים ולשמור שם פרטי ושם משפחה/);
  assert.match(approve(view({ namePending: false, gender: null })), /disabled/);
  assert.match(view({ namePending: false, gender: null }), /יש לבחור ולשמור מגדר/);
  assert.doesNotMatch(approve(view({ namePending: false })), /disabled/);
  assert.ok(!view({ namePending: false }).includes("יש להשלים"));
});

test("פנייה על הרשמה כפולה: סיבה, קישור לחשבון התואם ושני נגנים; פנייה ישנה בלי פרטים", async () => {
  const { DuplicateDetails } = await import("@/app/admin/inquiries/duplicate-details");
  const view = (row: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(DuplicateDetails, {
        row: { id: "q1", recordingPath: null, secondRecordingPath: null, phoneMatchUserId: null, idMatchUserId: null, ...row },
        matched: [{ id: "u1", name: "שם להשלמה", phone: "0501110066", signupPending: true }],
        recordingsAvailable: true,
      }),
    );
  const byId = view({ idMatchUserId: "u1", recordingPath: "/99/inquiries/nameLA.wav", secondRecordingPath: "/99/inquiries/nameLB.wav" });
  assert.match(byId, /מספר הזהות כבר קיים/);
  assert.match(byId, /href="\/admin\/users\/u1"/);
  assert.match(byId, /הרשמה שלא הושלמה/);
  assert.ok(byId.includes('/api/admin/inquiries/q1/recording"') && byId.includes("/api/admin/inquiries/q1/recording?part=2"));
  assert.match(view({ idMatchUserId: "u1", phoneMatchUserId: "u1" }), /מספר הזהות ומספר הטלפון כבר קיימים/);
  assert.match(view({ phoneMatchUserId: "gone" }), /מספר הטלפון כבר קיים[\s\S]*החשבון כבר לא קיים/);
  const old = view({});
  assert.match(old, /לא נשמרה בפנייה/);
  assert.ok(!old.includes("<audio") && !old.includes("href="));
});
