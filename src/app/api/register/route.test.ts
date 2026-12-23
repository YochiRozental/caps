import { mock, test } from "node:test";
import assert from "node:assert/strict";

/** מכסות וקוד אימות מדומים כאן (נבדקים בנפרד מול מסד אמיתי ב-auth-security); כאן נבדקים רק תוכן ההרשמה והולידציות */
process.env.EMAIL_PROVIDER = "resend";
process.env.RESEND_API_KEY = "re_test_key";
mock.module("@/lib/db-rate-limit", { namedExports: { consumeWindowedQuota: async () => true } });
mock.module("@/lib/email-verification-flow", { namedExports: { sendVerificationCode: async () => ({ outcome: "sent" }) } });
mock.module("@/lib/notifications", { namedExports: { sendRegistrationAttemptNotice: async () => {} } });
import { prisma } from "@/lib/prisma";
const POST = async (request: Request) => (await import("@/app/api/register/route")).POST(request);

/** מחליף את הגישה למסד בכפילים בזיכרון, כמו ב-booking.test.ts — אין צורך במסד אמיתי. כולל גרסאות ואישורי מסמכים משפטיים */
function stubPrisma() {
  const db = prisma as unknown as Record<string, Record<string, unknown>>;
  const tx = prisma as unknown as { $transaction: unknown };
  const original = {
    findUnique: db.user.findUnique,
    findFirst: db.user.findFirst,
    create: db.user.create,
    deleteMany: db.user.deleteMany,
    transaction: tx.$transaction,
    versionFindUnique: db.legalDocumentVersion.findUnique,
    versionCreate: db.legalDocumentVersion.create,
    acceptanceFindFirst: db.legalAcceptance.findFirst,
    acceptanceCreate: db.legalAcceptance.create,
  };
  const created: Record<string, unknown>[] = [];
  const versions: Record<string, unknown>[] = [];
  const acceptances: Record<string, unknown>[] = [];
  db.user.findUnique = async () => null; // האימייל עדיין לא רשום
  db.user.findFirst = async () => null; // אין התנגשות טלפון/ת"ז
  db.user.deleteMany = async () => ({ count: 0 });
  db.user.create = async ({ data }: { data: Record<string, unknown> }) => {
    created.push(data);
    return { id: "u1", email: data.email as string };
  };
  tx.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  db.legalDocumentVersion.findUnique = async ({ where }: { where: { id?: string; kind_version?: { kind: string; version: string } } }) =>
    versions.find((v) => (where.id ? v.id === where.id : v.kind === where.kind_version?.kind && v.version === where.kind_version?.version)) ?? null;
  db.legalDocumentVersion.create = async ({ data }: { data: Record<string, unknown> }) => {
    const row = { id: `v${versions.length + 1}`, ...data };
    versions.push(row);
    return row;
  };
  db.legalAcceptance.findFirst = async () => null;
  db.legalAcceptance.create = async ({ data }: { data: Record<string, unknown> }) => {
    acceptances.push(data);
    return { id: `a${acceptances.length}`, ...data };
  };
  return {
    created,
    versions,
    acceptances,
    restore() {
      db.user.findUnique = original.findUnique;
      db.user.findFirst = original.findFirst;
      db.user.create = original.create;
      db.user.deleteMany = original.deleteMany;
      tx.$transaction = original.transaction;
      db.legalDocumentVersion.findUnique = original.versionFindUnique;
      db.legalDocumentVersion.create = original.versionCreate;
      db.legalAcceptance.findFirst = original.acceptanceFindFirst;
      db.legalAcceptance.create = original.acceptanceCreate;
    },
  };
}

