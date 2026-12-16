"use client";

import { useState } from "react";
import Link from "next/link";

type Found = { id: string; name: string; phone: string | null; status: string; incomplete: boolean } | null;

const STATUS: Record<string, string> = { PENDING: "ממתין לאישור", APPROVED: "מאושר", BLOCKED: "חסום" };

/** איתור לפי מספר זהות, בנפרד מהחיפוש הכללי: נשלח בגוף הבקשה ומוצא גם הרשמות שלא הושלמו */
export function IdSearch() {
  const [idNumber, setIdNumber] = useState("");
  const [result, setResult] = useState<{ user: Found } | { error: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await fetch("/api/admin/users/search-id", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idNumber }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setResult(res?.ok && data ? { user: data.user } : { error: data?.error ?? "אירעה תקלה בחיפוש" });
    setBusy(false);
  }

  return (
    <form onSubmit={search} className="mb-3 flex flex-wrap items-center gap-2 text-sm">
      <input
        value={idNumber}
        onChange={(e) => {
          setIdNumber(e.target.value);
          setResult(null);
        }}
        inputMode="numeric"
        autoComplete="off"
        dir="ltr"
        maxLength={9}
        placeholder="מספר זהות"
        aria-label="חיפוש לפי מספר זהות"
        className="field max-w-48"
      />
      <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !idNumber.trim()}>
        חיפוש לפי זהות
      </button>
      <span role="status">
        {result && "error" in result && <span className="text-red-700">{result.error}</span>}
        {result && "user" in result && !result.user && "לא נמצא חשבון עם מספר הזהות הזה"}
        {result && "user" in result && result.user && (
          <>
            <Link href={`/admin/users/${result.user.id}`} className="underline">
              {result.user.name}
            </Link>
            {result.user.phone ? ` · ${result.user.phone}` : ""} · {result.user.incomplete ? "הרשמה שלא הושלמה" : (STATUS[result.user.status] ?? result.user.status)}
          </>
        )}
      </span>
    </form>
  );
}
