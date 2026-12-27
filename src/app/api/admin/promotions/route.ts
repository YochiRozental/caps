import { NextResponse } from "next/server";
import { financeErrorResponse, mutationGuard, readJson, requireAdminUser } from "@/lib/finance/http";
import { listCatalog } from "@/lib/payments/catalog-db";
import { USAGE_LIMITS, type PromotionInput, type UsageLimit } from "@/lib/payments/promotions";
import { listPromotions, savePromotion } from "@/lib/payments/promotions-db";

/** ניהול מבצעים, למנהל בלבד: כל המבצעים, והכרטיסיות הרגילות שאפשר להחיל עליהן מבצע */
export async function GET() {
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    const [promotions, cards] = await Promise.all([listPromotions(), listCatalog({ workshop: false })]);
    return NextResponse.json({ promotions, cards });
  } catch (err) {
    return financeErrorResponse(err);
  }
}

function parsePromotion(value: unknown): PromotionInput | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  const strings = ["title", "badge", "description", "discountLabel"] as const;
  const booleans = ["appliesToBooking", "active", "published"] as const;
  if (strings.some((k) => typeof p[k] !== "string") || booleans.some((k) => typeof p[k] !== "boolean")) return null;
  if (p.discountType !== "PERCENT" && p.discountType !== "AMOUNT") return null;
  if (typeof p.discountValue !== "number") return null;
  if (!Array.isArray(p.cardIds) || p.cardIds.length > 100 || p.cardIds.some((c) => typeof c !== "string")) return null;
  if (!USAGE_LIMITS.includes(p.usageLimit as UsageLimit)) return null;
  if ([p.startDate, p.endDate].some((d) => d !== null && typeof d !== "string")) return null;
  if (p.id !== undefined && typeof p.id !== "string") return null;
  return {
    id: p.id as string | undefined,
    title: p.title as string,
    badge: p.badge as string,
    description: p.description as string,
    discountLabel: p.discountLabel as string,
    discountType: p.discountType,
    discountValue: p.discountValue,
    appliesToBooking: p.appliesToBooking as boolean,
    cardIds: p.cardIds as string[],
    usageLimit: p.usageLimit as UsageLimit,
    startDate: p.startDate as string | null,
    endDate: p.endDate as string | null,
    active: p.active as boolean,
    published: p.published as boolean,
  };
}

export async function PUT(request: Request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  const input = parsePromotion(body?.promotion);
  if (!input) return NextResponse.json({ error: "נתונים לא תקינים" }, { status: 400 });
  try {
    return NextResponse.json({ promotions: await savePromotion({ adminId: admin.user.id, input }) });
  } catch (err) {
    return financeErrorResponse(err);
  }
}
