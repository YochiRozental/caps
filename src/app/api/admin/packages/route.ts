import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { financeErrorResponse, requireAdminUser } from "@/lib/finance/http";
import { packageViewInclude, toPackageView } from "@/lib/finance/package-view";
import { listCancellationRequests } from "@/lib/finance/package-cancel";
import { buildWhere, orderByIds, parseListQuery, resolveSort, textSortPage, textSortSelect, type ServerField, type SortField } from "@/lib/table-filters-server";
import type { Filter } from "@/lib/table-filters";

/** תנאי לכל מצב כרטיסייה. המצבים זרים זה לזה: בוטלה, פגה, נוצלה, פעילה */
function stateWhere(state: string, now: Date): Prisma.HoursPackageWhereInput | null {
  if (state === "CANCELLED") return { cancelledAt: { not: null } };
  if (state === "EXPIRED") return { cancelledAt: null, expiresAt: { lte: now } };
  if (state === "USED") return { cancelledAt: null, expiresAt: { gt: now }, minutesRemaining: 0 };
  if (state === "ACTIVE") return { cancelledAt: null, expiresAt: { gt: now }, minutesRemaining: { gt: 0 } };
  return null;
}

function sourceWhere(source: string): Prisma.HoursPackageWhereInput | null {
  if (source === "TRANSFER") return { transferredFromPackageId: { not: null } };
  if (source === "DEFERRED") return { debt: { isNot: null } };
  if (source === "GIFT") return { transferredFromPackageId: null, paymentId: null, pricePaidAgorot: 0, debt: { is: null } };
  if (source === "MANUAL") return { transferredFromPackageId: null, payment: { is: { provider: "manual" } } };
  if (source === "ONLINE") return { transferredFromPackageId: null, payment: { is: { provider: { not: "manual" } } } };
  return null;
}

const oneOf = (build: (v: string) => Prisma.HoursPackageWhereInput | null) => (f: Filter) => {
  const parts = (f.values ?? []).map(build).filter((x): x is Prisma.HoursPackageWhereInput => x !== null);
  return parts.length > 0 ? { OR: parts } : {};
};

const SORT_FIELDS: Record<string, SortField> = {
  purchasedAt: { orderBy: (dir) => ({ purchasedAt: dir }) },
  expiresAt: { orderBy: (dir) => ({ expiresAt: dir }) },
  hours: { orderBy: (dir) => ({ hours: dir }) },
  minutesRemaining: { orderBy: (dir) => ({ minutesRemaining: dir }) },
  price: { orderBy: (dir) => ({ pricePaidAgorot: dir }) },
  userName: { text: ["user", "name"] },
};

/**
 * כל הכרטיסיות של כלל הלקוחות (או של לקוח אחד: userId), כולל פעילות, שנוצלו, שפגו ושבוטלו, ורכישות שממתינות לתשלום.
 * קריאה בלבד, למנהל בלבד. הפעולות על כרטיסייה מתבצעות בנתיבי הניהול הכספי הקיימים.
 */
export async function GET(request: Request) {
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    const params = new URL(request.url).searchParams;
    const userId = params.get("userId");
    const query = parseListQuery(params);
    const now = new Date();
    const fields: Record<string, ServerField> = {
      state: { type: "select", build: oneOf((v) => stateWhere(v, now)) },
      source: { type: "select", build: oneOf(sourceWhere) },
      workshop: { type: "boolean", path: ["workshop"] },
      hours: { type: "number", path: ["hours"] },
      purchasedAt: { type: "date", path: ["purchasedAt"] },
      expiresAt: { type: "date", path: ["expiresAt"] },
      userName: { type: "text", path: ["user", "name"] },
      userEmail: { type: "text", path: ["user", "email"] },
      userPhone: { type: "text", path: ["user", "phone"] },
    };
    const searchPaths = [["user", "name"], ["user", "email"], ["user", "phone"]];
    const filtered = (await buildWhere(query, { searchPaths, fields })) as Prisma.HoursPackageWhereInput;
    const where: Prisma.HoursPackageWhereInput = userId ? { AND: [{ userId }, filtered] } : filtered;
    const include = { ...packageViewInclude, user: { select: { id: true, name: true, email: true, phone: true, status: true } } };
    const skip = (query.page - 1) * query.pageSize;
    const plan = resolveSort(query.sort, SORT_FIELDS, [{ purchasedAt: "desc" }]);

    let rows;
    let total: number;
    if (plan.kind === "text") {
      const all = await prisma.hoursPackage.findMany({ where, select: textSortSelect(plan.path) as { id: true } });
      const page = textSortPage(all, plan, skip, query.pageSize);
      total = page.total;
      rows = orderByIds(await prisma.hoursPackage.findMany({ where: { id: { in: page.ids } }, include }), page.ids);
    } else {
      [rows, total] = await Promise.all([
        prisma.hoursPackage.findMany({ where, include, orderBy: plan.orderBy as Prisma.HoursPackageOrderByWithRelationInput[], skip, take: query.pageSize }),
        prisma.hoursPackage.count({ where }),
      ]);
    }

    const ids = rows.map((p) => p.id);
    // רכישות שטרם שולמו אינן כרטיסייה עדיין: מוצגות בנפרד (עם אותו חיפוש חופשי, בלי מסנני הכרטיסייה)
    const searchOnly = (await buildWhere({ search: query.search, filters: [] }, { searchPaths, fields: {} })) as Prisma.PaymentWhereInput;
    const [adjustments, requests, refunds, openPurchases] = await Promise.all([
      prisma.packageAdjustment.findMany({ where: { packageId: { in: ids } }, orderBy: { createdAt: "desc" } }),
      listCancellationRequests("PENDING", now),
      prisma.refund.findMany({ where: { status: "PENDING", payment: { hoursPackage: { id: { in: ids } } } }, select: { payment: { select: { hoursPackage: { select: { id: true } } } } } }),
      prisma.payment.findMany({
        where: { AND: [{ purpose: "PACKAGE", status: "PENDING", hoursPackage: { is: null }, ...(userId ? { userId } : {}) }, searchOnly] },
        select: { id: true, packageHours: true, packageWorkshop: true, amountAgorot: true, createdAt: true, user: { select: { id: true, name: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);
    const refundPending = new Set(refunds.map((r) => r.payment.hoursPackage?.id));

    return NextResponse.json({
      total,
      packages: rows.map((p) => ({
        ...toPackageView(p, adjustments, now),
        user: p.user,
        refundPending: refundPending.has(p.id),
        cancellationRequest: requests.find((r) => r.package.id === p.id) ?? null,
      })),
      openPurchases: openPurchases.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
    });
  } catch (err) {
    return financeErrorResponse(err);
  }
}
