"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex]:not([tabindex="-1"])';

function focusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden",
  );
}

/**
 * ניהול Focus לחלונית מודאלית: מעביר Focus פנימה בפתיחה, לוכד Tab בתוך החלונית,
 * מחזיר Focus לאלמנט שפתח אותה בסגירה, ואופציונלית סוגר ב-Escape.
 * לא משנה שום דבר חזותי. ה-focusin guard מכסה גם iframe חיצוני שבו Tab אינו נקלט אצלנו.
 */
export function useDialogFocus(
  containerRef: RefObject<HTMLElement | null>,
  opts: { active?: boolean; onClose?: () => void; closeOnEscape?: boolean; initialFocus?: RefObject<HTMLElement | null> } = {},
) {
  const { active = true, closeOnEscape = true, initialFocus } = opts;
  const onCloseRef = useRef(opts.onClose);
  useEffect(() => {
    onCloseRef.current = opts.onClose;
  });

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // אם הרכיב כבר העביר Focus פנימה בעצמו (למשל כותרת החלונית) לא דורסים
    if (!container.contains(document.activeElement)) {
      const target = initialFocus?.current ?? focusables(container)[0];
      if (target) target.focus();
      else {
        if (!container.hasAttribute("tabindex")) container.setAttribute("tabindex", "-1");
        container.focus();
      }
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && closeOnEscape && onCloseRef.current) {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !container) return;
      const items = focusables(container);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (e.shiftKey && (current === first || !container.contains(current))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !container.contains(current))) {
        e.preventDefault();
        first.focus();
      }
    }

    function onFocusIn(e: FocusEvent) {
      if (!container || container.contains(e.target as Node)) return;
      const items = focusables(container);
      (items[0] ?? container).focus();
    }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [active, closeOnEscape, containerRef, initialFocus]);
}
