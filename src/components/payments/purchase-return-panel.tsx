"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui";
import { api, durationText } from "@/lib/payments/client";
import type { BalanceView } from "@/lib/payments/views";
import { VERIFY_UNAVAILABLE_CODE } from "@/lib/payments/verify-errors";
import {
  RETURN_DEGRADED_POLL_MS,
  RETURN_POLL_MS,
  resolvePurchaseOutcome,
  returnPanelState,
  type ReturnPanelState,
} from "@/lib/payments/embedded-checkout";

/**
 * סטטוס רכישת כרטיסייה אחרי חזרה מדף התשלום של Grow (באותה לשונית). המזהה בכתובת הוא רק "על מה לשאול":
 * כל מצב מוצג לפי תשובת השרת מ-GET /api/payments/[id], שמאמת מול Grow ומזכה פעם אחת בלבד, ונגיש לבעל התשלום
 * בלבד (לאחר - 404). הצלחה מוצגת רק כשהשרת החזיר שהחבילה הופעלה בפועל. PENDING לעולם אינו מוצג ככישלון.
 */
/** כמה זמן הודעת ההצלחה מוצגת, ומשך אנימציית ההיעלמות */
export const SUCCESS_VISIBLE_MS = 8000;
const SUCCESS_FADE_MS = 500;

