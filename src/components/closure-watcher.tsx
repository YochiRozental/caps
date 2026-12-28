"use client";

import { useEffect } from "react";

/** דף שנשאר פתוח לפני כניסת שבת/חג: נטען מחדש ברגע הכניסה ומציג את מסך הסגירה. ההחלטה כולה בשרת */
const RECHECK_MS = 5 * 60_000;

export function ClosureWatcher() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function check() {
      clearTimeout(timer);
      let delay = RECHECK_MS;
      try {
        const res = await fetch("/api/closure-status", { cache: "no-store" });
        const state: { closed?: boolean; changesInMs?: number } = await res.json();
        if (state.closed === true) return window.location.reload();
        if (typeof state.changesInMs === "number") delay = Math.min(RECHECK_MS, state.changesInMs + 1000);
      } catch {
        // אין רשת: השרת חוסם ממילא, וננסה שוב
      }
      if (!stopped) timer = setTimeout(check, delay);
    }
    const onShow = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("pageshow", onShow);
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  return null;
}
