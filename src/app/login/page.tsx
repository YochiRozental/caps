"use client";

import { PasswordInput } from "@/components/password-input";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { EmailVerificationStep } from "@/components/email-verification-step";
import { Alert, AuthShell } from "@/components/ui";
import { GoogleButton } from "@/components/google-button";
import { googleErrorMessage } from "@/lib/google-errors";
import { safeInternalPath } from "@/lib/safe-path";
import { LegalNoticeText } from "@/components/legal/legal-text";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = searchParams.get("callbackUrl") ?? "/booking";
  const [urlErrorDismissed, setUrlErrorDismissed] = useState(false);
  // שגיאה מהכתובת (?error=) שייכת לניסיון קודם — מוסתרת מרגע שליחת הטופס
  const googleError = urlErrorDismissed ? null : googleErrorMessage(searchParams.get("error"));

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setUrlErrorDismissed(true);
    setLoading(true);

    const result = await signIn("credentials", {
      email,
      password,
      redirect: false,
      // כתובת היעד מפורשת: אחרת Auth.js משתמש בכתובת הדף הנוכחי, ו-?error= שנשאר בה (למשל אחרי כשל Google) נקרא בטעות ככשל התחברות
      redirectTo: safeInternalPath(callbackUrl, "/booking"),
    });

    // סיסמה נכונה אבל המייל טרם אומת: נשלח קוד, ועוברים למסך האימות באותו דף
    if (result?.code === "email_not_verified") {
      setVerifyEmail(email.trim());
      setLoading(false);
      return;
    }
    if (result?.code === "too_many_attempts") {
      setError("בוצעו ניסיונות רבים מדי. נא להמתין מספר דקות ולנסות שוב, או לאפס את הסיסמה.");
      setLoading(false);
      return;
    }
    if (result?.error) {
      setError("אימייל או סיסמה שגויים");
      setLoading(false);
      return;
    }

    router.push(safeInternalPath(callbackUrl, "/booking"));
    router.refresh();
  }

  if (verifyEmail) {
    return (
      <AuthShell title="אימות כתובת המייל" subtitle="לפני הכניסה יש לאמת את כתובת המייל (פעם אחת בלבד).">
        <EmailVerificationStep
          email={verifyEmail}
          password={password}
          intro="לחשבון שלך טרם אומתה כתובת המייל."
          onEmailChanged={(next) => {
            setVerifyEmail(next);
          }}
          onVerified={async () => {
            // אחרי שינוי כתובת הכתובת החדשה היא זו שמתחברים איתה
            const r = await signIn("credentials", { email: verifyEmail, password, redirect: false, redirectTo: safeInternalPath(callbackUrl, "/booking") });
            if (r?.error) {
              setVerifyEmail(null);
              setError("האימות הושלם. יש להתחבר שוב.");
              return;
            }
            router.push(safeInternalPath(callbackUrl, "/booking"));
            router.refresh();
          }}
        />
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="התחברות"
      subtitle="ברוכים השבים! התחברו כדי לקבוע ולנהל הזמנות."
    >
      {googleError && (
        <div className="mb-5">
          <Alert tone="error">{googleError}</Alert>
        </div>
      )}
      {/* משתמש חדש מושלם בפרטי החובה במסך הקיים; מי שכבר שלם ממשיך ישר ליעד */}
      <GoogleButton
        callbackUrl={`/complete-profile?next=${encodeURIComponent(safeInternalPath(callbackUrl, "/booking"))}`}
        notice={<LegalNoticeText notice="googleRegistration" />}
      />
      <form onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label htmlFor="login-email" className="field-label">
            אימייל
          </label>
          <input
            id="login-email"
            required
            type="email"
            dir="ltr"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="field text-right"
          />
        </div>
        <div>
          <label htmlFor="login-password" className="field-label">
            סיסמה
          </label>
          <PasswordInput
            id="login-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="field"
          />
          <p className="mt-2 text-sm">
            <Link href="/forgot-password" className="text-brand-700 font-semibold hover:underline">
              שכחתי סיסמה
            </Link>
          </p>
        </div>

        {error && <Alert tone="error">{error}</Alert>}

        <button
          type="submit"
          disabled={loading}
          className="btn btn-primary w-full py-3!"
        >
          {loading ? "מתחבר..." : "התחברות"}
        </button>

        <p className="text-sm text-stone-500 text-center">
          אין לך חשבון?{" "}
          <Link
            href={
              searchParams.has("callbackUrl")
                ? `/register?callbackUrl=${encodeURIComponent(callbackUrl)}`
                : "/register"
            }
            className="text-brand-700 font-semibold hover:underline"
          >
            הרשמה
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
