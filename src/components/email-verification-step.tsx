"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui";

const RESEND_SECONDS = 60;

type Props = {
  /** הכתובת שאליה נשלח הקוד */
  email: string;
  /** נקרא אחרי אימות מוצלח (למשל: התחברות אוטומטית) */
  onVerified: () => void | Promise<void>;
  /**
   * הרשמה: חזרה לטופס כדי לתקן את הכתובת (הפרטים נשמרים בטופס, וההרשמה מחדש מחליפה את הממתינה).
   * התחברות: אם ניתנה password, ניתן לתקן את הכתובת במקום (נדרשת הסיסמה, והכתובת מוחלפת רק אחרי אימות הכתובת החדשה).
   */
  onBack?: () => void;
  /** התחברות: הסיסמה שהוזנה זה עתה (מוחזקת בזיכרון בלבד) לצורך תיקון כתובת והתחברות אוטומטית */
  password?: string;
  /** נקרא כשהכתובת תוקנה (התחברות) */
  onEmailChanged?: (email: string) => void;
  /** הודעה מסבירה בראש המסך */
  intro?: string;
  /** שולח קוד אוטומטית בפתיחת המסך (משתמש מחובר שטרם קיבל קוד). המתנה בשרת מונעת כפילות */
  autoSend?: boolean;
};

/**
 * מסך אימות כתובת מייל בקוד בן 6 ספרות: הזנה, שליחה חוזרת (אחרי 60 שניות) ותיקון כתובת. משותף להרשמה, להתחברות (לקוח ותיק)
 * ולמשתמש מחובר שכתובתו טרם אומתה. כל ההגנות (תוקף, ניסיונות, הגבלות) נאכפות בשרת; כאן רק חוויית השימוש.
 */
export function EmailVerificationStep({ email, onVerified, onBack, password, onEmailChanged, intro, autoSend }: Props) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(RESEND_SECONDS);
  const [editing, setEditing] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (seconds <= 0) return;
    const t = window.setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [seconds]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!autoSend) return;
    void (async () => {
      try {
        const res = await fetch("/api/email-verification/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
        const data = (await res.json().catch(() => ({}))) as { error?: string; retryAfterSeconds?: number };
        if (!res.ok) setError(data.error ?? "לא ניתן לשלוח קוד כרגע");
        else setSeconds(Math.max(data.retryAfterSeconds ?? RESEND_SECONDS, 1));
      } catch {
        setError("שגיאה בלתי צפויה, נסו שוב");
      }
    })();
  }, [autoSend, email]);

  async function post(url: string, body: Record<string, unknown>) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; retryAfterSeconds?: number; email?: string };
    return { ok: res.ok, status: res.status, data };
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (code.length !== 6) {
      setError("יש להזין קוד בן 6 ספרות");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const r = await post("/api/email-verification/verify", { email, code });
      if (!r.ok) {
        setError(r.data.error ?? "האימות נכשל. נסו שוב.");
        setCode("");
        inputRef.current?.focus();
        setBusy(false);
        return;
      }
      await onVerified();
    } catch {
      setError("שגיאה בלתי צפויה, נסו שוב");
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const r = await post("/api/email-verification/send", { email });
      if (!r.ok) {
        setError(r.data.error ?? "לא ניתן לשלוח קוד כרגע");
      } else {
        setNotice("אם הכתובת מחכה לאימות, נשלח אליה קוד חדש. הקוד הקודם בוטל.");
        setSeconds(Math.max(r.data.retryAfterSeconds ?? RESEND_SECONDS, 1));
      }
    } catch {
      setError("שגיאה בלתי צפויה, נסו שוב");
    }
    setBusy(false);
  }

  async function changeEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return;
    setError(null);
    setBusy(true);
    try {
      const r = await post("/api/email-verification/change-email", { email, newEmail, password });
      if (!r.ok) {
        setError(r.data.error ?? "לא ניתן לשנות את הכתובת");
      } else {
        setEditing(false);
        setNotice("שלחנו קוד לכתובת החדשה.");
        setSeconds(Math.max(r.data.retryAfterSeconds ?? RESEND_SECONDS, 1));
        onEmailChanged?.(r.data.email ?? newEmail);
      }
    } catch {
      setError("שגיאה בלתי צפויה, נסו שוב");
    }
    setBusy(false);
  }

  return (
    <div className="space-y-5">
      <p className="text-stone-700 leading-relaxed">
        {intro ?? "כדי להשלים את התהליך יש לאמת את כתובת המייל."} שלחנו קוד בן 6 ספרות אל{" "}
        <span dir="ltr" className="font-semibold">
          {email}
        </span>
        . הקוד תקף ל-10 דקות. לא הגיע? כדאי לבדוק גם בתיקיית הספאם.
      </p>

      <form onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <label htmlFor="verify-code" className="field-label">
            קוד אימות
          </label>
          <input
            id="verify-code"
            ref={inputRef}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            dir="ltr"
            aria-describedby={error ? "verify-error" : undefined}
            className="field text-center text-2xl tracking-[0.5em]"
            placeholder="······"
          />
        </div>

        <div aria-live="polite">
          {error && (
            <div id="verify-error">
              <Alert tone="error">{error}</Alert>
            </div>
          )}
          {notice && !error && <Alert tone="success">{notice}</Alert>}
        </div>

        <button type="submit" disabled={busy || code.length !== 6} className="btn btn-primary w-full py-3!">
          {busy ? "בודק..." : "אימות"}
        </button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <button type="button" onClick={resend} disabled={busy || seconds > 0} className="text-brand-700 font-semibold hover:underline disabled:text-stone-400 disabled:no-underline">
          {seconds > 0 ? `שליחה חוזרת בעוד ${seconds} שניות` : "שליחת קוד חדש"}
        </button>
        {onBack && (
          <button type="button" onClick={onBack} className="text-brand-700 font-semibold hover:underline">
            הכתובת שגויה? חזרה לתיקון
          </button>
        )}
        {!onBack && password && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="text-brand-700 font-semibold hover:underline">
            הכתובת שגויה? תיקון כתובת
          </button>
        )}
      </div>

      {editing && (
        <form onSubmit={changeEmail} className="space-y-3 border-t border-stone-200 pt-4">
          <label htmlFor="verify-new-email" className="field-label">
            כתובת מייל חדשה
          </label>
          <input id="verify-new-email" type="email" required dir="ltr" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} className="field text-right" autoComplete="email" />
          <div className="flex gap-3">
            <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
              שליחת קוד לכתובת החדשה
            </button>
            <button type="button" onClick={() => setEditing(false)} className="btn btn-secondary btn-sm">
              ביטול
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
