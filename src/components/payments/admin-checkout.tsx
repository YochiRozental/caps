"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Icon, Loading, RoomTile, SectionTitle } from "@/components/ui";
import {
  InfoRow,
  PaymentStatusBadge,
  TrialDiscountBreakdown,
} from "@/components/payments/bits";
import {
  api,
  dateText,
  durationText,
  formatCountdown,
  shekel,
  timeText,
  useHoldCountdown,
  useSingleFlight,
} from "@/lib/payments/client";
import type { HoldDetails } from "@/lib/payments/views";
import { paymentAttemptError, renderMessage } from "@/lib/booking-messages";
import { isWorkshopRoom } from "@/lib/payments/pricing";
import type { RoomKey } from "@/generated/prisma/client";
import { CommonMethods, ManualReceiptFields, MethodOption, emptyReceipt, isManualPay, receiptReady, type PayMethod, type Receipt } from "@/components/admin/payment-options";
import { AdminEntryCodeSend, type EntryCodeOrder } from "@/components/entry-code-panel";
import { AdminPricingPanel, REGULAR_PRICING, resolvePricing, type PricingState } from "@/components/payments/admin-pricing-panel";

/** פרטי ההחזקה מנתיב המנהל: cardPaymentAvailable = האם תשלום באשראי על הזמנה מותר בסביבה (דגל שרת) */
type AdminHoldDetails = HoldDetails & { cardPaymentAvailable?: boolean; manualPaymentAvailable?: boolean; customerName?: string };
type PendingPayment = NonNullable<HoldDetails["payment"]>;
const isHttps = (url: unknown): url is string => typeof url === "string" && url.startsWith("https://");

/** גוף הבקשה לפתיחה/חידוש תשלום ממתין, כך שהשרת יחשב בדיוק את אותו תשלום (ולא יחליף אותו במחיר אחר) */
function resumeBody(p: PendingPayment) {
  const a = p.adminPricing;
  const pricing = !a
    ? undefined
    : a.mode === "MANUAL"
      ? { mode: "MANUAL", finalAgorot: p.amountAgorot, expectedFinalAgorot: p.amountAgorot }
      : { mode: "PERCENT", percent: (a.discountBp ?? 0) / 100, expectedFinalAgorot: p.amountAgorot };
  return { useBalance: p.packageMinutes > 0, pricing };
}

/** מזומן / העברה / תשלום דחוי: ההזמנה מושלמת בשרת בלי סליקה, באותו מחיר שהוצג */
function SettleButton({ appointmentId, method, pricing, amountAgorot, receipt, disabled, onSettled }: { appointmentId: string; method: "CASH" | "BANK_TRANSFER" | "DEFERRED"; pricing: object; amountAgorot: number; receipt: Receipt; disabled: boolean; onSettled: (notice: Notice) => Promise<void> }) {
  const { busy, run } = useSingleFlight();
  const deferred = method === "DEFERRED";

  async function settle() {
    await run(async () => {
      const res = await api(`/api/admin/payments/holds/${appointmentId}/settle`, {
        body: {
          method,
          pricing,
          expectedFinalAgorot: amountAgorot,
          ...(deferred ? {} : { paidOn: receipt.paidOn, reference: receipt.reference, confirmReceived: receipt.confirm }),
        },
      });
      await onSettled(
        res.ok
          ? { tone: "success", text: deferred ? "ההזמנה הופעלה. טרם שולם: נרשם חוב ללקוח." : "התשלום תועד וההזמנה אושרה." }
          : { tone: "error", text: res.data.error ?? renderMessage("GENERIC_ERROR") },
      );
    });
  }

  return (
    <button type="button" className="btn btn-primary w-full" data-testid="admin-settle" disabled={disabled || busy} onClick={settle}>
      {busy ? "שומר..." : deferred ? `הפעלה בתשלום דחוי · ${shekel(amountAgorot)}` : `אישור קבלה והפעלה · ${shekel(amountAgorot)}`}
    </button>
  );
}

type Notice = { tone: "error" | "success" | "warn"; text: string };

const POLL_MS = 4000;

