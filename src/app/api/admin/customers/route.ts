import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { listSelectableCustomers } from "@/lib/admin/customer-search";

// POST ולא GET: טקסט החיפוש עשוי להיות ת"ז או טלפון, ולכן אינו נכתב בכתובת (וביומני השרת)
export async function POST(request: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { q?: unknown; scope?: unknown } | null;
  const customers = await listSelectableCustomers({ q: typeof body?.q === "string" ? body.q.slice(0, 100) : "", scope: body?.scope === "TRANSFER" ? "TRANSFER" : "ORDER" });
  return NextResponse.json({ customers }, { headers: { "Cache-Control": "no-store" } });
}
