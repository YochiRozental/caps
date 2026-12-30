"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loading, PageHeader } from "@/components/ui";
import { RecordingPlayer } from "@/components/recording-player";
import { DuplicateDetails, type MatchedUser } from "./duplicate-details";

type Inquiry = {
  id: string;
  reference: string;
  kind: string;
  status: "OPEN" | "DONE";
  callerPhone: string | null;
  callbackPhone: string | null;
  detail: string | null;
  recordingPath: string | null;
  secondRecordingPath: string | null;
  nameRecordingPath: string | null;
  phoneMatchUserId: string | null;
  idMatchUserId: string | null;
  createdAt: string;
  user: { id: string; name: string; phone: string | null } | null;
};

type Data = {
  inquiries: Inquiry[];
  incomplete: { id: string; name: string; phone: string | null; createdAt: string }[];
  recordingsAvailable: boolean;
  matched: MatchedUser[];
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
  const [data, setData] = useState<Data | null>(null);
  const rows = data?.inquiries ?? null;
  const [error, setError] = useState(false);

  function load() {
    fetch("/api/admin/inquiries")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("load"))))
      .then(setData)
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
      {data && data.incomplete.length > 0 && (
        <section className="card p-5 mb-6">
          <h2 className="font-semibold text-stone-900 mb-2">הרשמות שלא הושלמו</h2>
          <ul className="flex flex-col gap-1 text-sm">
            {data.incomplete.map((user) => (
              <li key={user.id}>
                <Link href={`/admin/users/${user.id}`} className="underline">
                  {user.name}
                </Link>{" "}
                · {user.phone ?? "בלי טלפון"} · {when(user.createdAt)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="text-stone-500">אין פניות.</p>
      ) : (
        <ul className="grid gap-3">
          {rows.map((row) => (
            <li key={row.id} className="card p-5 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-stone-900">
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
              {row.kind === "EXISTING_ID" && data && <DuplicateDetails row={row} matched={data.matched} recordingsAvailable={data.recordingsAvailable} />}
              {row.nameRecordingPath && data?.recordingsAvailable && <RecordingPlayer inquiryId={row.id} part="name" label="הקלטת השם" />}
              {row.kind !== "EXISTING_ID" && row.recordingPath && data?.recordingsAvailable && <RecordingPlayer inquiryId={row.id} label="הקלטת הפנייה" />}
              {row.kind !== "EXISTING_ID" && row.recordingPath && !data?.recordingsAvailable && (
                <p className="text-sm text-stone-500">
                  להאזנה כאן חסר חיבור לימות המשיח. הקובץ בימות: <span dir="ltr">{row.recordingPath}</span>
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
