"use client";

import { PasswordInput } from "@/components/password-input";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Alert, AuthShell } from "@/components/ui";

export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  // הטוקן נמצא ב-fragment (#token=...) כדי שלא יישלח לשרת או בכותרת Referer. מוסרים אותו מהכתובת מיד אחרי הקריאה
  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- קריאה חד-פעמית מהכתובת בדפדפן בלבד
    setToken(value);
    setReady(true);
    if (value) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirm) {
      setError("הסיסמאות אינן תואמות");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/password-reset/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? "שגיאה באיפוס הסיסמה");
        if (data?.code === "invalid_token") setToken(null);
        return;
      }
      setDone(true);
    } catch {
      setError("אירעה שגיאת רשת. נסו שוב בעוד רגע.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell title="בחירת סיסמה חדשה" subtitle="בחרו סיסמה חדשה לחשבון שלכם.">
      {!ready ? null : done ? (
        <div className="space-y-5">
          <Alert tone="success">הסיסמה הוחלפה בהצלחה. ניתן להתחבר עם הסיסמה החדשה.</Alert>
          <Link href="/login" className="btn btn-primary w-full py-3! text-center">
            להתחברות
          </Link>
        </div>
      ) : !token ? (
        <div className="space-y-5">
          <Alert tone="error">הקישור אינו תקף או שפג תוקפו. ניתן לבקש קישור חדש.</Alert>
          <Link href="/forgot-password" className="btn btn-primary w-full py-3! text-center">
            בקשת קישור חדש
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label htmlFor="rp-new" className="field-label">סיסמה חדשה</label>
            <PasswordInput
              id="rp-new"
              required
              dir="ltr"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="field"
            />
          </div>
          <div>
            <label htmlFor="rp-confirm" className="field-label">אימות סיסמה חדשה</label>
            <PasswordInput
              id="rp-confirm"
              required
              dir="ltr"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="field"
            />
          </div>

          {error && <Alert tone="error">{error}</Alert>}

          <button type="submit" disabled={loading} className="btn btn-primary w-full py-3!">
            {loading ? "שומר..." : "שמירת סיסמה חדשה"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
