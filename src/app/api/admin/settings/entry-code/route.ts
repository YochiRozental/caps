import { NextResponse } from "next/server";
import { financeErrorResponse, mutationGuard, readJson, requireAdminUser } from "@/lib/finance/http";
import { EntryCodeError, getEntryCode, setEntryCode } from "@/lib/entry-code";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

/** צפייה ועדכון של קוד הכניסה: מנהל בלבד (התפקיד נבדק מול המסד) */
export async function GET() {
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    return NextResponse.json({ code: await getEntryCode() }, NO_STORE);
  } catch (err) {
    return financeErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  try {
    return NextResponse.json({ code: await setEntryCode(admin.user.id, body.code) }, NO_STORE);
  } catch (err) {
    if (err instanceof EntryCodeError) return NextResponse.json({ error: err.message }, { status: 400 });
    return financeErrorResponse(err);
  }
}
