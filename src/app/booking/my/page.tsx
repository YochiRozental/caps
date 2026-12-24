"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ROOM_LABELS } from "@/lib/rooms";
import { api, durationText, usePaymentsGate } from "@/lib/payments/client";
import {
  Alert,
  EmptyState,
  Icon,
  Loading,
  PageHeader,
  RoomTile,
  RoomVisual,
  SectionTitle,
} from "@/components/ui";
import type { RoomKey } from "@/generated/prisma/client";

type Appointment = {
  id: string;
  startTime: string;
  endTime: string;
  status: "CONFIRMED" | "CANCELLED";
  notes: string | null;
  room: { key: RoomKey; name: string };
};

export default function MyAppointmentsPage() {
  const paymentsGate = usePaymentsGate();
  const [notice, setNotice] = useState<string | null>(null);
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);

  function load() {
    setNow(Date.now());
    fetch("/api/appointments")
      .then((res) => res.json())
      .then((data) => setAppointments(Array.isArray(data) ? data : []));
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- snapshot "now" once on mount to classify upcoming/past appointments
    load();
  }, []);

  async function handleCancel(id: string) {
    setCancellingId(id);
    setError(null);
    setNotice(null);
    try {
      if (paymentsGate.enabled) {
        // זרימת התשלום פעילה: הביטול עובר דרך המסלול שמטפל בהחזר כספי ובהחזרת דקות לפי כלל 24 השעות
        const r = await api<{
          outcome?: string;
          minutesRestored?: number;
          creditedMinutes?: number;
        }>(`/api/payments/bookings/${id}/cancel`, { body: {} });
        if (!r.ok) {
          setError(r.data.error ?? "שגיאה בביטול ההזמנה");
          return;
        }
        const d = r.data;
        const parts: string[] = [];
        if (d.outcome === "REFUNDED") parts.push("התשלום בכסף הוחזר.");
        if (d.minutesRestored)
          parts.push(`${durationText(d.minutesRestored)} הוחזרו ליתרה.`);
        if (d.creditedMinutes)
          parts.push(
            `${durationText(d.creditedMinutes)} הומרו לזיכוי תקף 30 יום (החבילה המקורית פגה).`,
          );
        if (d.outcome === "CANCELLED_NO_REFUND")
          parts.push(
            "הביטול בוצע פחות מ-24 שעות לפני ההתחלה, ולכן אין החזר אוטומטי. ניתן לפנות למנהל בבקשת חריג.",
          );
        if (d.outcome === "CANCELLED_REFUND_PENDING")
          parts.push("ההחזר הכספי בטיפול.");
        setNotice(["ההזמנה בוטלה.", ...parts].join(" "));
        load();
        return;
      }
      const res = await fetch(`/api/appointments/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "שגיאה בביטול ההזמנה");
        return;
      }
      load();
    } finally {
      setCancellingId(null);
    }
  }

  const upcoming = appointments?.filter(
    (a) =>
      a.status === "CONFIRMED" && new Date(a.endTime).getTime() >= (now ?? 0),
  );
  const past = appointments?.filter(
    (a) =>
      a.status === "CANCELLED" || new Date(a.endTime).getTime() < (now ?? 0),
  );

  const timeRange = (a: Appointment) => (
    <span dir="ltr">
      {new Date(a.startTime).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })} –{" "}
      {new Date(a.endTime).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}
    </span>
  );
  const duration = (a: Appointment) => durationText((Date.parse(a.endTime) - Date.parse(a.startTime)) / 60000);

  return (
    <div className="w-full">
      <PageHeader
        eyebrow="האזור האישי"
        title="לוחות הזמנים שלי"
        subtitle="רשימת ההזמנות הקרובות והעבר שלך"
        actions={
          <Link href="/booking" className="btn btn-primary">
            <Icon name="plus" className="w-4 h-4" />
            הזמנת קליניקה
          </Link>
        }
      />

      {error && (
        <div className="mb-4">
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}

      {appointments === null ? (
        <Loading />
      ) : (
        <>
          <section className="mb-10">
            <SectionTitle>הזמנות קרובות</SectionTitle>
            {upcoming && upcoming.length > 0 ? (
              <ul className="space-y-3">
                {upcoming.map((a) => (
                  <li
                    key={a.id}
                    className="card card-hover p-3 sm:p-4 flex flex-wrap items-center gap-4"
                  >
                    <RoomVisual
                      roomKey={a.room.key}
                      className="w-24 h-20 sm:w-28 sm:h-20 rounded-2xl shrink-0 ring-1 ring-cream-200"
                    />
                    <div className="flex-1 min-w-40">
                      <p className="font-display text-lg font-bold text-stone-900">
                        {ROOM_LABELS[a.room.key]}
                      </p>
                      <p className="text-sm text-stone-500 tabular-nums mt-0.5">
                        {new Date(a.startTime).toLocaleDateString("he-IL")}
                        {" · "}
                        {timeRange(a)}
                        {" · "}
                        {duration(a)}
                      </p>
                      {a.notes && (
                        <p className="text-sm text-stone-400 mt-1">{a.notes}</p>
                      )}
                    </div>
                    <span className="badge bg-brand-50 text-brand-700 ring-1 ring-brand-100">
                      קרוב
                    </span>
                    <button
                      onClick={() => handleCancel(a.id)}
                      disabled={cancellingId === a.id}
                      className="btn btn-danger btn-sm"
                    >
                      {cancellingId === a.id ? "מבטל..." : "ביטול"}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState>אין הזמנות קרובות</EmptyState>
            )}
          </section>

          {past && past.length > 0 && (
            <section>
              <SectionTitle>היסטוריה</SectionTitle>
              <ul className="card divide-y divide-cream-100 overflow-hidden">
                {past.map((a) => (
                  <li
                    key={a.id}
                    className="px-4 sm:px-5 py-3 text-sm flex items-center gap-3"
                  >
                    <RoomTile
                      roomKey={a.room.key}
                      className="w-9 h-9 opacity-70 [&>svg]:w-4 [&>svg]:h-4"
                    />
                    <span className="flex-1 text-stone-600 tabular-nums">
                      <span className="font-semibold text-stone-700">
                        {ROOM_LABELS[a.room.key]}
                      </span>{" "}
                      · {new Date(a.startTime).toLocaleDateString("he-IL")}{" "}
                      {timeRange(a)} · {duration(a)}
                    </span>
                    <span
                      className={`badge ${
                        a.status === "CANCELLED"
                          ? "bg-red-50 text-red-600"
                          : "bg-cream-100 text-stone-500"
                      }`}
                    >
                      {a.status === "CANCELLED" ? "בוטל" : "הסתיים"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
