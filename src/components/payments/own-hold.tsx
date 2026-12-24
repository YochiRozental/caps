"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Alert, Icon } from "@/components/ui";
import { api, formatCountdown, timeText, useHoldCountdown, useSingleFlight } from "@/lib/payments/client";
import { renderMessage } from "@/lib/booking-messages";
import { ROOM_LABELS } from "@/lib/rooms";
import type { RoomKey } from "@/generated/prisma/client";

export interface OwnHold {
  appointmentId: string;
  room: RoomKey;
  startTime: string;
  endTime: string;
  holdExpiresAt: string;
  serverNow: string;
  /** נפתח תשלום: השמירה לא מוחלפת במועד אחר בלי ביטול מפורש */
  paymentOpen: boolean;
}

/**
 * השמירה הזמנית הפעילה של המשתמש, לפי השרת. נטענת בכניסה, בחזרה לחלון (למשל מדף התשלום) ובפקיעה.
 * version עולה בכל טעינה שבה השמירה השתנתה, כדי שמסך ההזמנה ירענן את התפוסה.
 */
export function useOwnHold(enabled: boolean) {
  const [state, setState] = useState<{ hold: OwnHold | null; version: number }>({ hold: null, version: 0 });

  const reload = useCallback(async () => {
    const res = await api<{ hold: OwnHold | null }>("/api/payments/holds");
    // בכשל רשת נשארים עם הידוע; תשובה שאינה הצלחה (לא מחובר, לא מאושר) = אין שמירה להציג
    if (res.status === 0) return;
    const hold = res.ok ? ((res.data as { hold?: OwnHold | null }).hold ?? null) : null;
    setState((current) => ({
      hold,
      version: current.hold?.appointmentId === hold?.appointmentId ? current.version : current.version + 1,
    }));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינה ראשונית של מצב השמירה מהשרת
    void reload();
    const onReturn = () => {
      if (document.visibilityState === "visible") void reload();
    };
    window.addEventListener("pageshow", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("pageshow", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [enabled, reload]);

  return { hold: state.hold, version: state.version, reload };
}

export function OwnHoldCard({ hold, onChange }: { hold: OwnHold; onChange: () => void }) {
  const remainingMs = useHoldCountdown(hold.holdExpiresAt, hold.serverNow, onChange);
  const action = useSingleFlight();
  const [error, setError] = useState<string | null>(null);

  const release = () =>
    action.run(async () => {
      setError(null);
      const res = await api(`/api/payments/bookings/${hold.appointmentId}/cancel`, { body: {} });
      if (!res.ok) setError(res.data.error ?? renderMessage("GENERIC_ERROR"));
      onChange();
    });

  return (
    <section className="card p-5 sm:p-6 mb-6 ring-2 ring-brand-600/20" data-testid="own-hold">
      <div className="flex items-center justify-between gap-4" role="timer" aria-live="off">
        <span className="flex items-center gap-2 font-display font-bold text-brand-800">
          <Icon name="hourglass" className="w-5 h-5" />
          {renderMessage("HOLD_RESERVED")}
        </span>
        <span className="font-display text-2xl font-bold tabular-nums" dir="ltr">
          {remainingMs === null ? "--:--" : formatCountdown(remainingMs)}
        </span>
      </div>
      <p className="mt-2 text-sm text-stone-600">
        {ROOM_LABELS[hold.room]} ·{" "}
        {new Date(hold.startTime).toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "numeric" })} ·{" "}
        <span dir="ltr">
          {timeText(hold.startTime)}–{timeText(hold.endTime)}
        </span>
      </p>
      <p className="mt-1 text-xs text-stone-500">
        {hold.paymentOpen
          ? "נפתח תשלום להזמנה הזו. כדי להזמין מועד או משך אחר יש לבטל את השמירה."
          : "אפשר לבדוק מועדים אחרים, השמירה נשארת. היא תוחלף רק אם תמשיכו להזמנה של מועד או משך אחר."}
      </p>
      {error && (
        <div className="mt-3">
          <Alert variant="soft" tone="error">
            {error}
          </Alert>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <Link href={`/booking/checkout/${hold.appointmentId}`} className="btn btn-primary btn-sm">
          להשלמת ההזמנה
        </Link>
        <button type="button" className="btn btn-ghost btn-sm" disabled={action.busy} onClick={() => void release()}>
          ביטול ושחרור
        </button>
      </div>
    </section>
  );
}
