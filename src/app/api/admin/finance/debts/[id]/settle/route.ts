import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { settleDebtExternal } from "@/lib/finance/debts";
import { environmentOf } from "@/lib/payments/shared";

/**
 * הסדרת חוב (מלאה או חלקית) בתשלום שהתקבל מחוץ למערכת. נדרשים: סכום, אמצעי (מזומן/העברה) ואישור מפורש שהתשלום התקבל
 * (ובהעברה גם אסמכתה). לחיצה על כפתור אינה מספיקה. הכרטיס השמור של הלקוח אינו מחויב כאן
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return adminRoute(request, { write: true }, async ({ admin, provider }) => {
    const body = await readJson(request);
    const res = await settleDebtExternal({
      debtId: (await params).id,
      adminId: admin.id,
      amountAgorot: body.amountAgorot,
      reference: body.reference,
      confirmedExternalPayment: body.confirmedExternalPayment,
      method: body.method,
      paidOn: body.paidOn,
      environment: environmentOf(provider),
      note: body.note,
      clientKey: body.clientKey,
    });
    return NextResponse.json({
      debtId: res.debt.id,
      status: res.debt.status,
      paidAgorot: res.debt.paidAgorot,
      waivedAgorot: res.debt.waivedAgorot,
      replayed: res.replayed,
    });
  });
}