/** גרסה מצומצמת של noticeForOutcome מ-Checkout (checkout.tsx): אותן תוצאות, אותם ניסוחים */
function noticeForOutcome(outcome: string): Notice | null {
  switch (outcome) {
    case "CONFIRMED":
    case "ALREADY_CONFIRMED":
      return { tone: "success", text: "התשלום אומת וההזמנה אושרה." };
    case "PAYMENT_FAILED":
      return {
        tone: "error",
        text: "התשלום נכשל, ולא בוצע חיוב. החדר עדיין שמור בזמן שנותר: אפשר לנסות שוב.",
      };
    case "PAYMENT_CANCELLED":
      return {
        tone: "warn",
        text: "התשלום בוטל, ולא בוצע חיוב. החדר עדיין שמור בזמן שנותר.",
      };
    case "LATE_REFUNDED":
      return {
        tone: "error",
        text: "התשלום התקבל רק אחרי שההחזקה פגה, ולכן ההזמנה לא אושרה והסכום הוחזר במלואו. יש להתחיל מחדש.",
      };
    case "BALANCE_CHANGED_REFUNDED":
      return {
        tone: "error",
        text: "יתרת החבילה של הלקוח השתנתה בזמן התשלום, ולכן ההזמנה לא אושרה והסכום הוחזר במלואו. יש להתחיל מחדש.",
      };
    case "LATE_REFUND_FAILED":
    case "BALANCE_CHANGED_REFUND_FAILED":
      return {
        tone: "error",
        text: "ההזמנה לא אושרה, וההחזר הכספי עדיין בטיפול.",
      };
    case "AMOUNT_MISMATCH":
      return {
        tone: "error",
        text: "סכום התשלום אינו תואם להזמנה, ולכן לא אושרה.",
      };
    default:
      return null;
  }
}

function NoticeBox({ notice }: { notice: Notice }) {
  if (notice.tone !== "warn")
    return (
      <Alert variant="soft" tone={notice.tone}>
        {notice.text}
      </Alert>
    );
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-xl px-4 py-3 text-sm bg-bronze-50 text-bronze-700 border border-bronze-200"
    >
      <Icon name="hourglass" className="w-4 h-4 mt-0.5 shrink-0" />
      <span>{notice.text}</span>
    </p>
  );
}

/**
 * השלמת תשלום להחזקה שמנהל יצר עבור לקוח, בתוך עמוד "הזמנת קליניקה ידנית" — גרסת מנהל של Checkout
 * (components/payments/checkout.tsx): אותה לוגיקת ספירה/polling/תוצאות, נתיבי יצירה/תשלום/יתרה ייעודיים
 * למנהל (/api/admin/payments/holds/...), ואימות תשלום/ביטול דרך הנתיבים הקיימים שכבר תומכים במנהל.
 */
