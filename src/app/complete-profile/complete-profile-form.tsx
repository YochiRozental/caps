"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AuthShell, SectionTitle } from "@/components/ui";
import { IDENTITY_CHANGE_MESSAGE } from "@/lib/identity-change";
import { LegalNoticeText, PrivacyCollectionNotice } from "@/components/legal/legal-text";

type Props = {
  nextPath: string;
  isEdit?: boolean;
  initial: {
    firstName: string;
    lastName: string;
    phone: string;
    idNumber: string;
  };
  /** למשתמש עדיין אין הצהרת 18+ מתועדת (למשל נרשם דרך Google): מוצגת תיבת הצהרה חובה */
  needsAdultDeclaration?: boolean;
  /** משתמש חדש שטרם אישר את התקנון ומדיניות הפרטיות (נקבע בשרת): מוצגת תיבת אישור חובה */
  needsLegalAcceptance?: boolean;
  /** ההרשמה טרם הושלמה (נקבע בשרת): אחרי השמירה נדרשת טעינה מלאה */
  completingSignup?: boolean;
};

export function CompleteProfileForm({
  nextPath,
  isEdit = false,
  initial,
  needsAdultDeclaration = false,
  needsLegalAcceptance = false,
  completingSignup = false,
}: Props) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [adultDeclaration, setAdultDeclaration] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          ...(needsAdultDeclaration ? { adultDeclaration } : {}),
          ...(needsLegalAcceptance ? { termsAccepted } : {}),
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? "שגיאה בשמירת הפרטים");
        setLoading(false);
        return;
      }

      // חזרה לתהליך ההזמנה המקורי — בחירת החדר והמועד נשמרת בדפדפן
      // בסיום הרשמה: טעינה מלאה. מטמון הניווט בדפדפן עדיין מחזיק את ההפניות של שער ההרשמה
      if (completingSignup) {
        window.location.assign(nextPath);
        return;
      }
      router.push(nextPath);
      router.refresh();
    } catch {
      setError("שגיאה בלתי צפויה, נסה שוב");
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title={isEdit ? "עריכת פרטים" : "השלמת פרטים"}
      subtitle={
        isEdit
          ? "עדכון הפרטים האישיים שלך."
          : "כדי להזמין חדר יש להשלים את הפרטים הבאים. בחירת החדר והמועד נשמרת."
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        <SectionTitle index="1">פרטים אישיים</SectionTitle>
        <div className="grid sm:grid-cols-2 gap-5">
          <div>
            <label htmlFor="cp-first-name" className="field-label">
              שם פרטי
            </label>
            <input
              id="cp-first-name"
              required
              autoComplete="given-name"
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              className="field"
            />
          </div>
          <div>
            <label htmlFor="cp-last-name" className="field-label">
              שם משפחה
            </label>
            <input
              id="cp-last-name"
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
            <label htmlFor="cp-phone" className="field-label">
              פלאפון
            </label>
            <input
              id="cp-phone"
              required
              type="tel"
              dir="ltr"
              autoComplete="tel"
              placeholder="050-1234567"
              value={form.phone}
              disabled={!!initial.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="field text-right"
            />
          </div>
          <div>
            <label htmlFor="cp-id-number" className="field-label">
              מספר זהות
            </label>
            <input
              id="cp-id-number"
              required
              inputMode="numeric"
              dir="ltr"
              maxLength={9}
              pattern="\d{5,9}"
              title="מספר זהות בן 9 ספרות"
              value={form.idNumber}
              disabled={!!initial.idNumber}
              onChange={(e) =>
                setForm({
                  ...form,
                  idNumber: e.target.value.replace(/\D/g, ""),
                })
              }
              className="field text-right tabular-nums"
            />
          </div>
        </div>

        {(initial.phone || initial.idNumber) && <p className="text-sm text-stone-500">{IDENTITY_CHANGE_MESSAGE}</p>}

        {needsAdultDeclaration && (
          <label className="flex items-start gap-2 text-sm text-stone-700">
            <input type="checkbox" required checked={adultDeclaration} onChange={(e) => setAdultDeclaration(e.target.checked)} className="mt-1" />
            <span>אני מצהיר/ה שאני בן/בת 18 ומעלה *</span>
          </label>
        )}

        {/* משתמש חדש (כולל אחרי הרשמה עם Google): אישור התקנון ומדיניות הפרטיות חובה, נאכף ונשמר בשרת. משתמשים קיימים - הודעה בלבד */}
        {needsLegalAcceptance && (
          <label className="flex items-start gap-2 text-sm text-stone-700">
            <input type="checkbox" required checked={termsAccepted} onChange={(e) => setTermsAccepted(e.target.checked)} className="mt-1" />
            <span>
              <LegalNoticeText notice="accountAcknowledgment" />
            </span>
          </label>
        )}

        <PrivacyCollectionNotice variant="account" />

        {error && <Alert tone="error">{error}</Alert>}

        <button
          type="submit"
          disabled={loading}
          className="btn btn-primary w-full py-3!"
        >
          {loading ? "שומר..." : isEdit ? "שמירה" : "שמירה והמשך להזמנה"}
        </button>
      </form>
    </AuthShell>
  );
}