export function PurchaseReturnPanel({
  paymentId,
  onActivated,
  onSettled,
  onBackToPurchase,
  onDismiss,
}: {
  paymentId: string;
  /** החבילה הופעלה: רענון היתרה בעמוד */
  onActivated: () => void;
  /** הגענו למצב סופי (הצלחה/כישלון/בדיקה): אפשר לשחרר את נעילת הרכישה */
  onSettled: () => void;
  onBackToPurchase: () => void;
  /** הודעת ההצלחה נסגרה (אוטומטית או ב-X): ההורה מסיר את הפאנל ואת מזהה הרכישה מהכתובת */
  onDismiss: () => void;
}) {
  const [state, setState] = useState<ReturnPanelState>("verifying");
  const [hours, setHours] = useState<number | null>(null);
  const [balanceMinutes, setBalanceMinutes] = useState<number | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [round, setRound] = useState(0);
  /** היעלמות הדרגתית של הודעת ההצלחה לפני ההסרה */
  const [fading, setFading] = useState(false);
  const cbRef = useRef({ onActivated, onSettled, onDismiss });
  useEffect(() => {
    cbRef.current = { onActivated, onSettled, onDismiss };
  });

  const dismiss = useCallback(() => {
    setFading(true);
    window.setTimeout(() => cbRef.current.onDismiss(), SUCCESS_FADE_MS);
  }, []);

  // רק אחרי הצלחה מאומתת מהשרת: ההודעה נעלמת מעצמה אחרי 8 שניות. הודעות המתנה/כישלון לעולם לא נעלמות מעצמן
  useEffect(() => {
    if (state !== "activated") return;
    const id = window.setTimeout(dismiss, SUCCESS_VISIBLE_MS);
    return () => window.clearTimeout(id);
  }, [state, dismiss]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const startedAt = Date.now();

    const check = async () => {
      const res = await api<{ outcome?: string; purpose?: string; package?: { hours: number } | null }>(`/api/payments/${paymentId}`);
      if (stopped) return;
      let degraded = false;
      let resolution: ReturnType<typeof resolvePurchaseOutcome> = "pending";
      if (res.status === 503 && res.data.code === VERIFY_UNAVAILABLE_CODE) {
        degraded = true;
      } else if (res.status === 404 || res.status === 401 || res.status === 403 || (res.ok && res.data.purpose !== "PACKAGE")) {
        setState("not-found");
        cbRef.current.onSettled();
        return;
      } else if (res.ok) {
        resolution = resolvePurchaseOutcome(res.data.outcome);
      }
      // שגיאת רשת/שרת אחרת: נשארים "בבדיקה" וממשיכים לנסות (לא מציגים כישלון)
      setUnavailable(degraded);
      const next = returnPanelState(resolution, Date.now() - startedAt);
      setState(next);
      if (next === "activated") {
        setHours(res.data.package?.hours ?? null);
        cbRef.current.onActivated();
        cbRef.current.onSettled();
        const bal = await api<BalanceView>("/api/payments/balance");
        if (!stopped && bal.ok) setBalanceMinutes((bal.data as BalanceView).totalMinutes);
        return;
      }
      if (next === "verifying") {
        timer = window.setTimeout(() => void check(), degraded ? RETURN_DEGRADED_POLL_MS : RETURN_POLL_MS);
        return;
      }
      // delayed: מפסיקים לבדוק אוטומטית (הלקוח יכול לבדוק שוב ידנית). שאר המצבים סופיים
      if (next !== "delayed") cbRef.current.onSettled();
    };

    void check();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [paymentId, round]);

  const retry = useCallback(() => {
    setState("verifying");
    setRound((r) => r + 1);
  }, []);

  return (
    <section
      className={`card relative p-6 sm:p-8 text-center space-y-4 motion-safe:transition-opacity motion-safe:duration-500 ${fading ? "opacity-0" : "opacity-100"}`}
      role="status"
      aria-live="polite"
      data-testid="purchase-return"
      data-state={state}
    >
      {state === "activated" && (
        <button
          type="button"
          onClick={dismiss}
          aria-label="סגירת ההודעה"
          className="absolute top-3 left-3 w-9 h-9 rounded-full flex items-center justify-center text-stone-400 hover:bg-cream-100 hover:text-stone-700"
          data-testid="purchase-return-close"
        >
          <Icon name="x" className="w-5 h-5" />
        </button>
      )}
      {state === "verifying" && (
        <>
          <span className="mx-auto w-12 h-12 rounded-full border-2 border-brand-200 border-t-brand-600 animate-spin block" aria-hidden="true" />
          <h2 className="font-display text-xl sm:text-2xl font-bold text-stone-900">אנחנו מאמתים את התשלום שלך</h2>
          <p className="text-sm sm:text-base text-stone-600">כרטיסיית השעות תתעדכן מיד עם קבלת אישור התשלום.</p>
          {unavailable && (
            <p className="text-sm text-bronze-700 bg-bronze-50 border border-bronze-200 rounded-xl px-4 py-3">
              מערכת האימות עמוסה כרגע. אנחנו ממשיכים לבדוק אוטומטית, אין צורך לשלם שוב.
            </p>
          )}
        </>
      )}

      {state === "delayed" && (
        <>
          <span className="mx-auto w-12 h-12 rounded-full bg-bronze-50 text-bronze-600 ring-1 ring-bronze-200 flex items-center justify-center">
            <Icon name="hourglass" className="w-6 h-6" />
          </span>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-stone-900">אישור התשלום מתעכב</h2>
          <p className="text-sm sm:text-base text-stone-600">
            העסקה עדיין בבדיקה מול חברת הסליקה. <strong>אין לבצע תשלום נוסף</strong> כל עוד העסקה הקודמת בבדיקה. אם התשלום הושלם,
            כרטיסיית השעות תתווסף לחשבונך אוטומטית ברגע שהאישור יתקבל.
          </p>
          <button type="button" className="btn btn-primary" onClick={retry}>
            בדיקת סטטוס העסקה שוב
          </button>
        </>
      )}

      {state === "activated" && (
        <>
          <span className="mx-auto w-14 h-14 rounded-full bg-brand-50 text-brand-700 ring-1 ring-brand-100 flex items-center justify-center">
            <Icon name="check" className="w-7 h-7" />
          </span>
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-stone-900">הרכישה בוצעה בהצלחה!</h2>
          <p className="text-sm sm:text-base text-stone-700">
            {hours ? `כרטיסיית ${hours} השעות נוספה לחשבונך.` : "כרטיסיית השעות נוספה לחשבונך."}
            <br />
            תודה שבחרת בהקפסולה!
          </p>
          {balanceMinutes !== null && (
            <p className="inline-flex items-center gap-2 rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-2 text-sm text-stone-700" data-testid="return-balance">
              <Icon name="clock" className="w-4 h-4 text-brand-600" />
              יתרת השעות שלך: <strong className="tabular-nums">{durationText(balanceMinutes)}</strong>
            </p>
          )}
          <div>
            <Link href="/booking" className="btn btn-primary">
              <Icon name="calendarCheck" className="w-4 h-4" />
              להזמנת קליניקה
            </Link>
          </div>
        </>
      )}

      {(state === "failed" || state === "cancelled") && (
        <>
          <span className="mx-auto w-12 h-12 rounded-full bg-red-50 text-red-600 ring-1 ring-red-100 flex items-center justify-center">
            <Icon name="ban" className="w-6 h-6" />
          </span>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-stone-900">
            {state === "failed" ? "התשלום לא אושר" : "התשלום בוטל"}
          </h2>
          <p className="text-sm sm:text-base text-stone-600">לא בוצע חיוב ולא נוספו שעות לחשבונך. אפשר לחזור לעמוד הרכישה ולנסות שוב.</p>
          <button type="button" className="btn btn-primary" onClick={onBackToPurchase}>
            חזרה לעמוד הרכישה
          </button>
        </>
      )}

      {(state === "mismatch" || state === "review") && (
        <>
          <span className="mx-auto w-12 h-12 rounded-full bg-bronze-50 text-bronze-600 ring-1 ring-bronze-200 flex items-center justify-center">
            <Icon name="info" className="w-6 h-6" />
          </span>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-stone-900">התשלום הועבר לבדיקה</h2>
          <p className="text-sm sm:text-base text-stone-600">
            {state === "mismatch"
              ? "סכום התשלום אינו תואם לכרטיסייה ולכן היא לא הופעלה אוטומטית. ההנהלה קיבלה הודעה ותיצור קשר."
              : "התשלום דורש בדיקה של ההנהלה, ולכן הכרטיסייה לא הופעלה אוטומטית. ההנהלה קיבלה הודעה ותיצור קשר."}{" "}
            אין לבצע תשלום נוסף.
          </p>
        </>
      )}

      {state === "not-found" && (
        <>
          <h2 className="font-display text-xl font-bold text-stone-900">לא נמצאה רכישה להצגה</h2>
          <p className="text-sm text-stone-600">ייתכן שהקישור אינו תקין או שהרכישה שייכת לחשבון אחר.</p>
          <button type="button" className="btn btn-secondary" onClick={onBackToPurchase}>
            לעמוד הרכישה
          </button>
        </>
      )}
    </section>
  );
}
