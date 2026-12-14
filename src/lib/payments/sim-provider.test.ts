import { test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";
import { databaseTarget, isTestDatabase } from "@/lib/payments/sim-provider";

const env = { DATABASE_URL: "postgresql://u:p@ep-test-one-pooler.c-7.example.neon.tech/caps_staging?sslmode=require" };
const marked = (data: unknown) => ({ mockProviderRecord: { findUnique: async () => (data === null ? null : { data }) } }) as unknown as PrismaClient;

test("databaseTarget: שרת בלי pooler ושם מסד, בלי סיסמה", () => {
  assert.deepEqual(databaseTarget(env), { host: "ep-test-one", database: "caps_staging" });
  assert.equal(databaseTarget({}), null);
});

test("isTestDatabase: רק סימון שתואם את המסד המחובר", async () => {
  assert.equal(await isTestDatabase(marked({ host: "ep-test-one", database: "caps_staging" }), env), true);
  // שורה שהועתקה ממסד אחר, סימון ישן בלי יעד, ומסד בלי סימון
  assert.equal(await isTestDatabase(marked({ host: "ep-other", database: "caps_staging" }), env), false);
  assert.equal(await isTestDatabase(marked({ host: "ep-test-one", database: "other" }), env), false);
  assert.equal(await isTestDatabase(marked({}), env), false);
  assert.equal(await isTestDatabase(marked(null), env), false);
});
