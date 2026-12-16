import { mock, test } from "node:test";
import assert from "node:assert/strict";

/** חיפוש לפי זהות: למנהל בלבד, התאמה מדויקת, כולל הרשמה שלא הושלמה. בלי מסד */

let admin = false;
const queries: unknown[] = [];
let found: object | null = null;
let pending = false;
mock.module("@/lib/require-admin", { namedExports: { requireAdmin: async () => (admin ? { user: { id: "a1" } } : null) } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      user: {
        findFirst: async ({ where }: { where: { AND?: unknown } }) => {
          queries.push(where);
          return where.AND ? (pending ? { id: "u1" } : null) : found;
        },
      },
    },
  },
});

async function search(idNumber: unknown) {
  const { POST } = await import("./route");
  const res = await POST(new Request("http://test/api/admin/users/search-id", { method: "POST", body: JSON.stringify({ idNumber }) }));
  return { status: res.status, body: await res.json() };
}

test("מי שאינו מנהל לא מקבל תשובה ולא מגיע למסד", async () => {
  assert.equal((await search("123456782")).status, 403);
  assert.equal(queries.length, 0);
});

test("קלט שאינו מספר זהות נדחה בלי חיפוש", async () => {
  admin = true;
  for (const bad of ["", "12ab", "1234567890", 123456782]) assert.equal((await search(bad)).status, 400);
  assert.equal(queries.length, 0);
});

test("זהות קצרה מושלמת באפסים, והרשמה שלא הושלמה מסומנת", async () => {
  found = { id: "u1", name: "דנה", phone: "0501110000", status: "PENDING" };
  pending = true;
  const { body } = await search("12345678");
  assert.deepEqual(queries[0], { idNumber: "012345678" });
  assert.equal(body.user.id, "u1");
  assert.equal(body.user.incomplete, true);
  assert.ok(!("idNumber" in body.user));
});

test("אין התאמה", async () => {
  found = null;
  assert.deepEqual((await search("123456782")).body, { user: null });
});
