import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { listSelectableCustomers } from "@/lib/admin/customer-search";

export async function GET(request: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const customers = await listSelectableCustomers({ q: (params.get("q") ?? "").slice(0, 100), scope: params.get("scope") === "TRANSFER" ? "TRANSFER" : "ORDER" });
  return NextResponse.json({ customers }, { headers: { "Cache-Control": "no-store" } });
}
