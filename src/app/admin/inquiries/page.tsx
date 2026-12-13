"use client";

import { useEffect, useState } from "react";
import { Loading, PageHeader } from "@/components/ui";

type Inquiry = {
  id: string;
  reference: string;
  kind: string;
  status: "OPEN" | "DONE";
  callerPhone: string | null;
  callbackPhone: string | null;
  detail: string | null;
  recordingPath: string | null;
  createdAt: string;
  user: { id: string; name: string; phone: string | null } | null;
};

const KINDS: Record<string, string> = {
  MESSAGE: "הודעה",
  CANCEL_TRANSACTION: "בקשת ביטול עסקה",
  PASSWORD_RESET: "איפוס סיסמה",
  EXISTING_ID: "הרשמה עם זהות או טלפון קיימים",
  BLOCKED_CANCEL: "בקשת ביטול של חשבון חסום",
  REGISTRATION_NAME: "השלמת שם בהרשמה",
};

const when = (iso: string) => new Date(iso).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });

export default function AdminInquiriesPage() {
  const [rows, setRows] = useState<Inquiry[] | null>(null);
  const [error, setError] = useState(false);

  function load() {
    fetch("/api/admin/inquiries")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("load"))))
      .then(setRows)
      .catch(() => setError(true));
  }

  useEffect(load, []);

  async function setStatus(id: string, status: "OPEN" | "DONE") {
    const res = await fetch(`/api/admin/inquiries/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    setError(!res.ok);
    load();
  }

  return (
    <div>
      <PageHeader eyebrow="הקו הטלפוני" title="פניות מהקו" subtitle="הודעות ובקשות שהושארו בטלפון" />
      {error && <p role="alert" className="text-sm text-red-600 mb-4">אירעה תקלה. יש לרענן את העמוד.</p>}
      {rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="text-stone-500">אין פניות.</p>
      ) : (
        <ul className="grid gap-3">
          {rows.map((row) => (
            <li key={row.id} className="card p-5 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-stone-900">
                  {KINDS[row.kind] ?? row.kind} <span className="text-sm text-stone-500">({row.reference})</span>
                </p>
                <span className={`badge ${row.status === "OPEN" ? "bg-gold-100 text-gold-600" : "bg-brand-50 text-brand-700"}`}>
                  {row.status === "OPEN" ? "פתוחה" : "טופלה"}
                </span>
              </div>
              <p className="text-sm text-stone-600">
                {when(row.createdAt)}
                {row.user ? ` · ${row.user.name}` : ""}
                {row.callbackPhone || row.callerPhone ? ` · לחזרה: ${row.callbackPhone ?? row.callerPhone}` : ""}
              </p>
              {row.detail && <p className="text-sm text-stone-700">{row.detail}</p>}
              {row.recordingPath && (
                <p className="text-sm text-stone-500">
                  הקלטה בימות המשיח: <span dir="ltr">{row.recordingPath}</span>
                </p>
              )}
              <button type="button" className="btn btn-primary self-start" onClick={() => setStatus(row.id, row.status === "OPEN" ? "DONE" : "OPEN")}>
                {row.status === "OPEN" ? "סימון כטופלה" : "פתיחה מחדש"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
