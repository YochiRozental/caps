"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Icon, type IconName } from "@/components/ui";
import { PrivacyCollectionNotice } from "@/components/legal/legal-text";

const CONTACT_DETAILS: {
  icon: IconName;
  label: string;
  value: string;
  href?: string;
  external?: boolean;
}[] = [
  {
    icon: "mail",
    label: "מייל",
    value: "info@caps.co.il",
    href: "mailto:info@caps.co.il",
  },
  { icon: "phone", label: "טלפון", value: "083130541", href: "tel:083130541" },
  {
    icon: "pin",
    label: "כתובת",
    value: "מודיעין עילית",
    href:
      "https://www.google.com/maps/search/?api=1&query=" +
      encodeURIComponent("מודיעין עילית"),
    external: true,
  },
];

const CONTACT_FALLBACK_ERROR =
  "ההודעה לא נשלחה. ניתן לנסות שוב בעוד מספר דקות, או לפנות אלינו ישירות בטלפון או בדוא\"ל המופיעים כאן.";

const CONTACT_METHOD_REQUIRED_ERROR = "יש להזין מספר טלפון או כתובת אימייל.";

const CONTACT_SUCCESS_MESSAGE = "ההודעה נשלחה, נחזור אליכם בהקדם.";

const inputClass =
  "w-full rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-bronze-300/60";

export function ContactBanner() {
  const [status, setStatus] = useState<"idle" | "sending">("idle");
  // הודעה אחת מוצגת בכל רגע; id חדש בכל הצגה מבטיח שהודעה חדשה תוצג גם אחרי סגירה של קודמת
  const [notice, setNotice] = useState<{ id: number; tone: "success" | "error"; text: string } | null>(null);
  const noticeIdRef = useRef(0);
  const submitRef = useRef<HTMLButtonElement>(null);
  const showNotice = (tone: "success" | "error", text: string) =>
    setNotice({ id: ++noticeIdRef.current, tone, text });
  // מניעת שליחה כפולה (גם לחיצה כפולה לפני רינדור) ורגע פתיחת הטופס להגנה מפני שליחה אוטומטית
  const sendingRef = useRef(false);
  const startedAtRef = useRef(0);
  useEffect(() => {
    startedAtRef.current = Date.now();
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sendingRef.current) return;
    sendingRef.current = true;
    const form = e.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    if (!String(values.phone ?? "").trim() && !String(values.email ?? "").trim()) {
      sendingRef.current = false;
      setStatus("idle");
      showNotice("error", CONTACT_METHOD_REQUIRED_ERROR);
      return;
    }
    setStatus("sending");
    setNotice(null);

    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, startedAt: startedAtRef.current }),
      }).catch(() => null);

      // הצלחה מוצגת רק כשהשרת אישר שהמייל נשלח
      if (res?.ok) {
        form.reset();
        setStatus("idle");
        showNotice("success", CONTACT_SUCCESS_MESSAGE);
      } else {
        const data = await res?.json().catch(() => null);
        showNotice("error", data?.error ?? CONTACT_FALLBACK_ERROR);
        setStatus("idle");
      }
    } finally {
      sendingRef.current = false;
    }
  }

  return (
    <section id="contact" className="panel-brand mt-8">
      <div className="w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 grid gap-10 md:grid-cols-[1fr_1.3fr]">
        <div>
          <p className="text-xs font-bold tracking-[0.14em] text-bronze-300 mb-2">
            צור קשר
          </p>
          <h2 className="font-display text-2xl sm:text-3xl font-bold">
            נשמח לשמוע מכם
          </h2>
          <p className="text-white/70 text-sm mt-2">
            השאירו הודעה ונחזור אליכם בהקדם, או פנו אלינו ישירות:
          </p>
          <ul className="mt-6 space-y-4">
            {CONTACT_DETAILS.map(({ icon, label, value, href, external }) => (
              <li key={label} className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-full bg-white/10 ring-1 ring-white/15 flex items-center justify-center shrink-0">
                  <Icon name={icon} className="w-5 h-5 text-bronze-300" />
                </span>
                <span>
                  <span className="block text-xs text-white/50">{label}</span>
                  {href ? (
                    <a
                      href={href}
                      className="text-sm hover:text-bronze-200"
                      dir={external ? undefined : "ltr"}
                      {...(external
                        ? { target: "_blank", rel: "noopener noreferrer" }
                        : {})}
                    >
                      {value}
                    </a>
                  ) : (
                    <span className="text-sm">{value}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <form onSubmit={onSubmit} className="space-y-3">
          <p id="contact-method-hint" className="text-xs text-white/70">
            יש למלא לפחות אמצעי התקשרות אחד: טלפון או אימייל.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              name="name"
              maxLength={80}
              placeholder="שם מלא"
              aria-label="שם מלא"
              className={inputClass}
            />
            <input
              name="phone"
              type="tel"
              maxLength={30}
              placeholder="טלפון"
              aria-label="טלפון"
              aria-describedby="contact-method-hint"
              className={inputClass}
            />
          </div>
          <input
            name="email"
            type="email"
            maxLength={120}
            placeholder="אימייל"
            aria-label="אימייל"
            aria-describedby="contact-method-hint"
            className={inputClass}
            dir="ltr"
          />
          <textarea
            name="message"
            maxLength={2000}
            rows={4}
            placeholder="הודעה"
            aria-label="הודעה"
            className={inputClass}
          />
          <label className="flex items-start gap-2 text-xs text-white/70 cursor-pointer">
            <input
              type="checkbox"
              name="marketingConsent"
              className="mt-0.5 accent-bronze-400"
            />
            <span>
              אני מאשר/ת קבלת דיוור ועדכונים, ניתן להסיר את עצמי מרשימת הדיוור
              בכל עת. אישור זה אינו חובה.
            </span>
          </label>
          <PrivacyCollectionNotice variant="contact" tone="dark" />
          <input
            name="website"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="hidden"
          />
          {notice && (
            <Alert
              key={notice.id}
              variant="soft"
              surface="dark"
              tone={notice.tone}
              onClose={() => {
                setNotice(null);
                submitRef.current?.focus();
              }}
            >
              {notice.text}
            </Alert>
          )}
          <button
            ref={submitRef}
            type="submit"
            disabled={status === "sending"}
            className="rounded-xl bg-bronze-400 hover:bg-bronze-300 text-stone-900 font-bold text-sm px-6 py-2.5 transition disabled:opacity-60"
          >
            {status === "sending" ? "שולח..." : "שליחת הודעה"}
          </button>
        </form>
      </div>
    </section>
  );
}
