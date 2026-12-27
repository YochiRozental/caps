import { NextResponse } from "next/server";
import { financeErrorResponse, mutationGuard, readJson, requireAdminUser } from "@/lib/finance/http";
import type { CatalogInput } from "@/lib/payments/catalog";
import { listCatalog, saveCatalog } from "@/lib/payments/catalog-db";

/** קטלוג הכרטיסיות (כולל מושבתות), למנהל בלבד */
export async function GET() {
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    return NextResponse.json({ cards: await listCatalog() });
  } catch (err) {
    return financeErrorResponse(err);
  }
}

function parseCards(value: unknown): CatalogInput[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const out: CatalogInput[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const c = item as Record<string, unknown>;
    if (typeof c.name !== "string" || typeof c.hours !== "number" || typeof c.priceAgorot !== "number") return null;
    if (typeof c.workshop !== "boolean" || typeof c.active !== "boolean") return null;
    if (c.id !== undefined && typeof c.id !== "string") return null;
    out.push({ id: c.id as string | undefined, name: c.name, hours: c.hours, priceAgorot: c.priceAgorot, workshop: c.workshop, active: c.active });
  }
  return out;
}

export async function PUT(request: Request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  const cards = parseCards(body?.cards);
  if (!cards) return NextResponse.json({ error: "נתונים לא תקינים" }, { status: 400 });
  try {
    return NextResponse.json({ cards: await saveCatalog({ adminId: admin.user.id, cards }) });
  } catch (err) {
    return financeErrorResponse(err);
  }
}
