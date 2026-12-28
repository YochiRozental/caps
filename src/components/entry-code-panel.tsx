"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Icon } from "@/components/ui";
import { api, useSingleFlight } from "@/lib/payments/client";

export type EntryCodeOrder = { kind: "BOOKING"; appointmentId: string } | { kind: "SHIFT"; shiftId?: string; paymentId?: string };

type Delivery = { grantId: string; token: string };

/** כפתור השליחה למייל. האסימון חי בזיכרון המסך בלבד: אחרי רענון או יציאה הוא אבד */
function SendButton({ delivery, label }: { delivery: Delivery; label: string }) {
  const [result, setResult] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { busy, run } = useSingleFlight();

  async function send() {
    await run(async () => {
      setResult(null);
      const res = await api("/api/entry-code/email", { body: delivery });
      setResult(res.ok ? { tone: "success", text: "קוד הכניסה נשלח למייל." } : { tone: "error", text: res.data.error ?? "שליחת המייל נכשלה. אפשר לנסות שוב" });
    });
  }

  return (
    <div className="space-y-2">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={send}>
        <Icon name="mail" className="w-4 h-4" />
        {busy ? "שולח..." : label}
      </button>
      {result && <Alert tone={result.tone}>{result.text}</Alert>}
    </div>
  );
}

/**
 * קוד הכניסה במסך האישור הראשוני של המזמין. השרת מוסר אותו פעם אחת בלבד, ולכן רענון או כניסה חוזרת לא יציגו דבר.
 * onEmpty: אין מה להציג (לא הוגדר קוד, כבר נחשף, או שגיאה); ההזמנה עצמה אינה מושפעת.
 */
export function EntryCodePanel({ order, onEmpty }: { order: EntryCodeOrder; onEmpty?: () => void }) {
  const [reveal, setReveal] = useState<{ code: string; email: Delivery | null } | null>(null);
  // בקשה אחת למסך: הרצה כפולה של האפקט לא צורכת את החשיפה פעמיים
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void api<{ reveal: { code: string; email: Delivery | null } | null }>("/api/entry-code/reveal", { body: order }).then((res) => {
      const found = res.ok ? (res.data as { reveal: { code: string; email: Delivery | null } | null }).reveal : null;
      if (found) setReveal(found);
      else onEmpty?.();
    });
  }, [order, onEmpty]);

  if (!reveal) return null;
  return (
    <section className="card p-5 space-y-3 text-center" data-testid="entry-code">
      <p className="font-semibold text-stone-700">קוד הכניסה לקפסולה:</p>
      <p className="font-mono text-3xl font-bold tracking-widest text-brand-800 break-all" dir="ltr">{reveal.code}</p>
      <p className="text-sm text-stone-500">הקוד מוצג כאן פעם אחת בלבד. רשמו אותו לפני שתעזבו את העמוד.</p>
      {reveal.email && <SendButton delivery={reveal.email} label="שליחת קוד הכניסה למייל" />}
    </section>
  );
}

/**
 * אחרי שמנהל השלים הזמנה עבור לקוח: כפתור שליחת הקוד למייל הלקוח (רק אם יש לו מייל והוגדר קוד).
 * onReady(false) = אין כפתור להציג.
 */
export function AdminEntryCodeSend({ order, onReady }: { order: EntryCodeOrder; onReady?: (available: boolean) => void }) {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const asked = useRef(false);
  const ready = useRef(onReady);
  useEffect(() => {
    ready.current = onReady;
  });

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void api<{ delivery: Delivery | null }>("/api/admin/entry-code", { body: order }).then((res) => {
      const found = res.ok ? (res.data as { delivery: Delivery | null }).delivery : null;
      setDelivery(found);
      ready.current?.(!!found);
    });
  }, [order]);

  return delivery ? (
    <div data-testid="admin-entry-code">
      <SendButton delivery={delivery} label="שליחת קוד הכניסה ללקוח במייל" />
    </div>
  ) : null;
}
