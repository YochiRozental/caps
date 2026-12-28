import type { Handling, Outcome } from "@/lib/calls/labels";

export type CallRow = {
  id: string;
  startedAt: string;
  callerPhone: string | null;
  userMatch: "MATCHED" | "UNREGISTERED" | "AMBIGUOUS" | "NO_NUMBER";
  user: { id: string; name: string } | null;
  topics: string[];
  durationSec: number | null;
  outcome: Outcome;
  handling: Handling;
};

export const callDateFmt = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

export const callerName = (c: CallRow) => c.user?.name ?? (c.userMatch === "AMBIGUOUS" ? "זיהוי לא חד-משמעי" : "לקוח לא רשום");

export const OUTCOME_CLASSES: Record<Outcome, string> = {
  ACTIVE: "bg-sky-50 text-sky-700",
  SELF_SERVICE: "bg-cream-100 text-stone-600",
  ANSWERED: "bg-brand-50 text-brand-700",
  NO_ANSWER: "bg-red-50 text-red-700",
  BUSY: "bg-red-50 text-red-700",
  REJECTED: "bg-red-50 text-red-700",
  ABANDONED: "bg-red-50 text-red-700",
  VOICEMAIL: "bg-gold-100 text-gold-600",
  ERROR: "bg-red-50 text-red-700",
  UNKNOWN: "bg-cream-100 text-stone-600",
};

export const HANDLING_CLASSES: Record<Handling, string> = {
  NONE: "bg-cream-100 text-stone-600",
  PENDING: "bg-gold-100 text-gold-600",
  IN_PROGRESS: "bg-sky-50 text-sky-700",
  DONE: "bg-brand-50 text-brand-700",
};
