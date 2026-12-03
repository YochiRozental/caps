"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui";
import { useDialogFocus } from "@/components/a11y/use-dialog-focus";
import {
  A11Y_STORAGE_KEY,
  parseStored,
  resolveState,
  stateToAttributes,
  stepScale,
  type OsPrefs,
  type StoredPrefs,
} from "@/lib/a11y/prefs";

function readOs(): OsPrefs {
  const m = (q: string) => typeof window !== "undefined" && !!window.matchMedia?.(q).matches;
  return { reducedMotion: m("(prefers-reduced-motion: reduce)"), moreContrast: m("(prefers-contrast: more)") };
}

function readStored(): StoredPrefs {
  try {
    return parseStored(localStorage.getItem(A11Y_STORAGE_KEY));
  } catch {
    return {};
  }
}

function applyToDocument(stored: StoredPrefs, os: OsPrefs) {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(stateToAttributes(resolveState(stored, os)))) {
    if (value === null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
}

function Switch({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-start hover:bg-cream-100"
    >
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-stone-800">{label}</span>
        {hint && <span className="block text-xs text-stone-600 mt-0.5">{hint}</span>}
      </span>
      <span className="flex items-center gap-2 shrink-0">
        <span className="text-xs font-semibold text-stone-700 w-8 text-end" aria-hidden="true">
          {checked ? "פעיל" : "כבוי"}
        </span>
        <span
          aria-hidden="true"
          className={`relative block w-10 h-6 rounded-full ring-1 ${checked ? "bg-brand-600 ring-brand-700" : "bg-white ring-stone-500"}`}
        >
          <span
            className={`absolute top-1 w-4 h-4 rounded-full ${checked ? "end-1 bg-white" : "start-1 bg-stone-600"}`}
          />
        </span>
      </span>
    </button>
  );
}

/** כפתור צף + פאנל הגדרות נגישות. ההעדפות נשמרות ב-localStorage בלבד (ראו src/lib/a11y/prefs.ts). */
export function AccessibilityMenu() {
  const [open, setOpen] = useState(false);
  const [stored, setStored] = useState<StoredPrefs>({});
  const storedRef = useRef<StoredPrefs>({});
  const [os, setOs] = useState<OsPrefs>({ reducedMotion: false, moreContrast: false });
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const titleId = useId();

  // סנכרון ראשוני אחרי hydration: ה-DOM כבר עודכן ע"י סקריפט ה-boot, כאן מסנכרנים את מצב הרכיב
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- קריאת localStorage/matchMedia אפשרית רק בצד הלקוח */
    storedRef.current = readStored();
    setStored(storedRef.current);
    setOs(readOs());
    /* eslint-enable react-hooks/set-state-in-effect */
    const mqs = [window.matchMedia("(prefers-reduced-motion: reduce)"), window.matchMedia("(prefers-contrast: more)")];
    const onOsChange = () => {
      const next = readOs();
      setOs(next);
      applyToDocument(readStored(), next);
    };
    mqs.forEach((m) => m.addEventListener("change", onOsChange));
    return () => mqs.forEach((m) => m.removeEventListener("change", onOsChange));
  }, []);

  // אופן הקלט האחרון (מקלדת/עכבר): מאפשר חיווי Focus לשדות טקסט רק בניווט מקלדת
  useEffect(() => {
    const root = document.documentElement;
    const kb = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key.startsWith("Arrow") || e.key === "Enter" || e.key === " " || e.key === "Escape")
        root.setAttribute("data-a11y-input", "keyboard");
    };
    const mouse = () => root.setAttribute("data-a11y-input", "mouse");
    document.addEventListener("keydown", kb, true);
    document.addEventListener("pointerdown", mouse, true);
    return () => {
      document.removeEventListener("keydown", kb, true);
      document.removeEventListener("pointerdown", mouse, true);
      root.removeAttribute("data-a11y-input");
    };
  }, []);

  const state = resolveState(stored, os);

  const update = useCallback(
    (patch: StoredPrefs) => {
      // ref: כמה עדכונים רצופים לא דורסים זה את זה
      const next = { ...storedRef.current, ...patch };
      storedRef.current = next;
      setStored(next);
      try {
        localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // אחסון חסום — ההתאמה חלה על הדף הנוכחי בלבד
      }
      applyToDocument(next, os);
    },
    [os],
  );

  function reset() {
    try {
      localStorage.removeItem(A11Y_STORAGE_KEY);
    } catch {
      // ignore
    }
    storedRef.current = {};
    setStored({});
    applyToDocument({}, os);
  }

  const close = useCallback(() => setOpen(false), []);
  useDialogFocus(panelRef, { active: open, onClose: close });

  // לחיצה מחוץ לפאנל סוגרת אותו
  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="תפריט נגישות"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-testid="a11y-fab"
        className="a11y-fab w-12 h-12 rounded-full flex items-center justify-center text-white bg-linear-to-b from-brand-500 to-brand-700 shadow-brand ring-2 ring-white hover:from-brand-600 hover:to-brand-800 transition-colors"
      >
        <Icon name="accessibility" className="w-6 h-6" />
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-testid="a11y-panel"
          className="a11y-panel card p-4 shadow-deep!"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 id={titleId} className="font-display text-lg font-bold text-stone-900">
              הגדרות נגישות
            </h2>
            <button type="button" onClick={close} aria-label="סגירת תפריט הנגישות" className="btn btn-ghost btn-sm px-2!">
              <Icon name="x" className="w-4 h-4" />
            </button>
          </div>

          <div className="rounded-xl px-3 py-2.5">
            <p className="text-sm font-semibold text-stone-800 mb-2" id={`${titleId}-size`}>
              גודל טקסט
            </p>
            <div role="group" aria-labelledby={`${titleId}-size`} className="flex items-center gap-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => update({ text: stepScale(state.text, -1) })}
                disabled={state.text === 100}
                aria-label="הקטנת טקסט"
              >
                א−
              </button>
              <span className="flex-1 text-center text-sm font-bold tabular-nums text-stone-800" aria-live="polite" data-testid="a11y-text-value">
                {state.text}%
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => update({ text: stepScale(state.text, 1) })}
                disabled={state.text === 200}
                aria-label="הגדלת טקסט"
              >
                א+
              </button>
            </div>
          </div>

          <div className="mt-1 space-y-0.5">
            <Switch
              label="ניגודיות מוגברת"
              checked={state.contrast}
              onChange={(v) => update({ contrast: v })}
              hint={os.moreContrast && stored.contrast === undefined ? "פעיל לפי הגדרות המכשיר" : undefined}
            />
            <Switch label="הדגשת קישורים" checked={state.links} onChange={(v) => update({ links: v })} />
            <Switch label="הדגשת Focus" checked={state.focus} onChange={(v) => update({ focus: v })} />
            <Switch
              label="הפחתת תנועה"
              checked={state.motion}
              onChange={(v) => update({ motion: v })}
              hint={os.reducedMotion && stored.motion === undefined ? "פעיל לפי הגדרות המכשיר" : undefined}
            />
          </div>

          <div className="hairline-bronze my-3" aria-hidden="true" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={reset} data-testid="a11y-reset">
              איפוס הגדרות
            </button>
            <Link href="/accessibility" onClick={close} className="text-sm font-semibold text-brand-700 underline underline-offset-2">
              הצהרת נגישות
            </Link>
          </div>
        </div>
      )}
    </>
  );
}