export function AdminCheckout({
  appointmentId,
  customerName,
  onConfirmed,
  onCancelled,
}: {
  appointmentId: string;
  customerName: string;
  /** נקרא פעם אחת ברגע שההזמנה מאושרת בפועל (לפי תשובת השרת בלבד) */
  onConfirmed: (customerName: string) => void;
  /** נקרא אחרי שההחזקה שוחררה/בוטלה בהצלחה */
  onCancelled: () => void;
}) {
  const [details, setDetails] = useState<AdminHoldDetails | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const action = useSingleFlight();
  const checking = useRef(false);
  const confirmedRef = useRef(false);
  const entryOrder = useMemo<EntryCodeOrder>(() => ({ kind: "BOOKING", appointmentId }), [appointmentId]);
  // כשיש כפתור לשליחת קוד הכניסה, החלון נשאר פתוח עד "סיום"
  const [codeButton, setCodeButton] = useState(false);
  const [method, setMethod] = useState<PayMethod | null>(null);
  const [receipt, setReceipt] = useState(emptyReceipt);
  const [pricing, setPricing] = useState<PricingState>(REGULAR_PRICING);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const resumedFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    const res = await api<AdminHoldDetails>(
      `/api/admin/payments/holds/${appointmentId}`,
    );
    if (res.status === 404) {
      setMissing(true);
      return null;
    }
    if (!res.ok) {
      setNotice({
        tone: "error",
        text: res.data.error ?? renderMessage("GENERIC_ERROR"),
      });
      return null;
    }
    const data = res.data as AdminHoldDetails;
    setDetails(data);
    return data;
  }, [appointmentId]);

  const verifyPayment = useCallback(
    async (paymentId: string) => {
      if (checking.current) return;
      checking.current = true;
      try {
        const res = await api<{ outcome?: string }>(
          `/api/payments/${paymentId}`,
        );
        if (res.ok && res.data.outcome) {
          const n = noticeForOutcome(res.data.outcome);
          if (n) setNotice(n);
        } else if (!res.ok) {
          setNotice({
            tone: "error",
            text: res.data.error ?? renderMessage("PAYMENT_VERIFY_FAILED"),
          });
        }
        await load();
      } finally {
        checking.current = false;
      }
    },
    [load],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינה ראשונית של מצב ההחזקה מהשרת
    load();
  }, [load]);

  const pending =
    details?.payment?.status === "PENDING" ? details.payment : null;

  useEffect(() => {
    if (!pending) return;
    const id = window.setInterval(
      () => void verifyPayment(pending.id),
      POLL_MS,
    );
    return () => window.clearInterval(id);
  }, [pending, verifyPayment]);

  // תשלום ממתין בלי קישור בזיכרון (אחרי רענון): פתיחה חוזרת אידמפוטנטית מחזירה את אותו תשלום ואת אותו קישור, בלי חיוב נוסף
  useEffect(() => {
    if (!pending || checkoutUrl || resumedFor.current === pending.id) return;
    resumedFor.current = pending.id;
    void (async () => {
      const res = await api<{ checkoutUrl?: string }>(`/api/admin/payments/holds/${appointmentId}/pay`, { body: resumeBody(pending) });
      if (res.ok && isHttps(res.data.checkoutUrl)) setCheckoutUrl(res.data.checkoutUrl);
      else if (!res.ok) setNotice({ tone: "error", text: paymentAttemptError(res) });
    })();
  }, [pending, checkoutUrl, appointmentId]);

  const remainingMs = useHoldCountdown(
    details?.holdExpiresAt ?? null,
    details?.serverNow ?? null,
    () => {
      void load();
    },
  );

  if (missing) {
    return <Alert tone="error">ההזמנה לא נמצאה.</Alert>;
  }
  if (!details) {
    return (
      <div className="py-4">
        {notice ? <NoticeBox notice={notice} /> : <Loading />}
      </div>
    );
  }

  const when = (
    <>
      {dateText(details.startTime)} ·{" "}
      <span dir="ltr">
        {timeText(details.startTime)} – {timeText(details.endTime)}
      </span>
      {details.retroactive && <span className="font-semibold text-amber-800"> · הזמנה רטרואקטיבית</span>}
    </>
  );

  /**
   * פתיחת תשלום. useBalance=false: תשלום מלא באשראי, ואז אפשר גם תמחור מנהל (pricing). הסכום שנחייב נקבע בשרת בלבד;
   * expectedFinalAgorot הוא הסכום שהמנהל ראה, והשרת דוחה את הבקשה אם הוא כבר אינו תואם.
   */
  async function pay(useBalance: boolean, withPricing?: { input: object; expectedFinalAgorot: number }) {
    await action.run(async () => {
      setNotice(null);
      const res = await api<{ checkoutUrl?: string }>(`/api/admin/payments/holds/${appointmentId}/pay`, {
        body: { useBalance, pricing: withPricing ? { ...withPricing.input, expectedFinalAgorot: withPricing.expectedFinalAgorot } : undefined },
      });
      if (!res.ok)
        setNotice({
          tone: "error",
          text: paymentAttemptError(res),
        });
      else if (isHttps(res.data.checkoutUrl)) {
        // כמו בתהליך הלקוח (checkout.tsx): מעבר לדף התשלום של Grow באותה לשונית. החזרה אינה אישור: ההזמנה מאושרת רק אחרי אימות בשרת
        window.location.assign(res.data.checkoutUrl);
        return;
      }
      await load();
    });
  }

  /** אחרי הסדרה ידנית: הודעה וטעינה מחדש של מצב ההחזקה */
  async function afterSettle(result: Notice) {
    setNotice(result);
    await load();
  }

  async function confirmFromBalance() {
    await action.run(async () => {
      setNotice(null);
      const res = await api(
        `/api/admin/payments/holds/${appointmentId}/confirm-balance`,
        { body: {} },
      );
      if (res.ok) setNotice({ tone: "success", text: "ההזמנה אושרה מהיתרה." });
      else if (res.data.code === "INSUFFICIENT_BALANCE") {
        setNotice({
          tone: "error",
          text: renderMessage("INSUFFICIENT_BALANCE", "client", {
            workshop: isWorkshopRoom(details?.room.key ?? ""),
            canPayCash: !!details?.cashOnlyPlan,
          }),
        });
      } else
        setNotice({
          tone: "error",
          text: res.data.error ?? renderMessage("GENERIC_ERROR"),
        });
      await load();
    });
  }

  async function releaseHold() {
    await action.run(async () => {
      const res = await api(`/api/payments/bookings/${appointmentId}/cancel`, {
        body: {},
      });
      if (res.ok) onCancelled();
      else setNotice({ tone: "error", text: res.data.error ?? renderMessage("GENERIC_ERROR") });
    });
  }

  /** פעם אחת: מודיע להורה שההזמנה אושרה (וההורה סוגר את החלון) */
  function finish() {
    if (confirmedRef.current) return;
    confirmedRef.current = true;
    onConfirmed(details?.customerName ?? customerName);
  }

  if (details.status === "CONFIRMED") {
    return (
      <div className="space-y-4" data-testid="admin-confirmed">
        {notice && <NoticeBox notice={notice} />}
        <section className="card p-5 space-y-1">
          <div className="flex items-center gap-4 mb-3">
            <RoomTile roomKey={details.room.key as RoomKey} />
            <div>
              <p className="font-display text-lg font-bold text-stone-900">
                {details.room.name}
              </p>
              <p className="text-sm text-stone-500">{when}</p>
            </div>
          </div>
          {details.paidFromBalanceMinutes > 0 && (
            <InfoRow label="שולם מהיתרה">
              {durationText(details.paidFromBalanceMinutes)}
            </InfoRow>
          )}
          {details.paidCashAgorot > 0 &&
            (details.payment?.adminPricing ? (
              <TrialDiscountBreakdown
                regularAgorot={details.payment.adminPricing.listAgorot}
                discountAgorot={details.payment.adminPricing.discountAgorot}
                finalAgorot={details.paidCashAgorot}
                finalLabel="שולם בכסף"
                shekel={shekel}
                discountLabel="הנחת מנהל"
              />
            ) : details.payment && details.payment.discountAgorot > 0 ? (
              <TrialDiscountBreakdown
                regularAgorot={
                  details.paidCashAgorot + details.payment.discountAgorot
                }
                discountAgorot={details.payment.discountAgorot}
                discountLabel={details.payment.discountLabel ?? undefined}
                finalAgorot={details.paidCashAgorot}
                finalLabel="שולם בכסף"
                shekel={shekel}
              />
            ) : (
              <InfoRow label="שולם בכסף">
                {shekel(details.paidCashAgorot)}
              </InfoRow>
            ))}
        </section>
        <AdminEntryCodeSend order={entryOrder} onReady={(available) => (available ? setCodeButton(true) : finish())} />
        {codeButton && (
          <button type="button" className="btn btn-primary w-full" onClick={finish}>
            סיום
          </button>
        )}
      </div>
    );
  }

  if (!details.holdActive) {
    const refunded =
      details.payment?.status === "SUCCEEDED" &&
      details.payment.refundedAgorot > 0;
    const chargedNoRefund =
      details.payment?.status === "SUCCEEDED" &&
      details.payment.refundedAgorot === 0;
    return (
      <div className="space-y-4">
        {notice && <NoticeBox notice={notice} />}
        {refunded ? (
          <Alert tone="error">
            ההזמנה לא אושרה, והסכום ששולם (
            {shekel(details.payment!.refundedAgorot)}) הוחזר במלואו.
          </Alert>
        ) : chargedNoRefund ? (
          <Alert tone="error">
            ההזמנה לא אושרה, וההחזר הכספי עדיין בטיפול.
          </Alert>
        ) : details.status === "CANCELLED" ? (
          <Alert tone="error">ההזמנה בוטלה.</Alert>
        ) : (
          <Alert tone="error">ההחזקה פגה. החדר שוחרר ולא בוצע חיוב.</Alert>
        )}
      </div>
    );
  }

  const plan = details.plan;
  const urgent = remainingMs !== null && remainingMs < 60_000;
  const lastAttempt =
    details.payment &&
    details.payment.status !== "PENDING" &&
    details.payment.status !== "SUCCEEDED"
      ? details.payment
      : null;

  return (
    <div className="space-y-4">
      <SectionTitle hint={`עבור ${details.customerName ?? customerName}`}>
        תשלום להשלמת ההזמנה
      </SectionTitle>

      <div
        className={`flex items-center justify-between gap-4 rounded-2xl px-5 py-4 ring-1 ${
          urgent
            ? "bg-red-50 ring-red-100 text-red-700"
            : "bg-brand-50 ring-brand-100 text-brand-800"
        }`}
        role="timer"
        aria-live="off"
      >
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Icon name="hourglass" className="w-5 h-5" />
          החדר שמור
        </span>
        <span
          className="font-display text-2xl font-bold tabular-nums"
          dir="ltr"
        >
          {remainingMs === null ? "--:--" : formatCountdown(remainingMs)}
        </span>
      </div>

      {notice && <NoticeBox notice={notice} />}
      {lastAttempt && !notice && (
        <NoticeBox
          notice={
            lastAttempt.status === "FAILED"
              ? {
                  tone: "error",
                  text: "ניסיון התשלום הקודם נכשל ולא בוצע חיוב. אפשר לנסות שוב.",
                }
              : {
                  tone: "warn",
                  text: "ניסיון התשלום הקודם בוטל ולא בוצע חיוב.",
                }
          }
        />
      )}

      <section className="card p-5 space-y-1">
        <div className="flex items-center gap-4 mb-3">
          <RoomTile roomKey={details.room.key as RoomKey} />
          <div>
            <p className="font-display text-lg font-bold text-stone-900">
              {details.room.name}
            </p>
            <p className="text-sm text-stone-500">{when}</p>
          </div>
        </div>
        <InfoRow label="משך">{durationText(details.durationMinutes)}</InfoRow>
        {plan && plan.discountAgorot > 0 ? (
          <TrialDiscountBreakdown
            regularAgorot={details.fullPriceAgorot}
            discountAgorot={plan.discountAgorot}
            discountLabel={plan.discountLabel ?? undefined}
            finalAgorot={plan.cashAgorot}
            finalLabel="לתשלום"
            shekel={shekel}
          />
        ) : (
          <InfoRow label="מחיר רגיל">{shekel(details.fullPriceAgorot)}</InfoRow>
        )}
        <InfoRow label="יתרת שעות זמינה ללקוח">
          {details.availableBalanceMinutes > 0
            ? durationText(details.availableBalanceMinutes)
            : "אין יתרה"}
        </InfoRow>
      </section>

      {pending ? (
        <section className="card p-5 space-y-4" data-testid="admin-pending-payment">
          <SectionTitle aside={<PaymentStatusBadge status="PENDING" />}>
            ממתין לאישור התשלום
          </SectionTitle>
          {pending.packageMinutes > 0 && (
            <InfoRow label="יינוכה מהיתרה לאחר אישור">
              {durationText(pending.packageMinutes)}
            </InfoRow>
          )}
          {pending.adminPricing ? (
            <TrialDiscountBreakdown
              regularAgorot={pending.adminPricing.listAgorot}
              discountAgorot={pending.adminPricing.discountAgorot}
              finalAgorot={pending.amountAgorot}
              finalLabel="סכום לתשלום"
              shekel={shekel}
              discountLabel="הנחת מנהל"
            />
          ) : pending.discountAgorot > 0 ? (
            <TrialDiscountBreakdown
              regularAgorot={pending.amountAgorot + pending.discountAgorot}
              discountAgorot={pending.discountAgorot}
              discountLabel={pending.discountLabel ?? undefined}
              finalAgorot={pending.amountAgorot}
              finalLabel="סכום לתשלום"
              shekel={shekel}
            />
          ) : (
            <InfoRow label="סכום לתשלום">
              {shekel(pending.amountAgorot)}
            </InfoRow>
          )}
          {pending.amountAgorot > 0 && (
            <div className="rounded-xl bg-brand-50/60 ring-1 ring-brand-100 px-4 py-3 space-y-3">
              <p className="text-sm text-stone-700 flex gap-2">
                <Icon name="lock" className="w-4 h-4 mt-0.5 text-brand-600 shrink-0" />
                פרטי האשראי של הלקוח מוזנים בדף התשלום המאובטח של Grow בלבד. הם אינם עוברים דרך האתר ואינם נשמרים בו.
              </p>
              {checkoutUrl ? (
                <button
                  type="button"
                  className="btn btn-primary w-full"
                  data-testid="admin-open-checkout"
                  onClick={() => window.location.assign(checkoutUrl)}
                >
                  <Icon name="lock" className="w-4 h-4" />
                  מעבר לדף התשלום המאובטח
                </button>
              ) : (
                <p className="text-sm text-stone-500" role="status">מכינים קישור לדף התשלום...</p>
              )}
            </div>
          )}
          <p className="text-sm text-stone-500">
            ההזמנה תאושר רק לאחר שהשרת יאמת את התשלום מול הספק. אפשר להשאיר את המסך פתוח: המצב מתעדכן אוטומטית.
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void verifyPayment(pending.id)}
          >
            בדיקת סטטוס עכשיו
          </button>
        </section>
      ) : (
        (() => {
          const hasBalance = !!plan && plan.packageMinutes > 0;
          const cardAvailable = details.cardPaymentAvailable !== false;
          const manualAvailable = details.manualPaymentAvailable === true;
          const active: PayMethod | null = method ?? (hasBalance ? "balance" : cardAvailable ? "card" : null);
          // מחיר התשלום המלא באשראי לפני תמחור מנהל (כולל הנחת הזמנה ראשונה אם חלה), כפי שחושב בשרת
          const cardRegular = hasBalance ? details.cashOnlyPlan : plan ? { cashAgorot: plan.cashAgorot, discountAgorot: plan.discountAgorot, discountLabel: plan.discountLabel } : null;
          const resolved = resolvePricing(details.fullPriceAgorot, pricing);
          const cardFinal = resolved.result?.finalAgorot ?? cardRegular?.cashAgorot ?? details.fullPriceAgorot;
          return (
            <section className="card p-5 space-y-4" data-testid="admin-payment-method">
              <SectionTitle hint="הסכום והדקות מחושבים בשרת">
                אופן התשלום
              </SectionTitle>
              <p className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-semibold text-stone-700">מחיר סופי</span>
                <span className="font-display text-2xl font-bold text-brand-800" data-testid="admin-final-price-shown">{shekel(active === "balance" && plan ? plan.cashAgorot : cardFinal)}</span>
              </p>
              <AdminPricingPanel listAgorot={details.fullPriceAgorot} state={pricing} onChange={setPricing} disabled={action.busy || active === "balance"} />
              <div role="radiogroup" aria-label="אמצעי תשלום" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <MethodOption
                  testId="admin-method-balance"
                  selected={active === "balance"}
                  disabled={!hasBalance}
                  title="מימוש יתרת שעות"
                  description={hasBalance ? `יתרה זמינה ללקוח: ${durationText(details.availableBalanceMinutes)}` : "אין ללקוח יתרת שעות זמינה"}
                  onSelect={() => setMethod("balance")}
                />
                <CommonMethods active={active} onSelect={setMethod} cardAvailable={cardAvailable} manualAvailable={manualAvailable} />
              </div>

              {active === "balance" && plan?.fullyCoveredByBalance && (
                <>
                  <p className="text-sm text-stone-600">
                    היתרה של הלקוח מכסה את ההזמנה במלואה:{" "}
                    <strong>{durationText(plan.packageMinutes)}</strong> יינוכו
                    מהחבילה ללא תשלום בכסף.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary w-full"
                    disabled={action.busy}
                    onClick={confirmFromBalance}
                  >
                    {action.busy
                      ? "מאשר..."
                      : `אישור מהיתרה · ${durationText(plan.packageMinutes)}`}
                  </button>
                </>
              )}

              {active === "balance" && plan && !plan.fullyCoveredByBalance && hasBalance && (
                <>
                  <p className="text-sm text-stone-600">
                    היתרה של הלקוח ({durationText(plan.packageMinutes)}) לא מכסה את
                    כל ההזמנה. ההפרש: <strong>{shekel(plan.cashAgorot)}</strong>, בתשלום באשראי.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary w-full"
                    disabled={action.busy || !cardAvailable}
                    onClick={() => pay(true)}
                  >
                    {action.busy
                      ? "פותח תשלום..."
                      : `תשלום משולב: ${shekel(plan.cashAgorot)} + ${durationText(plan.packageMinutes)} מהיתרה`}
                  </button>
                  {!cardAvailable && (
                    <p className="text-xs text-stone-500">תשלום באשראי אינו פעיל בסביבה זו, ולכן אי אפשר להשלים את ההפרש.</p>
                  )}
                </>
              )}

              {active === "card" && !cardAvailable && (
                <Alert tone="error">
                  תשלום באשראי על הזמנה אינו פעיל בסביבה זו. אפשר לממש יתרת שעות של הלקוח, אם יש.
                </Alert>
              )}

              {active === "card" && cardAvailable && (
                <>
                  <p className="text-sm text-stone-600">
                    {hasBalance
                      ? "תשלום מלא באשראי, ללא ניצול יתרת השעות של הלקוח."
                      : "ללקוח אין יתרת שעות זמינה, ולכן ההזמנה משולמת באשראי."}
                  </p>
                  {pricing.mode === "REGULAR" && cardRegular && cardRegular.discountAgorot > 0 && (
                    <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-1">
                      <TrialDiscountBreakdown
                        regularAgorot={details.fullPriceAgorot}
                        discountAgorot={cardRegular.discountAgorot}
                        discountLabel={cardRegular.discountLabel ?? undefined}
                        finalAgorot={cardRegular.cashAgorot}
                        finalLabel="לתשלום באשראי"
                        shekel={shekel}
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary w-full"
                    disabled={action.busy || !resolved.valid}
                    data-testid="admin-pay-card"
                    onClick={() =>
                      pay(false, resolved.result ? { input: resolved.input, expectedFinalAgorot: resolved.result.finalAgorot } : undefined)
                    }
                  >
                    {action.busy ? "פותח תשלום..." : `המשך לתשלום באשראי · ${shekel(cardFinal)}`}
                  </button>
                </>
              )}

              {(isManualPay(active) || active === "DEFERRED") && (
                <>
                  <p className="text-sm text-stone-600">
                    {active === "DEFERRED"
                      ? "ההזמנה תופעל מיד ללא תשלום, תסומן 'טרם שולם' והסכום יירשם כחוב של הלקוח. יתרת השעות לא תנוצל."
                      : "תשלום מלא, ללא ניצול יתרת השעות של הלקוח."}
                  </p>
                  {isManualPay(active) && <ManualReceiptFields method={active} value={receipt} onChange={setReceipt} />}
                  <SettleButton
                    appointmentId={appointmentId}
                    method={active}
                    pricing={resolved.result ? resolved.input : { mode: "REGULAR" }}
                    amountAgorot={cardFinal}
                    receipt={receipt}
                    disabled={action.busy || !resolved.valid || (isManualPay(active) && !receiptReady(active, receipt))}
                    onSettled={afterSettle}
                  />
                </>
              )}
            </section>
          );
        })()
      )}

      <button
        type="button"
        className="btn btn-ghost w-full"
        disabled={action.busy}
        onClick={releaseHold}
      >
        ביטול ושחרור החדר
      </button>
    </div>
  );
}
