"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui";
import { PrivacyCollectionNotice } from "@/components/legal/legal-text";
import { LEGAL_NOTICES } from "@/content/legal/notices";
import { CANCEL_TRANSACTION_TYPES } from "@/lib/cancel-request";

type Receipt = { reference: string; receivedAt: string };

/** טופס "ביטול עסקה": פתוח גם ללא התחברות. שולח את הבקשה להנהלה ומציג מספר פנייה ומועד מסירה */
export function CancelRequestForm({ defaults }: { defaults: { name: string; phone: string; email: string } }) {
  const [form, setForm] = useState({ ...defaults, transactionType: "", details: "", reason: "", website: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  // מניעת שליחה כפולה ורגע פתיחת הטופס (הגנה מפני שליחה אוטומטית)
  const sendingRef = useRef(false);
  const startedAtRef = useRef(0);
  useEffect(() => {
    startedAtRef.current = Date.now();
  }, []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sendingRef.current) return;
    sendingRef.current = true;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/cancel-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, startedAt: startedAtRef.current }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error ?? "שליחת הבקשה נכשלה. ניתן למסור את הודעת הביטול בטלפון, בוואטסאפ או בדוא\"ל.");
      // מספר פנייה ומועד מסירה מוצגים רק אחרי שהשרת אישר שהבקשה נשלחה
      else if (data.reference && data.receivedAt) setReceipt({ reference: data.reference, receivedAt: data.receivedAt });
      else setError("שליחת הבקשה נכשלה. ניתן למסור את הודעת הביטול בטלפון, בוואטסאפ או בדוא\"ל.");
    } catch {
      setError("שליחת הבקשה נכשלה. ניתן למסור את הודעת הביטול בטלפון, בוואטסאפ או בדוא\"ל.");
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  }

  if (receipt) {
    return (
      <div className="space-y-3" data-testid="cancel-receipt">
        <Alert tone="success">{LEGAL_NOTICES.cancellationReceived}</Alert>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-stone-500">מספר פנייה</dt>
          <dd className="font-semibold text-stone-900 tabular-nums" dir="ltr">
            {receipt.reference}
          </dd>
          <dt className="text-stone-500">מועד המסירה</dt>
          <dd className="font-semibold text-stone-900 tabular-nums">
            {new Date(receipt.receivedAt).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })}
          </dd>
        </dl>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" data-testid="cancel-request-form">
      <div className="grid sm:grid-cols-2 gap-5">
        <div>
          <label htmlFor="cr-name" className="field-label">שם מלא *</label>
          <input id="cr-name" required minLength={2} maxLength={80} autoComplete="name" value={form.name} onChange={set("name")} className="field" />
        </div>
        <div>
          <label htmlFor="cr-phone" className="field-label">טלפון *</label>
          <input id="cr-phone" required type="tel" dir="ltr" maxLength={30} autoComplete="tel" value={form.phone} onChange={set("phone")} className="field text-right" />
        </div>
      </div>
      <div className="grid sm:grid-cols-2 gap-5">
        <div>
          <label htmlFor="cr-email" className="field-label">אימייל</label>
          <input id="cr-email" type="email" dir="ltr" maxLength={120} autoComplete="email" value={form.email} onChange={set("email")} className="field text-right" />
        </div>
        <div>
          <label htmlFor="cr-type" className="field-label">סוג העסקה *</label>
          <select id="cr-type" required value={form.transactionType} onChange={set("transactionType")} className="field">
            <option value="" disabled>
              בחירה
            </option>
            {CANCEL_TRANSACTION_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="cr-details" className="field-label">פרטי העסקה *</label>
        <textarea
          id="cr-details"
          required
          minLength={3}
          maxLength={1000}
          rows={3}
          value={form.details}
          onChange={set("details")}
          className="field"
          aria-describedby="cr-details-hint"
        />
        <p id="cr-details-hint" className="text-xs text-stone-400 mt-1.5">
          למשל: מספר ההזמנה, מועד ההזמנה, החדר או הכרטיסייה שנרכשה
        </p>
      </div>
      <div>
        <label htmlFor="cr-reason" className="field-label">
          הערות <span className="font-normal text-stone-400">(לא חובה)</span>
        </label>
        <textarea id="cr-reason" maxLength={1000} rows={2} value={form.reason} onChange={set("reason")} className="field" />
      </div>
      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={form.website} onChange={set("website")} />

      <PrivacyCollectionNotice variant="cancellation" />
      {error && <Alert tone="error">{error}</Alert>}

      <button type="submit" disabled={busy} className="btn btn-primary w-full sm:w-auto">
        {busy ? "שולח..." : "שליחת בקשת ביטול"}
      </button>
    </form>
  );
}
