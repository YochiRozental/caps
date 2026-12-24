"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Icon, Alert, EmptyState, Loading, SectionTitle } from "@/components/ui";
import { ToneBadge } from "@/components/shifts/bits";
import { fmtDate } from "@/components/finance/bits";
import { Pager, SortableTh, TableFilterBar, useTableFilters } from "@/components/table-filter";
import { buildListParams, clampPage, type FilterField } from "@/lib/table-filters";
import { api, shekel } from "@/lib/payments/client";
import { PackagePolicyDialog, type PolicyPackage } from "@/components/finance/policy-actions";
import { PackageDecisionDialog, type PkgRequest } from "@/components/finance/finance-actions";
import { QuickViews, type CustomerRef, type Tell } from "@/components/admin/shared";
import { DebtByIdDialog } from "@/components/finance/finance-actions";
import { ManualOrderDialog } from "@/components/admin/manual-order-dialog";
import { packagePaymentState } from "@/lib/admin/payment-state";

type Person = { id: string; name: string; email: string | null; phone: string | null };
type Card = PolicyPackage & { purchasedAt: string; user: Person; refundPending: boolean; cancellationRequest: PkgRequest | null; debt: { id: string; status: string; remainingAgorot: number } | null };
type OpenPurchase = { id: string; packageHours: number | null; packageWorkshop: boolean; amountAgorot: number; createdAt: string; user: { id: string; name: string } };

const STATE_OPTIONS = [
  { value: "ACTIVE", label: "פעילה" },
  { value: "USED", label: "נוצלה" },
  { value: "EXPIRED", label: "פגה" },
  { value: "CANCELLED", label: "בוטלה" },
];

const FILTER_FIELDS: FilterField[] = [
  { key: "state", label: "מצב", type: "select", options: STATE_OPTIONS },
  { key: "source", label: "אופן הרכישה", type: "select", options: [{ value: "ONLINE", label: "באתר" }, { value: "MANUAL", label: "ידנית (מזומן / העברה)" }, { value: "DEFERRED", label: "תשלום דחוי" }, { value: "TRANSFER", label: "התקבלה בהעברה" }, { value: "GIFT", label: "שעות במתנה" }] },
  { key: "workshop", label: "חדר סדנאות", type: "boolean" },
  { key: "hours", label: "מספר שעות", type: "number" },
  { key: "purchasedAt", label: "תאריך רכישה", type: "date" },
  { key: "expiresAt", label: "תוקף", type: "date" },
  { key: "userName", label: "שם לקוח", type: "text" },
  { key: "userEmail", label: "אימייל לקוח", type: "text", nullable: true },
  { key: "userPhone", label: "טלפון לקוח", type: "text", nullable: true },
];

const VIEWS = [
  { label: "הכול", filters: {} },
  ...STATE_OPTIONS.map((o) => ({ label: o.label, filters: { state: { key: "state", op: "in" as const, values: [o.value] } } })),
];

function cardState(p: Card): { label: string; tone: "ok" | "pending" | "bad" | "neutral" } {
  if (p.cancelledAt) return { label: "בוטלה", tone: "bad" };
  if (p.expired) return { label: "פגה", tone: "neutral" };
  if (p.minutesRemaining === 0) return { label: "נוצלה", tone: "neutral" };
  return { label: "פעילה", tone: "ok" };
}

/**
 * ניהול כרטיסיות: המסך המרכזי, ואותו רכיב בכרטיס הלקוח (customer). הפעולות הן הדיאלוגים והנתיבים של הניהול הכספי
 * הקיים, ולכן מוצגות רק כשהוא פעיל (financeEnabled); הצפייה ברשומות אינה תלויה בו.
 */
