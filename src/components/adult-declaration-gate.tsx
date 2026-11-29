"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui";

/** הצהרת 18+ קצרה לפני פעולה חדשה (רכישה/הזמנה), למשתמש ותיק שטרם הצהיר. אחרי האישור הדף מתרענן והפעולה ממשיכה */
export function AdultDeclarationGate() {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/profile/adult-declaration", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ adultDeclaration: true }) });
      if (!res.ok) {
        setError((await res.json().catch(() => null))?.error ?? "שמירת ההצהרה נכשלה, נסו שוב");
        setBusy(false);
        return;
      }
      router.refresh();
    } catch {
      setError("שגיאה בלתי צפויה, נסו שוב");
      setBusy(false);
    }
  }

  return (
    <div className="card p-5 mb-6 space-y-3" data-testid="adult-declaration-gate">
      <p className="font-semibold text-stone-900">לפני רכישה או הזמנה חדשה</p>
      <label className="flex items-start gap-2 text-sm text-stone-700">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-1" />
        <span>אני מצהיר/ה שאני בן/בת 18 ומעלה</span>
      </label>
      {error && <Alert tone="error">{error}</Alert>}
      <button type="button" className="btn btn-primary" disabled={!checked || busy} onClick={submit}>
        {busy ? "שומר..." : "אישור והמשך"}
      </button>
    </div>
  );
}