function registerRequest(body: Record<string, unknown>) {
  return new Request("http://local.test/api/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
}

/** פרטי הרשמה תקינים לכל השדות (כולם חובה) — נקודת מוצא לבדיקות, ניתן לדרוס שדות בודדים */
const VALID_REGISTRATION = {
  firstName: "דני",
  lastName: "לוי",
  email: "valid@test.local",
  password: "Capsula-Test9",
  adultDeclaration: true,
  termsAccepted: true,
  phone: "0501110001",
  idNumber: "123456782", // ת"ז תקינה (ספרת ביקורת תואמת)
};

test("הרשמה מצליחה בלי פרטי אשראי, ואינה שומרת ערך עבורם", async () => {
  const stub = stubPrisma();
  try {
    const res = await POST(registerRequest({ ...VALID_REGISTRATION, email: "no-card@test.local" }));
    assert.equal(res.status, 201);
    assert.equal(stub.created.length, 1);
    assert.equal("cardLast4" in stub.created[0], false);
    assert.equal("cardExpiry" in stub.created[0], false);
  } finally {
    stub.restore();
  }
});

test("פרטי אשראי שנשלחו בידי לקוח ישן מתעלמים ולא נשמרים", async () => {
  const stub = stubPrisma();
  try {
    const res = await POST(
      registerRequest({
        ...VALID_REGISTRATION,
        email: "legacy-card@test.local",
        cardNumber: "4580458045804580",
        cardExpiry: "12/99",
        cardCvv: "123",
      })
    );
    assert.equal(res.status, 201);
    assert.equal("cardLast4" in stub.created[0], false);
    assert.equal("cardExpiry" in stub.created[0], false);
  } finally {
    stub.restore();
  }
});

test("הרשמה מצליחה בלי מגדר, ואינה שומרת ערך עבורו", async () => {
  const stub = stubPrisma();
  try {
    const res = await POST(registerRequest({ ...VALID_REGISTRATION, email: "no-gender@test.local" }));
    assert.equal(res.status, 201);
    assert.equal(stub.created.length, 1);
    assert.equal("gender" in stub.created[0], false);
  } finally {
    stub.restore();
  }
});

test("מגדר שנשלח בטעות (לקוח ישן) מתעלם ולא נשמר — השדה הוסר לגמרי מההרשמה", async () => {
  const stub = stubPrisma();
  try {
    const res = await POST(
      registerRequest({ ...VALID_REGISTRATION, email: "legacy-client@test.local", gender: "MALE" })
    );
    assert.equal(res.status, 201);
    assert.equal(stub.created.length, 1);
    assert.equal("gender" in stub.created[0], false);
  } finally {
    stub.restore();
  }
});

test("הרשמה נדחית בשרת כשחסר שדה חובה (למשל מספר זהות)", async () => {
  const stub = stubPrisma();
  try {
    const withoutIdNumber: Record<string, unknown> = { ...VALID_REGISTRATION, email: "missing-id@test.local" };
    delete withoutIdNumber.idNumber;
    const res = await POST(registerRequest(withoutIdNumber));
    assert.equal(res.status, 400);
    assert.equal(stub.created.length, 0);
  } finally {
    stub.restore();
  }
});

test("הרשמה נדחית בשרת כששדה חובה נשלח ריק (למשל טלפון)", async () => {
  const stub = stubPrisma();
  try {
    const res = await POST(
      registerRequest({ ...VALID_REGISTRATION, email: "empty-phone@test.local", phone: "" })
    );
    assert.equal(res.status, 400);
    assert.equal(stub.created.length, 0);
  } finally {
    stub.restore();
  }
});

test("הרשמה נדחית בשרת בלי הצהרת 18+ (גם אם נשלח false), ומתעדת את ההצהרה כשניתנה", async () => {
  const stub = stubPrisma();
  try {
    const { adultDeclaration: _omit, ...withoutDeclaration } = VALID_REGISTRATION;
    void _omit;
    assert.equal((await POST(registerRequest(withoutDeclaration))).status, 400);
    assert.equal((await POST(registerRequest({ ...VALID_REGISTRATION, adultDeclaration: false }))).status, 400);
    assert.equal(stub.created.length, 0);

    assert.equal((await POST(registerRequest(VALID_REGISTRATION))).status, 201);
    assert.ok(stub.created[0].adultDeclaredAt instanceof Date);
    assert.equal(stub.created[0].adultDeclarationSource, "REGISTER");
  } finally {
    stub.restore();
  }
});

test("הרשמה נדחית בשרת עם סיסמה חלשה (קצרה, נפוצה או זהה לאימייל)", async () => {
  const stub = stubPrisma();
  try {
    for (const password of ["1234", "12345678", "aaaaaaaa", "valid@test.local"]) {
      const res = await POST(registerRequest({ ...VALID_REGISTRATION, password }));
      assert.equal(res.status, 400, password);
    }
    assert.equal(stub.created.length, 0);
  } finally {
    stub.restore();
  }
});

test("הרשמה נדחית בשרת בלי אישור התקנון ומדיניות הפרטיות, ושומרת את האישור (משתמש, גרסה, מועד) כשניתן", async () => {
  const stub = stubPrisma();
  try {
    const { termsAccepted: _omit, ...withoutTerms } = VALID_REGISTRATION;
    void _omit;
    assert.equal((await POST(registerRequest(withoutTerms))).status, 400);
    assert.equal((await POST(registerRequest({ ...VALID_REGISTRATION, termsAccepted: false }))).status, 400);
    assert.equal(stub.created.length, 0);
    assert.equal(stub.acceptances.length, 0);

    assert.equal((await POST(registerRequest(VALID_REGISTRATION))).status, 201);
    assert.deepEqual(stub.versions.map((v) => v.kind).sort(), ["PRIVACY", "TERMS"]);
    assert.ok(stub.versions.every((v) => v.publishedAt instanceof Date && /^(29\.11|23\.12)\.2026-[0-9a-f]{12}$/.test(String(v.version))));
    assert.equal(stub.acceptances.length, 2);
    for (const a of stub.acceptances) {
      assert.equal(a.userId, "u1");
      assert.equal(a.context, "REGISTRATION");
      assert.equal(a.method, "CREDENTIALS");
      assert.ok(a.acceptedAt instanceof Date);
    }
    assert.deepEqual(stub.acceptances.map((a) => a.documentVersionId).sort(), stub.versions.map((v) => v.id).sort());
  } finally {
    stub.restore();
  }
});
