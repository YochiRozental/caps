"use client";

import { useState } from "react";
import Link from "next/link";
import { Alert, AuthShell } from "@/components/ui";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [startedAt] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/password-reset/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, website, startedAt }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? "אירעה שגיאה. נסו שוב בעוד רגע.");
        return;
      }
      setSent(true);
    } catch {
      setError("אירעה שגיאת רשת. נסו שוב בעוד רגע.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell title="שכחתי סיסמה" subtitle="הזינו את כתובת האימייל של החשבון ונשלח אליה קישור לבחירת סיסמה חדשה.">
      {sent ? (
        <div className="space-y-5">
          <Alert tone="success">
            אם קיים חשבון עם הכתובת שהוזנה, נשלח אליה קישור לאיפוס הסיסמה. הקישור תקף לשעה. אם המייל לא הגיע, כדאי לבדוק גם בתיקיית הספאם, או לפנות אלינו בטלפון או בדוא&quot;ל ונסייע באיפוס.
          </Alert>
          <Link href="/login" className="btn btn-primary w-full py-3! text-center">
            חזרה להתחברות
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label htmlFor="fp-email" className="field-label">אימייל</label>
            <input
              id="fp-email"
              required
              type="email"
              dir="ltr"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="field text-right"
            />
          </div>
          {/* שדה פיתיון נגד בוטים: מוסתר ממשתמשים אמיתיים */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
            <label>
              אתר
              <input type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </label>
          </div>

          {error && <Alert tone="error">{error}</Alert>}

          <button type="submit" disabled={loading} className="btn btn-primary w-full py-3!">
            {loading ? "שולח..." : "שליחת קישור לאיפוס"}
          </button>
          <p className="text-sm text-stone-500 text-center">
            נזכרתם?{" "}
            <Link href="/login" className="text-brand-700 font-semibold hover:underline">
              חזרה להתחברות
            </Link>
          </p>
        </form>
      )}
    </AuthShell>
  );
}
