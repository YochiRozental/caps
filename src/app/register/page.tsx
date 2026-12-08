"use client";

import { PasswordInput } from "@/components/password-input";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { Alert, AuthShell } from "@/components/ui";
import { GoogleButton } from "@/components/google-button";
import { googleErrorMessage } from "@/lib/google-errors";
import { safeInternalPath } from "@/lib/safe-path";
import { EmailVerificationStep } from "@/components/email-verification-step";
import { LegalNoticeText, PrivacyCollectionNotice } from "@/components/legal/legal-text";

const EMPTY_FORM = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  idNumber: "",
  password: "",
  adultDeclaration: false,
};

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = searchParams.get("callbackUrl");
  const [urlErrorDismissed, setUrlErrorDismissed] = useState(false);
  // שגיאה מהכתובת (?error=) שייכת לניסיון קודם — מוסתרת מרגע שליחת הטופס
  const googleError = urlErrorDismissed ? null : googleErrorMessage(searchParams.get("error"));
  const [form, setForm] = useState(EMPTY_FORM);
  // אישור התקנון ומדיניות הפרטיות: חובה, נאכף ונשמר בשרת
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // אחרי ההרשמה: מסך אימות הקוד. הסיסמה נשארת בזיכרון הדף בלבד, כדי להתחבר אוטומטית אחרי האימות
  const [verifyEmail, setVerifyEmail] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setUrlErrorDismissed(true);
    setLoading(true);

    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, termsAccepted }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? "שגיאה בהרשמה");
        setLoading(false);
        return;
      }

      // אין כניסה לפני אימות המייל: ממשיכים למסך הקוד. ההרשמה נוצרת רק אחרי שהקוד נשלח בהצלחה
      setVerifyEmail(form.email.trim());
      setLoading(false);
    } catch {
      setError("שגיאה בלתי צפויה, נסה שוב");
      setLoading(false);
    }
  }

  async function afterVerified() {
    try {
      const signInResult = await signIn("credentials", {
        email: form.email,
        password: form.password,
        redirect: false,
        redirectTo: safeInternalPath(callbackUrl, "/account-status"),
      });

      if (signInResult?.error) {
        router.push("/login");
        return;
      }

      // מגיעים מתהליך הזמנה — חוזרים אליו; אחרת למסך הסטטוס
      router.push(safeInternalPath(callbackUrl, "/account-status"));
      router.refresh();
    } catch {
      router.push("/login");
    }
  }

  if (verifyEmail) {
    return (
      <AuthShell title="אימות כתובת המייל" subtitle="עוד צעד אחד ואפשר להמשיך">
        <EmailVerificationStep email={verifyEmail} onVerified={afterVerified} onBack={() => setVerifyEmail(null)} intro="ההרשמה נקלטה." />
      </AuthShell>
    );
  }

  return (
    <AuthShell title="הרשמה למערכת" subtitle="שדות המסומנים בכוכבית (*) הם שדות חובה">
      {googleError && (
        <div className="mb-5">
          <Alert tone="error">{googleError}</Alert>
        </div>
      )}
      <GoogleButton
        label="הרשמה עם Google"
        callbackUrl={`/complete-profile?next=${encodeURIComponent(safeInternalPath(callbackUrl, "/account-status"))}`}
        notice={<LegalNoticeText notice="googleRegistration" />}
      />
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid sm:grid-cols-2 gap-5">
          <div>
            <label htmlFor="reg-first-name" className="field-label">שם פרטי *</label>
            <input
              id="reg-first-name"
              required
              autoComplete="given-name"
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              className="field"
            />
          </div>
          <div>
            <label htmlFor="reg-last-name" className="field-label">שם משפחה *</label>
            <input
              id="reg-last-name"
              required
              autoComplete="family-name"
              value={form.lastName}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
              className="field"
            />
          </div>
        </div>
        <div className="grid sm:grid-cols-2 gap-5">
          <div>
            <label htmlFor="reg-phone" className="field-label">פלאפון *</label>
            <input
              id="reg-phone"
              required
              type="tel"
              dir="ltr"
              autoComplete="tel"
              placeholder="050-1234567"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="field text-right"
            />
          </div>
          <div>
            <label htmlFor="reg-id-number" className="field-label">מספר זהות *</label>
            <input
              id="reg-id-number"
              required
              inputMode="numeric"
              dir="ltr"
              maxLength={9}
              pattern="\d{5,9}"
              title="מספר זהות בן 9 ספרות"
              value={form.idNumber}
              onChange={(e) => setForm({ ...form, idNumber: e.target.value.replace(/\D/g, "") })}
              className="field text-right tabular-nums"
            />
          </div>
        </div>
        <div>
          <label htmlFor="reg-email" className="field-label">אימייל *</label>
          <input
            id="reg-email"
            required
            type="email"
            dir="ltr"
            autoComplete="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="field text-right"
          />
        </div>
        <div>
          <label htmlFor="reg-password" className="field-label">סיסמה *</label>
          <PasswordInput
            id="reg-password"
            required
            minLength={6}
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            className="field"
          />
          <p className="text-xs text-stone-400 mt-1.5">לפחות 6 תווים (סיסמה ארוכה יותר בטוחה יותר)</p>
        </div>

        <label className="flex items-start gap-2 text-sm text-stone-700">
          <input
            type="checkbox"
            required
            checked={form.adultDeclaration}
            onChange={(e) => setForm({ ...form, adultDeclaration: e.target.checked })}
            className="mt-1"
          />
          <span>אני מצהיר/ה שאני בן/בת 18 ומעלה *</span>
        </label>

        <label className="flex items-start gap-2 text-sm text-stone-700">
          <input
            type="checkbox"
            required
            checked={termsAccepted}
            onChange={(e) => setTermsAccepted(e.target.checked)}
            className="mt-1"
          />
          <span>
            <LegalNoticeText notice="accountAcknowledgment" />
          </span>
        </label>

        <PrivacyCollectionNotice variant="account" />

        {error && <Alert tone="error">{error}</Alert>}

        <button type="submit" disabled={loading} className="btn btn-primary w-full py-3!">
          {loading ? "נרשם..." : "הרשמה"}
        </button>

        <p className="text-sm text-stone-500 text-center">
          כבר יש לך חשבון?{" "}
          <Link
            href={callbackUrl ? `/login?callbackUrl=${encodeURIComponent(callbackUrl)}` : "/login"}
            className="text-brand-700 font-semibold hover:underline"
          >
            התחברות
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
