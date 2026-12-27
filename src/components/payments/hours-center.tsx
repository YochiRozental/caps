"use client";

import { onTablistKeyDown, tabPanelProps, tabProps } from "@/components/a11y/tabs";
import { installmentsText, maxPaymentsForAmount } from "@/lib/payments/installments";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, EmptyState, Icon, Loading, SectionTitle, StatCard } from "@/components/ui";
import type { IconName } from "@/components/ui";
import { PaymentStatusBadge } from "@/components/payments/bits";
import {
  REFUND_REASON_TEXT,
  api,
  dateText,
  dateTimeText,
  durationText,
  shekel,
  useSingleFlight,
} from "@/lib/payments/client";
import type { BalanceView, HistoryEntry, PackageView } from "@/lib/payments/views";
import { SecureCheckoutModal, type CheckoutPhase } from "@/components/payments/secure-checkout-modal";
import { PurchaseReturnPanel } from "@/components/payments/purchase-return-panel";
import { LegalPolicyNotice } from "@/components/legal/legal-text";
import { VERIFY_UNAVAILABLE_CODE } from "@/lib/payments/verify-errors";
import { paymentAttemptError, renderMessage } from "@/lib/booking-messages";
import {
  canReopenCheckout,
  checkoutPhaseFor,
  isEmbeddableCheckoutUrl,
  parseStoredPurchase,
  pendingPackagePaymentIds,
  PURCHASE_START_PATH,
  RETURN_POLL_LIMIT_MS,
  resolvePurchaseOutcome,
  type PurchaseResolution,
  type ReturnHint,
  type StoredPurchase,
} from "@/lib/payments/embedded-checkout";

export interface PackageOfferView {
  /** כרטיסיית חדר סדנאות (מחיר נפרד, מנוצלת רק בחדר סדנאות) */
  workshop: boolean;
  name: string;
  hours: number;
  priceAgorot: number;
  savingsAgorot: number;
  /** הנחת התנסות שתחול על הרכישה (כרטיסייה רגילה ראשונה של 5 שעות). השרת מכריע שוב בעת הרכישה */
  trialDiscountAgorot?: number;
}

type Tab = "balance" | "buy" | "history";

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "balance", label: "היתרה שלי", icon: "clock" },
  { id: "buy", label: "רכישת חבילה", icon: "card" },
  { id: "history", label: "היסטוריה", icon: "list" },
];

