import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { isKnownNonProductionHost } from "@/lib/staging-gate/config";
import { PrismaMockStore } from "@/lib/payments/mock-store";
import {
  PaymentStateError,
  type CreatePaymentRequestInput,
  type PaymentProvider,
  type PaymentRequestResult,
  type ProviderPaymentStatus,
  type RefundInput,
  type RefundResult,
  type VerifiedPaymentStatus,
} from "@/lib/payments/provider";

/**
 * תשלום מדומה של הקו הטלפוני (בדיקות בלבד, אפיון §3.4). אין כאן כסף: התוצאה נבחרת בהקשה, והמצב נשמר במסד
 * (MockProviderRecord) כדי שגם האתר יוכל להחזיר עסקה שנוצרה בקו. ה"ספק" אינו נטען אלא כשכל תנאי החסימה מתקיימים.
 */
export const SIM_PROVIDER_NAME = "ivr-sim";
/** שורת סימון שקיימת רק במסד בדיקות (נוצרת ידנית, לעולם לא במיגרציה): בלעדיה אין תשלום מדומה */
export const TEST_DATABASE_MARKER = "environment:test-database";

type Env = Record<string, string | undefined>;

/** הבעיות שמונעות הפעלת תשלום מדומה. רשימה ריקה = מותר (ועדיין נדרשת שורת הסימון במסד) */
export function simulationProblems(env: Env = process.env): string[] {
  const problems: string[] = [];
  if (env.IVR_SIMULATED_PAYMENTS !== "true") problems.push("IVR_SIMULATED_PAYMENTS אינו true");
  if (env.PAYMENT_ENVIRONMENT === "live") problems.push("PAYMENT_ENVIRONMENT=live");
  if (env.MAKE_LIVE_ENABLED === "true") problems.push("MAKE_LIVE_ENABLED=true");
  if (env.GROW_ALLOW_LIVE === "true") problems.push("GROW_ALLOW_LIVE=true");
  if (!isKnownNonProductionHost("localhost", env)) problems.push("המארח אינו מוכר כסביבת בדיקות");
  return problems;
}

/** המסד שאליו מחוברים, מתוך DATABASE_URL: מזהה השרת (בנאון: ה-endpoint, בלי -pooler) ושם המסד. בלי משתמש וסיסמה */
export function databaseTarget(env: Env = process.env): { host: string; database: string } | null {
  try {
    const url = new URL(env.DATABASE_URL ?? "");
    const host = url.hostname.split(".")[0].replace(/-pooler$/, "");
    const database = decodeURIComponent(url.pathname.slice(1));
    return host && database ? { host, database } : null;
  } catch {
    return null;
  }
}

/**
 * מסד בדיקות = שורת הסימון קיימת וגם קשורה לשרת ולמסד שאליהם מחוברים בפועל. כך שורה שהועתקה למסד אחר
 * (ענף Neon חדש, שחזור, העתקה ל-Production) אינה מפעילה שם תשלומי דמה.
 */
export async function isTestDatabase(db: PrismaClient, env: Env = process.env): Promise<boolean> {
  const target = databaseTarget(env);
  if (!target) return false;
  const row = await db.mockProviderRecord.findUnique({ where: { key: TEST_DATABASE_MARKER }, select: { data: true } });
  const marker = row?.data as { host?: unknown; database?: unknown } | null | undefined;
  return marker?.host === target.host && marker?.database === target.database;
}

interface SimRecord {
  amountAgorot: number;
  status: ProviderPaymentStatus;
  refundedAgorot: number;
  refunds: Record<string, number>;
}

export class SimPaymentProvider implements PaymentProvider {
  readonly name = SIM_PROVIDER_NAME;
  readonly environment = "sandbox" as const;
  private readonly store: PrismaMockStore;

  constructor(db: PrismaClient) {
    this.store = new PrismaMockStore(db);
  }

  private async record(id: string) {
    const record = await this.store.get<SimRecord>(`ivr-sim:${id}`);
    if (!record) throw new PaymentStateError("עסקת בדיקה לא נמצאה");
    return record;
  }

  async createPaymentRequest(input: CreatePaymentRequestInput): Promise<PaymentRequestResult> {
    const id = `sim_${createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 24)}`;
    await this.store.putIfAbsent<SimRecord>(`ivr-sim:${id}`, { amountAgorot: input.amountAgorot, status: "PENDING", refundedAgorot: 0, refunds: {} });
    return { providerPaymentId: id, status: (await this.record(id)).status };
  }

  /** בחירת המתקשר ב-T1. רק עסקה ממתינה משתנה: לחיצה כפולה לא הופכת תוצאה */
  async setOutcome(id: string, status: "SUCCEEDED" | "FAILED") {
    const record = await this.record(id);
    if (record.status === "PENDING") await this.store.put(`ivr-sim:${id}`, { ...record, status });
  }

  async getPaymentStatus(id: string): Promise<VerifiedPaymentStatus> {
    const { amountAgorot, status, refundedAgorot } = await this.record(id);
    return { providerPaymentId: id, status, amountAgorot, refundedAgorot };
  }

  async cancelPayment(id: string): Promise<void> {
    const record = await this.record(id);
    if (record.status === "SUCCEEDED") throw new PaymentStateError("אי אפשר לבטל עסקה ששולמה");
    await this.store.put(`ivr-sim:${id}`, { ...record, status: "CANCELLED" });
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const record = await this.record(input.providerPaymentId);
    if (record.status !== "SUCCEEDED") throw new PaymentStateError("החזר רק לעסקה ששולמה");
    const amount = record.refunds[input.idempotencyKey] ?? input.amountAgorot ?? record.amountAgorot - record.refundedAgorot;
    if (!(input.idempotencyKey in record.refunds)) {
      if (amount <= 0 || record.refundedAgorot + amount > record.amountAgorot) throw new PaymentStateError("סכום ההחזר חורג");
      await this.store.put(`ivr-sim:${input.providerPaymentId}`, {
        ...record,
        refundedAgorot: record.refundedAgorot + amount,
        refunds: { ...record.refunds, [input.idempotencyKey]: amount },
      });
    }
    return { providerRefundId: `simr_${input.idempotencyKey}`, status: "SUCCEEDED", amountAgorot: amount };
  }

  async parseWebhook(): Promise<never> {
    throw new PaymentStateError("לתשלום מדומה אין התראות שרת");
  }
}
