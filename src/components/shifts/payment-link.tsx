"use client";

import { useState } from "react";

/** קישור התשלום ב-Grow לשליחה ללקוח (וואטסאפ, אימייל): העתקה או פתיחה. אינו מסמן דבר כשולם */
export function PaymentLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-2" data-testid="payment-link">
      <p className="field-label">קישור תשלום לשליחה ללקוח</p>
      <input className="field text-xs" dir="ltr" readOnly value={url} aria-label="קישור תשלום ללקוח" onFocus={(e) => e.currentTarget.select()} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary btn-sm" onClick={copy}>
          {copied ? "הקישור הועתק" : "העתקת הקישור"}
        </button>
        <a className="btn btn-secondary btn-sm" href={url} target="_blank" rel="noopener noreferrer">
          פתיחת דף התשלום
        </a>
      </div>
    </div>
  );
}
