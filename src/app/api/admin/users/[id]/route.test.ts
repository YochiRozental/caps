import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/** אישור משתמש מחייב מגדר מוגדר בצד השרת (PATCH /api/admin/users/[id]); בלי DB, עם הדמיית התחברות ומסד */

type Row = { status: string; name: string; email: string | null; phone: string | null; role: string; gender: string | null };
let session: { user: { id: string; role: string } } | null;
let row: Row;
let updates: Record<string, unknown>[];

mock.module("@/auth", { namedExports: { auth: async () => session } });
const prismaStub = {
  user: {
    findUnique: async ({ where }: { where: { id: string } }) => (where.id === "admin1" ? { role: "ADMIN", status: "APPROVED" } : row),
    update: async ({ data }: { data: Record<string, unknown> }) => {
      updates.push(data);
      return { id: "t1", name: "x", email: null, phone: null, role: row.role, status: data.status ?? row.status, gender: data.gender ?? row.gender };
    },
  },
  $transaction: async (fn: (tx: unknown) => unknown) => fn({ ...prismaStub, auditLog: { create: async () => ({}) } }),
};
mock.module("@/lib/prisma", { namedExports: { prisma: prismaStub } });
mock.module("@/lib/notifications", { namedExports: { sendApprovalNotification: async () => {} } });
mock.module("@/lib/finance/audit", { namedExports: { writeAudit: async () => {} } });

beforeEach(() => {
  session = { user: { id: "admin1", role: "ADMIN" } };
  row = { status: "PENDING", name: "x", email: "a@b.c", phone: null, role: "CLIENT", gender: null };
  updates = [];
});

async function patch(body: unknown) {
  const { PATCH } = await import("@/app/api/admin/users/[id]/route");
  const res = await PATCH(
    new Request("http://localhost/api/admin/users/t1", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: "t1" }) },
  );
  return { status: res.status, body: (await res.json()) as { error?: string } };
}

test("אישור משתמש ממתין בלי מגדר נדחה בשרת ולא נכתב דבר", async () => {
  const r = await patch({ status: "APPROVED" });
  assert.equal(r.status, 400);
  assert.equal(updates.length, 0);
});

test("ערך מגדר לא תקין נדחה, ואין ברירת מחדל", async () => {
  assert.equal((await patch({ status: "APPROVED", gender: "OTHER" })).status, 400);
  assert.equal((await patch({ status: "APPROVED", gender: "" })).status, 400);
  assert.equal(updates.length, 0);
});

test("אישור עם מגדר בבקשה, או עם מגדר שכבר קיים — מצליח", async () => {
  assert.equal((await patch({ status: "APPROVED", gender: "FEMALE" })).status, 200);
  assert.deepEqual(updates[0], { status: "APPROVED", gender: "FEMALE" });
  row.gender = "MALE";
  assert.equal((await patch({ status: "APPROVED" })).status, 200);
});

test("ביטול חסימה (BLOCKED -> APPROVED) בלי מגדר נחסם", async () => {
  row.status = "BLOCKED";
  assert.equal((await patch({ status: "APPROVED" })).status, 400);
});

test("משתמש שכבר מאושר: שינויי סטטוס/מגדר ממשיכים לעבוד, ומנהל יכול לערוך מגדר גם אחרי האישור", async () => {
  row.status = "APPROVED";
  assert.equal((await patch({ status: "APPROVED" })).status, 200); // לא מעבר, לא נדרש מגדר
  assert.equal((await patch({ gender: "MALE" })).status, 200);
  row.gender = "MALE";
  assert.equal((await patch({ gender: "FEMALE" })).status, 200);
  assert.deepEqual(updates.at(-1), { gender: "FEMALE" });
});

test("חסימה אינה דורשת מגדר", async () => {
  assert.equal((await patch({ status: "BLOCKED" })).status, 200);
});

test("לא מנהל: 403 ואין כתיבה", async () => {
  session = { user: { id: "u9", role: "CLIENT" } };
  assert.equal((await patch({ status: "APPROVED", gender: "MALE" })).status, 403);
  assert.equal(updates.length, 0);
});

test("לקוח שנרשם בטלפון ובלי שם: אין אישור בלי שם פרטי ושם משפחה", async () => {
  row = { ...row, name: "שם להשלמה", gender: "FEMALE" };
  assert.equal((await patch({ status: "APPROVED" })).status, 409);
  assert.equal((await patch({ status: "APPROVED", firstName: "דנה" })).status, 400);
  assert.equal(updates.length, 0);
  assert.equal((await patch({ status: "APPROVED", firstName: "דנה", lastName: "לוי" })).status, 200);
  assert.deepEqual(updates[0], { status: "APPROVED", firstName: "דנה", lastName: "לוי", name: "דנה לוי" });
});

test("שם קיים אינו נדרס דרך מסך האישור", async () => {
  assert.equal((await patch({ firstName: "דנה", lastName: "לוי" })).status, 409);
  assert.equal(updates.length, 0);
});