export function CardsManager({ customer, financeEnabled, version = 0, onChanged }: { customer?: CustomerRef; financeEnabled: boolean; version?: number; onChanged?: () => void }) {
  const PAGE_SIZE = customer ? 20 : 50;
  const filterState = useTableFilters();
  const { applied, sort, appliedKey, page, setPage } = filterState;
  const [data, setData] = useState<{ packages: Card[]; openPurchases: OpenPurchase[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [open, setOpen] = useState<Card | null>(null);
  const [request, setRequest] = useState<PkgRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const [debtId, setDebtId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const params = buildListParams({ search: applied.search, filters: applied.filters, sort, page, pageSize: PAGE_SIZE });
    if (customer) params.set("userId", customer.id);
    const res = await api<{ packages: Card[]; openPurchases: OpenPurchase[]; total: number }>(`/api/admin/packages?${params}`);
    if (!res.ok) return setError(res.data.error ?? "שגיאה בטעינה");
    const next = res.data as { packages: Card[]; openPurchases: OpenPurchase[]; total: number };
    setError(null);
    setData(next);
    if (clampPage(page, next.total, PAGE_SIZE) !== page) setPage(clampPage(page, next.total, PAGE_SIZE));
  }, [appliedKey, page, customer?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת הנתונים מהשרת
    void load();
  }, [load, version]);

  const tell: Tell = (tone, text) => setNotice({ tone, text });
  const changed = () => {
    if (onChanged) onChanged();
    else void load();
  };
  const done = (text: string) => {
    tell("success", text);
    changed();
  };
  const notApproved = !!customer && customer.status !== "APPROVED";

  return (
    <div className="space-y-4" data-testid="cards-manager">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!financeEnabled && <p className="text-sm text-stone-500 me-auto">הניהול הכספי אינו פעיל בסביבה זו, ולכן הרשומות לצפייה בלבד.</p>}
        {financeEnabled && notApproved && <p className="text-sm text-stone-500 me-auto">רכישה ידנית אפשרית רק ללקוח מאושר.</p>}
        <button type="button" className="btn btn-primary btn-sm" disabled={!financeEnabled || notApproved} onClick={() => setCreating(true)} data-testid="new-order">
          <Icon name="plus" className="w-4 h-4" />
          רכישת כרטיסייה
        </button>
      </div>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {error && <Alert tone="error">{error}</Alert>}

      <QuickViews views={VIEWS} filters={filterState.filters} onSelect={filterState.setFilters} />
      <TableFilterBar state={filterState} fields={customer ? FILTER_FIELDS.filter((f) => !f.key.startsWith("user")) : FILTER_FIELDS} searchPlaceholder="חיפוש לפי לקוח, טלפון או אימייל..." searchLabel="חיפוש כרטיסיות" total={data?.total ?? null} />

      {data && data.openPurchases.length > 0 && (
        <section>
          <SectionTitle hint="הרכישה טרם אושרה ע״י ספק התשלום, ולכן עדיין אין כרטיסייה">רכישות ממתינות לתשלום</SectionTitle>
          <ul className="card divide-y divide-cream-100 mt-3 text-sm" data-testid="open-purchases">
            {data.openPurchases.map((p) => (
              <li key={p.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {!customer && <Link className="font-semibold text-brand-700 underline ms-1" href={`/admin/users/${p.user.id}`}>{p.user.name}</Link>}{" "}
                  {p.packageWorkshop ? "כרטיסיית סדנאות" : "כרטיסיית"} {p.packageHours} שעות · {fmtDate(p.createdAt)}
                </span>
                <span className="flex items-center gap-2">
                  <span className="tabular-nums">{shekel(p.amountAgorot)}</span>
                  <ToneBadge tone="pending">ממתינה לתשלום</ToneBadge>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!data ? (
        !error && <Loading />
      ) : data.packages.length === 0 ? (
        <EmptyState icon="card">{filterState.active.length > 0 || applied.search ? "לא נמצאו כרטיסיות התואמות לחיפוש ולמסננים." : "אין כרטיסיות עדיין."}</EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table-base" data-testid="admin-cards-table">
            <thead>
              <tr>
                {!customer && <SortableTh label="לקוח" sortKey="userName" state={filterState} />}
                <SortableTh label="כרטיסייה" sortKey="hours" state={filterState} />
                <SortableTh label="יתרה" sortKey="minutesRemaining" state={filterState} />
                <SortableTh label="נרכשה" sortKey="purchasedAt" state={filterState} />
                <SortableTh label="בתוקף עד" sortKey="expiresAt" state={filterState} />
                <SortableTh label="תשלום" sortKey="price" state={filterState} />
                <th scope="col">מצב</th>
                <th scope="col">פעולות</th>
              </tr>
            </thead>
            <tbody>
              {data.packages.map((p) => {
                const st = cardState(p);
                const pay = packagePaymentState(p.source, p.refundPending, p.debt);
                return (
                  <tr key={p.id}>
                    {!customer && (
                      <td>
                        <Link className="font-semibold text-brand-700 underline" href={`/admin/users/${p.user.id}`}>{p.user.name}</Link>
                        <div className="text-xs text-stone-500">{p.user.phone ?? p.user.email ?? "—"}</div>
                      </td>
                    )}
                    <td className="whitespace-nowrap">{p.workshop ? "סדנאות" : "רגילה"} · {p.hours} שעות</td>
                    <td className="whitespace-nowrap tabular-nums">{p.minutesRemaining}/{p.minutesTotal} דק׳</td>
                    <td className="whitespace-nowrap tabular-nums text-xs">{fmtDate(p.purchasedAt)}</td>
                    <td className="whitespace-nowrap tabular-nums text-xs">{fmtDate(p.expiresAt)}</td>
                    <td>
                      <ToneBadge tone={pay.tone}>{pay.label}</ToneBadge>
                      <span className="block text-xs mt-1 tabular-nums">{shekel(p.pricePaidAgorot)}</span>
                    </td>
                    <td>
                      <ToneBadge tone={st.tone}>{st.label}</ToneBadge>
                      {p.cancellationRequest && <span className="block text-xs text-bronze-700 mt-1">בקשת ביטול ממתינה</span>}
                    </td>
                    <td>
                      {financeEnabled && (
                        <span className="flex flex-wrap gap-1">
                          {p.debt && (p.debt.status === "OPEN" || p.debt.status === "IN_REVIEW") && <button type="button" className="btn btn-primary btn-sm" onClick={() => setDebtId(p.debt!.id)}>הסדרת תשלום</button>}
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(p)}>פעולות והיסטוריה</button>
                          {p.cancellationRequest && <button type="button" className="btn btn-primary btn-sm" onClick={() => setRequest(p.cancellationRequest)}>טיפול בבקשה</button>}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />}

      {open && <PackagePolicyDialog pkg={open} ownerId={open.user.id} onClose={() => setOpen(null)} onDone={(t) => { setOpen(null); done(t); }} onError={(t) => tell("error", t)} />}
      {request && <PackageDecisionDialog row={request} onClose={() => setRequest(null)} onDone={(t) => { setRequest(null); done(t); }} onError={(t) => tell("error", t)} />}
      {debtId && <DebtByIdDialog debtId={debtId} onClose={() => setDebtId(null)} onDone={(t) => { setDebtId(null); done(t); }} onError={(t) => tell("error", t)} />}
      {creating && <ManualOrderDialog kind="PACKAGE" customer={customer} onClose={() => { setCreating(false); changed(); }} onDone={(t) => { setCreating(false); done(t); }} onChanged={changed} />}
    </div>
  );
}