export function HoursCenter({
  canPurchase,
  packages,
  returnedPurchaseId = null,
}: {
  canPurchase: boolean;
  packages: PackageOfferView[];
  /** חזרה מדף התשלום של Grow (?purchase=<paymentId>): מוצג סטטוס הרכישה לפי השרת בלבד */
  returnedPurchaseId?: string | null;
}) {
  const [tab, setTab] = useState<Tab>("balance");
  const [returnId, setReturnId] = useState<string | null>(returnedPurchaseId);
  /** כל עוד סטטוס הרכישה שחזרנו ממנה לא הוכרע - רכישה חדשה חסומה (מניעת תשלום כפול) */
  const [returnLocked, setReturnLocked] = useState(!!returnedPurchaseId);
  /** סטטוס סופי מהשרת לרכישה שחזרנו ממנה: משחררים את הנעילה ומפסיקים לעקוב אחריה בלשונית */
  const settleReturn = useCallback(() => {
    setReturnLocked(false);
    try {
      if (parseStoredPurchase(window.sessionStorage.getItem(PURCHASE_STORAGE))?.paymentId === returnedPurchaseId) savePurchase(null);
    } catch {
      // האחסון עשוי להיות חסום בדפדפן
    }
  }, [returnedPurchaseId]);
  const backToPurchase = useCallback(() => {
    setReturnId(null);
    setReturnLocked(false);
    setTab("buy");
    // מנקים את מזהה הרכישה מהכתובת, בלי טעינה מחדש
    window.history.replaceState(null, "", PURCHASE_START_PATH);
  }, []);
  /** הודעת ההצלחה נסגרה: הפאנל יורד, נשארים בלשונית היתרה (המעודכנת), ומזהה הרכישה מוסר מהכתובת כדי שרענון לא יציג
   *  את ההודעה שוב. replaceState בלבד: בלי טעינה מחדש ובלי רשומה חדשה בהיסטוריית הדפדפן */
  const dismissReturn = useCallback(() => {
    setReturnId(null);
    setTab("balance");
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("purchase");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      // כתובת לא תקינה: לא משנים דבר
    }
  }, []);
  const [balanceVersion, setBalanceVersion] = useState(0);
  const bump = useCallback(() => setBalanceVersion((v) => v + 1), []);
  const [recovered, setRecovered] = useState<string | null>(null);

  useEffect(() => {
    let tracked: StoredPurchase | null = null;
    try {
      tracked = parseStoredPurchase(window.sessionStorage.getItem(PURCHASE_STORAGE));
      // חזרנו מ-Grow באותה לשונית: פאנל הסטטוס מוצג למעלה ונשארים בלשונית היתרה. הרכישה נשארת שמורה עד שהשרת
      // מכריע (ראו settleReturn), כך שגם אם האימות מתעכב לא תתאפשר רכישה נוספת לפני ההכרעה
      if (tracked && tracked.paymentId !== returnedPurchaseId) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- הבחירה תלויה ברכישה שנשמרה בדפדפן לפני המעבר לתשלום
        setTab("buy");
      }
    } catch {
      // האחסון עשוי להיות חסום בדפדפן
    }
    // לקוח ששילם וסגר את הדפדפן לפני האישור: רכישות PENDING מההיסטוריה נשלחות לאימות בשרת. השרת לבדו מחליט,
    // והזיכוי חד-פעמי (HoursPackage.paymentId ייחודי), כך שבדיקה חוזרת לעולם לא מזכה פעמיים
    let cancelled = false;
    void (async () => {
      const history = await api<{ entries: HistoryEntry[] }>("/api/payments/history");
      if (!history.ok || cancelled) return;
      const ids = pendingPackagePaymentIds(history.data.entries ?? [], Date.now()).filter((id) => id !== tracked?.paymentId && id !== returnedPurchaseId);
      let activatedHours = 0;
      for (const id of ids) {
        const res = await api<{ outcome?: string; package?: { hours: number } | null }>(`/api/payments/${id}`);
        if (res.ok && resolvePurchaseOutcome(res.data.outcome) === "activated") activatedHours += res.data.package?.hours ?? 0;
      }
      if (!cancelled && activatedHours > 0) {
        setRecovered(`תשלום שהושלם קודם אושר: ${durationText(activatedHours * 60)} נוספו ליתרה שלכם.`);
        bump();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bump, returnedPurchaseId]);

  return (
    <div className="space-y-6">
      {returnId && <PurchaseReturnPanel paymentId={returnId} onActivated={bump} onSettled={settleReturn} onBackToPurchase={backToPurchase} onDismiss={dismissReturn} />}
      {recovered && <Alert tone="success">{recovered}</Alert>}
      {/* שלוש לשוניות ברוחב שווה שתמיד נכנסות במסך (בלי גלילה אופקית). במסך צר מאוד האייקון מוסתר והטקסט מוקטן */}
      <div role="tablist" aria-label="חבילות שעות" className="grid grid-cols-3 gap-1.5 sm:gap-2 sm:flex" onKeyDown={(e) => onTablistKeyDown(e, "hours", TABS.map((x) => x.id), tab, (id) => setTab(id as typeof tab))}>
        {TABS.map((t) => (
          <button
            key={t.id}
            {...tabProps("hours", t.id, tab === t.id)}
            type="button"
            onClick={() => setTab(t.id)}
            className={`btn btn-sm w-full min-w-0 px-2! sm:w-auto sm:px-3.5! ${tab === t.id ? "btn-primary" : "btn-secondary"}`}
          >
            <Icon name={t.icon} className="hidden min-[400px]:block w-4 h-4 shrink-0" />
            <span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>

      <div {...tabPanelProps("hours", tab)}>
      {tab === "balance" && <BalanceTab key={balanceVersion} onBuy={() => setTab("buy")} />}
      {tab === "buy" && <BuyTab canPurchase={canPurchase} locked={returnLocked} onActivated={bump} packages={packages} />}
      {tab === "history" && <HistoryTab />}
      </div>
    </div>
  );
}

// ───────────────────────────── יתרה ─────────────────────────────

const REQUEST_TEXT = {
  PENDING: { label: "בקשת ביטול ממתינה לבדיקת מנהל", cls: "bg-bronze-50 text-bronze-700 ring-1 ring-bronze-200" },
  APPROVED: { label: "בקשת הביטול אושרה", cls: "bg-brand-50 text-brand-700 ring-1 ring-brand-100" },
  REJECTED: { label: "בקשת הביטול נדחתה", cls: "bg-red-50 text-red-700 ring-1 ring-red-100" },
} as const;

function BalanceTab({ onBuy }: { onBuy: () => void }) {
  const [view, setView] = useState<BalanceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [cancelFor, setCancelFor] = useState<PackageView | null>(null);

  const load = useCallback(async () => {
    const res = await api<BalanceView>("/api/payments/balance");
    if (res.ok) setView(res.data as BalanceView);
    else setError(res.data.error ?? "שגיאה בטעינת היתרה");
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת היתרה מהשרת בעת פתיחת הלשונית
    load();
  }, [load]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!view) return <Loading />;

  const nothing = view.packages.length === 0 && view.credits.length === 0;

  return (
    <div className="space-y-6">
      {success && <Alert tone="success">{success}</Alert>}
      <StatCard label="סך היתרה הזמינה" value={durationText(view.totalMinutes)} icon="clock" tone="brand" />

      {nothing ? (
        <EmptyState icon="clock">
          אין לכם כרגע חבילה פעילה.
          <button type="button" onClick={onBuy} className="block mx-auto mt-3 btn btn-primary btn-sm">
            לרכישת חבילה
          </button>
        </EmptyState>
      ) : (
        <>
          {view.packages.length > 0 && (
            <section>
              <SectionTitle hint="ניצול לפי תוקף: החבילה שפוקעת ראשונה מנוצלת ראשונה">חבילות פעילות</SectionTitle>
              <ul className="grid gap-4 sm:grid-cols-2">
                {view.packages.map((p) => (
                  <PackageCard key={p.id} pkg={p} onCancel={() => setCancelFor(p)} />
                ))}
              </ul>
            </section>
          )}
          {view.credits.length > 0 && (
            <section>
              <SectionTitle hint="זיכויים מהחזרת דקות מחבילה שפג תוקפה. תקפים 30 יום, ומנוצלים לפני תשלום רגיל">זיכויים</SectionTitle>
              <ul className="grid gap-4 sm:grid-cols-2">
                {view.credits.map((c) => (
                  <li key={c.id} className="card p-5" data-testid="credit">
                    <p className="font-display text-lg font-bold text-stone-900">זיכוי {durationText(c.minutesRemaining)}{c.workshop ? " · חדר סדנאות" : ""}</p>
                    <p className="text-sm text-stone-500 mt-1">
                      התקבל ב-{dateText(c.createdAt)} · בתוקף עד <strong>{dateText(c.expiresAt)}</strong>
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {view.exhaustedPackages.length > 0 && (
        <details className="card p-5">
          <summary className="cursor-pointer text-sm font-semibold text-stone-700">חבילות שנוצלו במלואן ({view.exhaustedPackages.length})</summary>
          <ul className="mt-3 space-y-2 text-sm text-stone-600">
            {view.exhaustedPackages.map((p) => (
              <li key={p.id}>
                חבילת {p.hours} שעות{p.workshop ? " (חדר סדנאות)" : ""} · נרכשה {dateText(p.purchasedAt)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {(view.expiredPackages.length > 0 || view.expiredCredits.length > 0) && (
        <details className="card p-5" data-testid="expired">
          <summary className="cursor-pointer text-sm font-semibold text-stone-700">
            פג תוקפן, לא נכללות ביתרה הזמינה ({view.expiredPackages.length + view.expiredCredits.length})
          </summary>
          <ul className="mt-3 space-y-2 text-sm text-stone-600">
            {view.expiredPackages.map((p) => (
              <li key={p.id}>
                חבילת {p.hours} שעות{p.workshop ? " (חדר סדנאות)" : ""} · פגה ב-{dateText(p.expiresAt)} · נותרו {durationText(p.minutesRemaining)} שלא נוצלו
              </li>
            ))}
            {view.expiredCredits.map((c) => (
              <li key={c.id}>
                זיכוי {durationText(c.minutesTotal)} · פג ב-{dateText(c.expiresAt)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {cancelFor && (
        <CancelRequestDialog
          pkg={cancelFor}
          onClose={() => setCancelFor(null)}
          onSent={() => {
            setCancelFor(null);
            setSuccess("בקשת הביטול נשלחה וממתינה לבדיקת מנהל. החבילה נשארת פעילה עד להחלטה.");
            void load();
          }}
        />
      )}
    </div>
  );
}

function PackageCard({ pkg, onCancel }: { pkg: PackageView; onCancel: () => void }) {
  const req = pkg.cancellationRequest;
  // יחס לתצוגת פס בלבד: הערכים עצמם מגיעים מהשרת
  const pct = pkg.minutesTotal > 0 ? Math.round((pkg.minutesRemaining / pkg.minutesTotal) * 100) : 0;
  const canRequest = !req || req.status === "REJECTED";
  return (
    <li className="card p-5 space-y-3" data-testid="package">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-display text-lg font-bold text-stone-900">חבילת {pkg.hours} שעות{pkg.workshop ? " · חדר סדנאות" : ""}</p>
          <p className="text-xs text-stone-400 mt-0.5">שולם {shekel(pkg.pricePaidAgorot)}</p>
        </div>
        <p className="font-display text-2xl font-bold text-brand-700 tabular-nums text-left">{durationText(pkg.minutesRemaining)}</p>
      </div>
      <div className="h-2 rounded-full bg-cream-200 overflow-hidden" aria-hidden="true">
        <div className="h-full rounded-full bg-linear-to-l from-brand-500 to-bronze-400" style={{ width: `${pct}%` }} />
      </div>
      <dl className="text-sm text-stone-500 grid grid-cols-2 gap-y-1">
        <dt>נרכשה</dt>
        <dd className="text-stone-800 font-semibold tabular-nums">{dateText(pkg.purchasedAt)}</dd>
        <dt>בתוקף עד</dt>
        <dd className="text-stone-800 font-semibold tabular-nums">{dateText(pkg.expiresAt)}</dd>
        <dt>נותר מתוך</dt>
        <dd className="text-stone-800 font-semibold">{durationText(pkg.minutesTotal)}</dd>
      </dl>
      {req && <span className={`badge ${REQUEST_TEXT[req.status].cls}`}>{REQUEST_TEXT[req.status].label}</span>}
      {canRequest && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>
          בקשת ביטול חבילה
        </button>
      )}
    </li>
  );
}

function CancelRequestDialog({ pkg, onClose, onSent }: { pkg: PackageView; onClose: () => void; onSent: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();

  async function submit() {
    await run(async () => {
      setError(null);
      const res = await api(`/api/payments/packages/${pkg.id}/cancel-request`, { body: { reason } });
      if (res.ok) onSent();
      else setError(res.data.error ?? "לא ניתן לשלוח את הבקשה");
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-stone-900/40 p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="cancel-dialog-title" className="card w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <h2 id="cancel-dialog-title" className="font-display text-xl font-bold text-stone-900">
          בקשת ביטול חבילת {pkg.hours} שעות
        </h2>
        <p className="text-sm text-stone-600">
          הבקשה <strong>אינה מבטלת את החבילה ואינה מבצעת החזר אוטומטי</strong>. היא תיבדק על ידי מנהל בהתאם למדיניות ולדין, ועד להחלטה
          החבילה נשארת פעילה וניתנת לשימוש.
        </p>
        <div>
          <label htmlFor="cancel-reason" className="field-label">
            סיבת הביטול <span className="font-normal text-stone-400">(לא חובה)</span>
          </label>
          <textarea id="cancel-reason" className="field" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        {error && <Alert variant="soft" tone="error">{error}</Alert>}
        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            חזרה
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "שולח..." : "שליחת בקשת ביטול"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── רכישת חבילות ─────────────────────────────

type PurchaseMessage = { tone: "success" | "error" | "warn"; text: string };

const PURCHASE_STORAGE = "hours:purchase";
const POLL_MS = 4000;
/** כשהאימות מול Make/Grow אינו זמין זמנית: מנסים שוב לאט יותר, כדי לא להציף את Make בבקשות שנכשלות */
const DEGRADED_POLL_MS = 30_000;

/** שעון מונוטוני למדידת זמנים בדפדפן (נקרא רק מתוך מטפלי אירועים, לא בזמן רינדור) */
function nowMs(): number {
  return performance.now();
}

/** שעון קיר (ms), לשמירת זמן יצירת הקישור. נקרא רק מתוך מטפלי אירועים */
function wallClockMs(): number {
  return Date.now();
}

function newClientKey(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "");
}

function savePurchase(p: StoredPurchase | null) {
  try {
    if (p) window.sessionStorage.setItem(PURCHASE_STORAGE, JSON.stringify(p));
    else window.sessionStorage.removeItem(PURCHASE_STORAGE);
  } catch {
    // האחסון עשוי להיות חסום בדפדפן: האימות בשרת ממשיך לעבוד, ורכישה שלא נסגרה תשוחזר מההיסטוריה
  }
}

const RESOLUTION_MESSAGE: Record<Exclude<PurchaseResolution, "activated" | "pending">, PurchaseMessage> = {
  failed: { tone: "error", text: "התשלום נכשל ולא בוצע חיוב. לא נוספה יתרה. אפשר לנסות שוב." },
  cancelled: { tone: "warn", text: "התשלום בוטל ולא בוצע חיוב. לא נוספה יתרה." },
  mismatch: { tone: "error", text: "סכום התשלום אינו תואם לחבילה ולכן היא לא הופעלה. אנא צרו קשר." },
  review: { tone: "warn", text: "התשלום דורש בדיקה של ההנהלה, ולכן החבילה לא הופעלה אוטומטית. ההנהלה קיבלה הודעה ותיצור קשר. אין צורך לשלם שוב." },
};

/** הרכישה הפתוחה כפי שהשרת מחזיר (GET /api/payments/packages/open) */
interface OpenPurchaseView {
  paymentId: string;
  hours: number;
  workshop: boolean;
  amountAgorot: number;
  createdAt: string;
  checkoutUrl: string | null;
}

/** "המשך לתשלום": לקישור תשלום (Payment Link, בלי תוקף מתועד) תמיד; לדף תשלום מוטמע - רק בזמן התוקף שלו */
function canContinueCheckout(p: StoredPurchase, now: number): boolean {
  if (!p.checkoutUrl) return false;
  return p.embeddable === false || canReopenCheckout(p, now);
}

interface Offer {
  workshop: boolean;
  hours: number;
  priceAgorot: number;
  key: string;
}

function BuyTab({
  canPurchase,
  locked = false,
  onActivated,
  packages,
}: {
  canPurchase: boolean;
  /** רכישה קודמת עדיין בבדיקה (חזרה מ-Grow): לא מאפשרים רכישה חדשה כדי למנוע תשלום כפול */
  locked?: boolean;
  onActivated: () => void;
  packages: PackageOfferView[];
}) {
  /** הכרטיסייה שנבחרה (חלונית התשלום פתוחה כשיש ערך) */
  const [offer, setOffer] = useState<Offer | null>(null);
  const [phase, setPhase] = useState<CheckoutPhase>("summary");
  const [returnHint, setReturnHint] = useState<ReturnHint>("unknown");
  const [purchase, setPurchase] = useState<StoredPurchase | null>(null);
  const [message, setMessage] = useState<PurchaseMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();
  const checking = useRef(false);
  /** החלונית הפתוחה כרגע (לפי מפתח הרכישה), כדי שתשובה שמגיעה אחרי סגירת החלונית לא תפתח אותה מחדש */
  const openKeyRef = useRef<string | null>(null);
  /** מדידת זמנים בדפדפן (לחיצה -> תשובת שרת -> טעינת דף התשלום). משכים בלבד, בלי שום ערך מהרכישה */
  const clientTimingRef = useRef<{ clickAt: number; createMs?: number; logged?: boolean } | null>(null);
  /** בקשת יצירת תשלום רצה כרגע (גם אם החלונית נסגרה) */
  const creatingRef = useRef(false);
  /** המחיר שהוצג על הכרטיסייה שנבחרה: השרת לא יחייב יותר ממנו */
  const shownPriceRef = useRef(0);
  const router = useRouter();
  /** המפתח של ניסיון שנכשל, לשימוש חוזר בניסיון הבא לאותה חבילה (אותה רכישה בשרת, לא רכישה חדשה) */
  const retryKeyRef = useRef<{ hours: number; workshop: boolean; key: string } | null>(null);
  /** הודעת "אימות לא זמין זמנית" מהשרת (503). התשלום עדיין ממתין - לא שגיאה ולא כישלון */
  const [verifyUnavailable, setVerifyUnavailable] = useState<string | null>(null);
  /** האם קישור התשלום של הרכישה הפתוחה ידוע (אחרת: הבקשה ל-Make נשלחה בלי תשובה, בבירור) */
  const [linkKnown, setLinkKnown] = useState(true);
  const [restartOpen, setRestartOpen] = useState(false);
  /** עד מתי מותרות בדיקות אוטומטיות מול השרת (חיסכון בפעולות Make) */
  const pollUntilRef = useRef(0);
  /** הכרטיסייה שתיפתח אחרי ההתחלה מחדש (ברירת מחדל: הכרטיסייה של הרכישה הפתוחה). הבחירה אינה משנה את הרכישה הקיימת */
  const [restartHours, setRestartHours] = useState<number | null>(null);
  /** כרטיסיות רגילות שאפשר לעבור אליהן בהתחלה מחדש (רק מה שהשרת הציע לרכישה) */
  const switchOptions = packages.filter((p) => !p.workshop);

  const closeModal = useCallback(() => {
    openKeyRef.current = null;
    setOffer(null);
    setPhase("summary");
    setReturnHint("unknown");
    setError(null);
  }, []);

  const verify = useCallback(
    async (p: StoredPurchase) => {
      if (checking.current) return;
      checking.current = true;
      try {
        const res = await api<{ outcome?: string; package?: { hours: number } | null }>(`/api/payments/${p.paymentId}`);
        if (res.status === 503 && res.data.code === VERIFY_UNAVAILABLE_CODE) {
          setVerifyUnavailable(res.data.error ?? "לא ניתן לאמת כרגע את התשלום. המערכת תנסה שוב.");
          return;
        }
        if (!res.ok) {
          setMessage({ tone: "error", text: res.data.error ?? renderMessage("PAYMENT_VERIFY_FAILED") });
          return;
        }
        setVerifyUnavailable(null);
        const resolution = resolvePurchaseOutcome(res.data.outcome);
        if (resolution === "pending") return;
        savePurchase(null);
        setPurchase(null);
        closeModal();
        if (resolution === "activated") {
          // הצלחה מוצגת רק אחרי שהשרת אישר שהחבילה הופעלה
          setMessage({ tone: "success", text: `התשלום אושר והחבילה הופעלה: ${durationText((res.data.package?.hours ?? p.hours) * 60)} נוספו ליתרה שלכם.` });
          onActivated();
        } else {
          setMessage(RESOLUTION_MESSAGE[resolution]);
        }
      } finally {
        checking.current = false;
      }
    },
    [onActivated, closeModal]
  );

  /**
   * הרכישה הפתוחה לפי השרת (בכל מכשיר, דפדפן ולשונית), ובנוסף מה שנשמר בלשונית הזו. השרת הוא המקור: רכישה פתוחה
   * מוצגת עם קישור התשלום הקיים, ורכישה מקומית שכבר אינה פתוחה בשרת נבדקת פעם אחת (אולי כבר הופעלה).
   */
  const loadOpen = useCallback(async () => {
    let stored: StoredPurchase | null = null;
    try {
      stored = parseStoredPurchase(window.sessionStorage.getItem(PURCHASE_STORAGE));
    } catch {
      // האחסון עשוי להיות חסום בדפדפן
    }
    const res = await api<{ open: OpenPurchaseView | null }>("/api/payments/packages/open");
    const open = res.ok ? res.data.open : null;
    if (open) {
      const p: StoredPurchase = {
        paymentId: open.paymentId,
        hours: open.hours,
        amountAgorot: open.amountAgorot,
        ...(open.checkoutUrl && isEmbeddableCheckoutUrl(open.checkoutUrl)
          ? { checkoutUrl: open.checkoutUrl, checkoutCreatedAt: Date.parse(open.createdAt) || Date.now(), embeddable: false }
          : {}),
      };
      savePurchase(p);
      setPurchase(p);
      setLinkKnown(!!p.checkoutUrl);
      pollUntilRef.current = Date.now() + RETURN_POLL_LIMIT_MS;
      void verify(p);
      return;
    }
    if (stored) {
      setPurchase(stored);
      setLinkKnown(!!stored.checkoutUrl);
      void verify(stored);
    }
  }, [verify]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת הרכישה הפתוחה מהשרת בעת פתיחת הלשונית
    void loadOpen();
  }, [loadOpen]);

  // בדיקות אוטומטיות מול השרת רק לזמן מוגבל אחרי טעינה/פעולה (חיסכון בפעולות Make). אחר כך - "בדיקת סטטוס" ידנית
  useEffect(() => {
    if (!purchase) return;
    const id = window.setInterval(() => {
      if (Date.now() > pollUntilRef.current) return;
      void verify(purchase);
    }, verifyUnavailable ? DEGRADED_POLL_MS : POLL_MS);
    return () => window.clearInterval(id);
  }, [purchase, verify, verifyUnavailable]);

  // שעון לתצוגה בלבד: מתי להפסיק להציע "חזרה לדף התשלום" (הקישור של Grow פג אחרי כ-10 דקות)
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (!purchase) return;
    const tick = () => setClock(Date.now());
    tick();
    const id = window.setInterval(tick, 15_000);
    return () => window.clearInterval(id);
  }, [purchase]);


  // חזרה בכפתור "אחורה" מדף Grow עלולה לשחזר את הדף מה-bfcache כשהחלונית עדיין במצב "מעבירים לתשלום".
  // טוענים מחדש: הרכישה הממתינה משוחזרת מה-sessionStorage ומצבה נשאל מהשרת
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  /** מעבר לדף התשלום של Grow באותה לשונית. Grow מחזיר לאתר דרך successUrl (/payments/return/<paymentId>) */
  function goToCheckout(url: string) {
    setPhase("redirecting");
    window.location.assign(url);
  }

  /**
   * לחיצה אחת: פותחים את החלונית מיד ושולחים את בקשת יצירת התשלום במקביל.
   * מניעת כפילות בצד הלקוח (בנוסף ל-idempotency בשרת): לחיצה בזמן שבקשת יצירה עדיין רצה - גם אם החלונית נסגרה, וגם
   * לחיצה כפולה לפני רינדור - נבלעת. ניסיון חוזר לאותה חבילה אחרי כשל משתמש באותו מפתח, כך שהשרת מחזיר את אותה רכישה
   * (או חוסם כשמצבה מול Make לא ידוע) ולא פותח רכישה וקישור נוספים.
   */
  function buy(p: PackageOfferView) {
    if (creatingRef.current || openKeyRef.current || locked) return;
    const retry = retryKeyRef.current;
    const key = retry && retry.hours === p.hours && retry.workshop === p.workshop ? retry.key : newClientKey();
    const o: Offer = { workshop: p.workshop, hours: p.hours, priceAgorot: p.priceAgorot - (p.trialDiscountAgorot ?? 0), key };
    clientTimingRef.current = { clickAt: nowMs() };
    openKeyRef.current = o.key;
    shownPriceRef.current = o.priceAgorot;
    setOffer(o);
    void start(o);
  }

  function onFrameLoaded() {
    const t = clientTimingRef.current;
    if (!t || t.logged || t.createMs === undefined) return;
    t.logged = true;
    console.info(`[payments-timing] create_ms=${Math.round(t.createMs)} frame_ms=${Math.round(nowMs() - t.clickAt - t.createMs)} total_ms=${Math.round(nowMs() - t.clickAt)}`);
  }

  async function start(o: Offer | null = offer) {
    if (!o) return;
    const { hours, workshop, key } = o;
    await run(async () => {
      // מסומן באופן סינכרוני (לפני כל await), כך שגם לחיצה שנייה באותו רגע רואה שיש בקשה רצה
      creatingRef.current = true;
      try {
        await createPurchase(hours, workshop, key);
      } finally {
        creatingRef.current = false;
      }
    });
  }

  async function createPurchase(hours: number, workshop: boolean, key: string) {
    setError(null);
    setMessage(null);
    setPhase("creating");
    const res = await api<{
      paymentId: string;
      providerPaymentId?: string;
      hours: number;
      amountAgorot: number;
      checkoutUrl?: string;
      communicationTest?: boolean;
      outcome?: string;
      checkoutEmbeddable?: boolean;
    }>(
      "/api/payments/packages/purchase",
      // נשלחים רק מספר השעות ומפתח אידמפוטנטיות: המחיר נקבע בשרת. אותו מפתח בלחיצה חוזרת = אותה עסקה
      { body: { hours, workshop, clientKey: key, expectedAmountAgorot: shownPriceRef.current } }
    );
    const stillOpen = openKeyRef.current === key;
    if (clientTimingRef.current) clientTimingRef.current.createMs = nowMs() - clientTimingRef.current.clickAt;
    if (!res.ok && (res.data.code === "PURCHASE_OPEN" || res.data.code === "LINK_UNKNOWN")) {
      // ללקוח כבר יש רכישה פתוחה (אולי ממכשיר אחר): מציגים אותה במקום ליצור חדשה
      closeModal();
      setMessage({ tone: "warn", text: res.data.error ?? renderMessage("PACKAGE_PURCHASE_OPEN") });
      void loadOpen();
      return;
    }
    if (!res.ok && res.data.code === "PLAN_CHANGED") {
      // המחיר השתנה: טוענים את המחירים מחדש, והלקוח בוחר שוב
      closeModal();
      retryKeyRef.current = null;
      setMessage({ tone: "warn", text: res.data.error ?? renderMessage("PRICE_CHANGED") });
      router.refresh();
      return;
    }
    if (!res.ok) {
      // ניסיון חוזר לאותה חבילה ישתמש באותו מפתח (אותה רכישה בשרת), גם אחרי סגירת החלונית
      retryKeyRef.current = { hours, workshop, key };
      const text = paymentAttemptError(res);
      if (stillOpen) {
        setPhase("summary");
        setError(text);
      } else {
        setMessage({ tone: "error", text });
      }
      return;
    }
    retryKeyRef.current = null;
    // בדיקת תקשורת ל-Make (Staging בלבד): לא נוצר תשלום, אין מה לשמור או לאמת
    if (res.data.communicationTest) {
      closeModal();
      setMessage({ tone: "warn", text: `בדיקת תקשורת: הבקשה נשלחה ל-Make (${res.data.outcome ?? "לא ידוע"}). לא נוצר תשלום ולא נוספה יתרה.` });
      return;
    }
    const checkoutUrl = res.data.checkoutUrl;
    const embeddable = isEmbeddableCheckoutUrl(checkoutUrl);
    const p: StoredPurchase = {
      paymentId: res.data.paymentId,
      providerPaymentId: res.data.providerPaymentId,
      hours: res.data.hours,
      amountAgorot: res.data.amountAgorot,
      ...(embeddable ? { checkoutUrl, checkoutCreatedAt: wallClockMs() } : {}),
      // דף תשלום שלא אושר במפורש להטמעה (Payment Link של grow.link) נפתח באותה לשונית
      ...(embeddable && res.data.checkoutEmbeddable !== true ? { embeddable: false } : {}),
    };
    savePurchase(p);
    setPurchase(p);
    if (embeddable) {
      // החלונית נסגרה בזמן ההמתנה: לא פותחים אותה מחדש. הרכישה הממתינה מוצגת בדף עם "חזרה לדף התשלום"
      if (!stillOpen) return;
      if (p.embeddable === false && checkoutUrl) goToCheckout(checkoutUrl);
      else setPhase(checkoutPhaseFor(p.embeddable));
      return;
    }
    // ספק שלא החזיר דף תשלום: החלונית נסגרת והמצב מוצג בכרטיס הרכישה הממתינה
    closeModal();
    void verify(p);
  }

  function openExternal() {
    if (!purchase?.checkoutUrl) return;
    // noopener: לדף התשלום אין גישה לחלון האתר. הסיום מזוהה מאימות השרת (polling), לא מהחלון החיצוני
    window.open(purchase.checkoutUrl, "_blank", "noopener,noreferrer");
    setReturnHint("unknown");
    setPhase("external");
  }

  function onReturned(hint: ReturnHint) {
    setReturnHint(hint);
    setPhase("verifying");
    if (purchase) void verify(purchase);
  }

  function reopen() {
    if (!purchase || !canContinueCheckout(purchase, Date.now())) return;
    setError(null);
    setReturnHint("unknown");
    setOffer({ workshop: false, hours: purchase.hours, priceAgorot: purchase.amountAgorot, key: "" });
    if (purchase.embeddable === false && purchase.checkoutUrl) goToCheckout(purchase.checkoutUrl);
    else setPhase(checkoutPhaseFor(purchase.embeddable));
  }

  /**
   * התחלת רכישה מחדש: השרת מאמת מול Grow שהרכישה הפתוחה לא שולמה, ורק אז מסמן אותה "הוחלפה". כשל זמני או מצב לא
   * ידוע - לא מתחילים מחדש (כדי לא לגרום לתשלום כפול). אחרי החלפה נפתחת מיד רכישה חדשה לכרטיסייה שנבחרה בחלונית
   * (אותה כרטיסייה, או החלפה ל-5/10/20 שעות). המחיר והשעות של הרכישה החדשה נקבעים בשרת; תשלום מאוחר בקישור הקודם
   * מפעיל את הכרטיסייה הקודמת בלבד (לפי הסכום והשעות שנקבעו לה), ולעולם לא את הכרטיסייה החדשה.
   */
  async function restart() {
    if (!purchase) return;
    const previous = purchase;
    const targetHours = restartHours ?? previous.hours;
    await run(async () => {
      const res = await api<{ restarted?: boolean; outcome?: string }>(`/api/payments/packages/${previous.paymentId}/restart`, { body: {} });
      setRestartOpen(false);
      if (res.status === 503 && res.data.code === VERIFY_UNAVAILABLE_CODE) {
        setVerifyUnavailable(res.data.error ?? null);
        setMessage({ tone: "warn", text: renderMessage("RESTART_BLOCKED_PAYMENT_UNKNOWN") });
        return;
      }
      if (!res.ok) {
        setMessage({ tone: "error", text: paymentAttemptError(res) });
        return;
      }
      const resolution = resolvePurchaseOutcome(res.data.outcome);
      if (resolution === "activated") {
        savePurchase(null);
        setPurchase(null);
        setMessage({ tone: "success", text: `התברר שהתשלום הקודם הושלם: כרטיסיית ${previous.hours} השעות נוספה לחשבונך. אין צורך לשלם שוב.` });
        onActivated();
        return;
      }
      if (!res.data.restarted) {
        setMessage(resolution === "pending" ? { tone: "warn", text: "הרכישה הקודמת עדיין בבדיקה ולכן לא התחלנו מחדש." } : RESOLUTION_MESSAGE[resolution]);
        return;
      }
      savePurchase(null);
      setPurchase(null);
      setMessage(null);
      const offer = switchOptions.find((p) => p.hours === targetHours) ?? switchOptions.find((p) => p.hours === previous.hours);
      if (offer) buy(offer);
    });
  }

  const canReopen = !!purchase && clock > 0 && canContinueCheckout(purchase, clock);

  return (
    <div className="space-y-6">
      {canPurchase && locked && (
        <Alert variant="soft" tone="warning">
          {renderMessage("PURCHASE_UNDER_REVIEW")}
        </Alert>
      )}
      {!canPurchase && (
        <Alert variant="soft" tone="error">
          {renderMessage("NOT_APPROVED")}
        </Alert>
      )}
      {message && (
        <Alert variant="soft" tone={message.tone === "warn" ? "warning" : message.tone}>
          {message.text}
        </Alert>
      )}

      {purchase && !offer && (
        <section className="card p-5 sm:p-8 space-y-5 ring-1 ring-bronze-200" data-testid="purchase-status">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-11 h-11 rounded-full bg-bronze-50 text-bronze-600 ring-1 ring-bronze-200 flex items-center justify-center shrink-0">
                <Icon name="hourglass" className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-bronze-700">רכישה פתוחה</p>
                <h2 className="font-display text-xl font-bold text-stone-900">כרטיסיית {purchase.hours} שעות</h2>
              </div>
            </div>
            <PaymentStatusBadge status="PENDING" />
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3">
              <dt className="text-stone-500">סכום לתשלום</dt>
              <dd className="font-display text-xl font-bold text-brand-700 tabular-nums">{shekel(purchase.amountAgorot)}</dd>
            </div>
            <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3">
              <dt className="text-stone-500">סטטוס</dt>
              <dd className="font-semibold text-stone-800">ממתינה לתשלום</dd>
            </div>
          </dl>
          <p className="text-sm text-stone-600">
            {linkKnown
              ? "אפשר להמשיך לתשלום באותו קישור מאובטח. אם כבר שילמת, הכרטיסייה תתווסף לחשבונך ברגע שהתשלום יאומת, ואין צורך לשלם שוב."
              : "אנחנו בודקים את מצב הרכישה הזו מול חברת הסליקה, ולכן קישור התשלום אינו זמין כרגע. אין לבצע תשלום נוסף."}
          </p>
          {verifyUnavailable && (
            <p role="status" className="rounded-xl px-4 py-3 text-sm bg-bronze-50 text-bronze-700 border border-bronze-200" data-testid="verify-unavailable">
              {verifyUnavailable}
            </p>
          )}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
            {canReopen && (
              <button type="button" className="btn btn-primary" onClick={reopen} data-testid="continue-payment">
                <Icon name="lock" className="w-4 h-4" />
                המשך לתשלום
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                pollUntilRef.current = Date.now() + RETURN_POLL_LIMIT_MS;
                void verify(purchase);
              }}
            >
              בדיקת סטטוס התשלום
            </button>
          </div>
          <button
            type="button"
            className="text-sm font-semibold text-stone-500 underline underline-offset-2 hover:text-stone-700"
            onClick={() => {
              setRestartHours(purchase.hours);
              setRestartOpen(true);
            }}
            disabled={busy}
            data-testid="open-restart"
          >
            התחלה מחדש או החלפת כרטיסייה
          </button>
        </section>
      )}

      {restartOpen && purchase && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-stone-900/40 p-4" role="presentation">
          <div role="dialog" aria-modal="true" aria-labelledby="restart-title" className="card w-full max-w-md p-6 space-y-4">
            <h2 id="restart-title" className="font-display text-xl font-bold text-stone-900">
              התחלה מחדש או החלפת כרטיסייה
            </h2>
            {switchOptions.length > 1 && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold text-stone-700 mb-1">איזו כרטיסייה לרכוש?</legend>
                {switchOptions.map((p) => {
                  const price = p.priceAgorot - (p.trialDiscountAgorot ?? 0);
                  const selected = (restartHours ?? purchase.hours) === p.hours;
                  return (
                    <label
                      key={p.hours}
                      className={`flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm ring-1 cursor-pointer ${
                        selected ? "bg-brand-50 ring-brand-300" : "bg-white ring-cream-200 hover:ring-stone-300"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="restart-card"
                          value={p.hours}
                          checked={selected}
                          onChange={() => setRestartHours(p.hours)}
                          disabled={busy}
                          data-testid={`restart-card-${p.hours}`}
                        />
                        <span className="font-semibold text-stone-800">כרטיסיית {p.hours} שעות</span>
                        {p.hours === purchase.hours && <span className="text-xs text-stone-500">(הנוכחית)</span>}
                      </span>
                      <span className="tabular-nums font-semibold text-brand-700">{shekel(price)}</span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            <ul className="text-sm text-stone-600 space-y-2 list-disc pr-5">
              <li>
                לפני שנתחיל מחדש נבדוק מול חברת הסליקה אם הרכישה הקודמת (כרטיסיית {purchase.hours} שעות) כבר שולמה. אם כן - היא תתווסף
                לחשבונך, ולא תיפתח רכישה חדשה.
              </li>
              <li>
                <strong>קישור התשלום הקודם עשוי להישאר פעיל.</strong> אם כבר שילמת בו, אל תשלם שוב. אם בכל זאת יתקבל בו תשלום, הכרטיסייה
                תופעל עבורך: כרטיסיית {purchase.hours} השעות שעליה שילמת, ולא הכרטיסייה החדשה.
              </li>
              <li>אם הבדיקה לא תצליח כרגע, הרכישה הקודמת תישאר פתוחה כדי למנוע חיוב כפול.</li>
            </ul>
            <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
              <button type="button" className="btn btn-secondary" onClick={() => setRestartOpen(false)} disabled={busy}>
                חזרה
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void restart()} disabled={busy} data-testid="confirm-restart">
                {busy ? "בודקים..." : "בדיקה והתחלה מחדש"}
              </button>
            </div>
          </div>
        </div>
      )}

      <LegalPolicyNotice kind="packagePurchase" />

      {[false, true].filter((workshop) => packages.some((p) => p.workshop === workshop)).map((workshop) => (
        <section key={workshop ? "workshop" : "regular"}>
          <SectionTitle
            hint={
              workshop
                ? "כרטיסיית חדר סדנאות תקפה שנה מיום הרכישה, ומנוצלת רק להזמנות בחדר סדנאות (חבילה רגילה אינה מנוצלת בו)"
                : "כל חבילה תקפה שנה מיום הרכישה, לכל החדרים מלבד חדר סדנאות, וניצולה לפי דקות"
            }
          >
            {workshop ? "חבילות שעות לחדר סדנאות" : "חבילות שעות"}
          </SectionTitle>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {packages
              .filter((p) => p.workshop === workshop)
              .map((p) => (
                <li key={p.hours} className="card card-hover p-5 flex flex-col gap-3" data-testid={workshop ? "workshop-package-offer" : "package-offer"}>
                  <p className="font-display text-3xl font-bold text-stone-900">{p.name}</p>
                  {p.name !== `${p.hours} שעות` && <p className="text-sm text-stone-500">{p.hours} שעות</p>}
                  {p.trialDiscountAgorot ? (
                    <div data-testid="trial-card-price">
                      <p className="text-sm text-stone-500">
                        מחיר: <span className="line-through tabular-nums">{shekel(p.priceAgorot)}</span> · הנחת התנסות: <span className="tabular-nums">−{shekel(p.trialDiscountAgorot)}</span>
                      </p>
                      <p className="font-display text-2xl font-bold text-brand-700 tabular-nums">{shekel(p.priceAgorot - p.trialDiscountAgorot)}</p>
                      <p className="text-xs text-bronze-700">הנחת התנסות חד-פעמית לרכישה הראשונה</p>
                    </div>
                  ) : (
                    <p className="font-display text-2xl font-bold text-brand-700 tabular-nums">{shekel(p.priceAgorot)}</p>
                  )}
                  <ul className="text-sm text-stone-500 space-y-1">
                    <li>{shekel(Math.round(p.priceAgorot / p.hours))} לשעה</li>
                    {p.savingsAgorot > 0 && <li>חיסכון של {shekel(p.savingsAgorot)} לעומת מחיר רגיל</li>}
                    <li>תוקף: שנה מיום הרכישה</li>
                    <li data-testid="package-installments">{installmentsText(maxPaymentsForAmount(p.priceAgorot - (p.trialDiscountAgorot ?? 0)))}</li>
                  </ul>
                  <button
                    type="button"
                    className="btn btn-primary mt-auto"
                    disabled={!canPurchase || locked || busy || !!purchase || !!offer}
                    onClick={() => buy(p)}
                  >
                    רכישה
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}

      {offer && (
        <SecureCheckoutModal
          hours={purchase?.hours ?? offer.hours}
          amountAgorot={purchase?.amountAgorot ?? offer.priceAgorot}
          phase={phase}
          checkoutUrl={purchase?.checkoutUrl}
          error={error}
          returnHint={returnHint}
          onStart={() => {
            clientTimingRef.current = { clickAt: nowMs() };
            void start();
          }}
          onFrameLoaded={onFrameLoaded}
          onClose={closeModal}
          onReturned={onReturned}
          onOpenExternal={openExternal}
          onReopen={canReopen ? reopen : undefined}
          onCheckNow={() => {
            if (purchase) void verify(purchase);
          }}
        />
      )}
    </div>
  );
}

// ───────────────────────────── היסטוריה ─────────────────────────────

function HistoryTab() {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ entries: HistoryEntry[] }>("/api/payments/history").then((res) => {
      if (res.ok) setEntries(res.data.entries);
      else setError(res.data.error ?? "שגיאה בטעינת ההיסטוריה");
    });
  }, []);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!entries) return <Loading />;
  if (entries.length === 0) return <EmptyState icon="list">אין עדיין תשלומים או ניצולי דקות.</EmptyState>;

  return (
    <ul className="card divide-y divide-cream-100 overflow-hidden" data-testid="history">
      {entries.map((e) => (
        <HistoryRow key={e.id} e={e} />
      ))}
    </ul>
  );
}

function describe(e: HistoryEntry): { title: string; detail?: string; icon: IconName } {
  const where = e.roomName && e.startTime ? `${e.roomName} · ${dateTimeText(e.startTime)}` : undefined;
  switch (e.kind) {
    case "PACKAGE_PURCHASE":
      return { title: e.amountAgorot === 0 ? `קבלת ${e.hours ?? ""} שעות במתנה` : `רכישת חבילת ${e.hours ?? ""} שעות`, icon: "card" };
    case "BOOKING_PAYMENT":
      return {
        title: "תשלום על הזמנה",
        detail: [where, e.minutes ? `כולל ${durationText(e.minutes)} מהיתרה (יינוכו באישור)` : null].filter(Boolean).join(" · "),
        icon: "calendarCheck",
      };
    case "MINUTES_USED":
      return { title: `ניצול ${durationText(e.minutes ?? 0)} מהיתרה`, detail: where, icon: "clock" };
    case "MINUTES_RESTORED":
      return {
        title: e.convertedToCredit
          ? `החזרת ${durationText(e.minutes ?? 0)}: הומרו לזיכוי כי החבילה המקורית פגה`
          : `החזרת ${durationText(e.minutes ?? 0)} ליתרה`,
        detail: where,
        icon: "arrowUp",
      };
    case "CREDIT_GRANTED":
      return { title: `זיכוי ${durationText(e.minutes ?? 0)}`, detail: e.expiresAt ? `בתוקף עד ${dateText(e.expiresAt)}` : undefined, icon: "sparkle" };
    case "REFUND":
      return {
        title: "החזר כספי",
        detail: [where, e.reasonCode ? REFUND_REASON_TEXT[e.reasonCode] ?? null : null].filter(Boolean).join(" · "),
        icon: "arrowDown",
      };
  }
}

function HistoryRow({ e }: { e: HistoryEntry }) {
  const d = describe(e);
  return (
    <li className="px-4 sm:px-5 py-3.5 flex items-start gap-3 text-sm">
      <span className="w-9 h-9 rounded-full bg-bronze-50 text-bronze-600 ring-1 ring-bronze-100 flex items-center justify-center shrink-0">
        <Icon name={d.icon} className="w-4 h-4" />
      </span>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-stone-800">{d.title}</p>
        {d.detail && <p className="text-stone-500 mt-0.5">{d.detail}</p>}
        <p className="text-xs text-stone-400 mt-0.5 tabular-nums">{dateTimeText(e.at)}</p>
      </div>
      <div className="flex flex-col items-end gap-1 shrink-0">
        {e.amountAgorot !== undefined && (
          <span className={`font-semibold tabular-nums ${e.kind === "REFUND" ? "text-brand-700" : "text-stone-800"}`}>
            {e.kind === "REFUND" ? "+" : ""}
            {shekel(e.amountAgorot)}
          </span>
        )}
        {e.status && (e.kind === "PACKAGE_PURCHASE" || e.kind === "BOOKING_PAYMENT" || e.kind === "REFUND") && <PaymentStatusBadge status={e.status} />}
      </div>
    </li>
  );
}
