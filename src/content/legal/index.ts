import { parseLegalDocument, type ParsedLegalDocument } from "@/lib/legal-documents";
import { TERMS_TEXT } from "./terms";
import { PRIVACY_TEXT } from "./privacy";
import { CANCELLATION_TEXT } from "./cancellation";
import { ACCESSIBILITY_TEXT } from "./accessibility";

export type LegalDocKey = "terms" | "privacy" | "cancellation" | "accessibility";

export type LegalDocEntry = {
  key: LegalDocKey;
  path: "/terms" | "/privacy" | "/cancellation-policy" | "/accessibility";
  /** הנוסח בפוטר */
  footerLabel: string;
  /** שם המסמך בתוך משפט (הודעות ותיבת אישור) */
  inlineLabel: string;
  /** כותרת קצרה ללשונית הדפדפן */
  metaTitle: string;
  source: string;
  doc: ParsedLegalDocument;
};

const entry = (e: Omit<LegalDocEntry, "doc">): LegalDocEntry => ({ ...e, doc: parseLegalDocument(e.source) });

export const LEGAL_DOCUMENTS: Record<LegalDocKey, LegalDocEntry> = {
  terms: entry({ key: "terms", path: "/terms", footerLabel: "תקנון ותנאי שימוש", inlineLabel: "תקנון ותנאי השימוש", metaTitle: "תקנון ותנאי שימוש", source: TERMS_TEXT }),
  privacy: entry({ key: "privacy", path: "/privacy", footerLabel: "מדיניות פרטיות", inlineLabel: "מדיניות הפרטיות", metaTitle: "מדיניות פרטיות", source: PRIVACY_TEXT }),
  cancellation: entry({
    key: "cancellation",
    path: "/cancellation-policy",
    footerLabel: "מדיניות ביטולים והחזרים",
    inlineLabel: "מדיניות הביטולים וההחזרים",
    metaTitle: "מדיניות ביטולים והחזרים",
    source: CANCELLATION_TEXT,
  }),
  accessibility: entry({ key: "accessibility", path: "/accessibility", footerLabel: "הצהרת נגישות", inlineLabel: "הצהרת הנגישות", metaTitle: "הצהרת נגישות", source: ACCESSIBILITY_TEXT }),
};

/** סדר הקישורים בפוטר */
export const LEGAL_FOOTER_ORDER: LegalDocKey[] = ["terms", "privacy", "cancellation", "accessibility"];

/** סעיפים המצוטטים כלשונם לפני אישור פעולה: מסמך + מספרי סעיפים */
export const LEGAL_EXCERPTS = {
  booking: [{ doc: "cancellation", sections: ["2", "3"] }],
  packagePurchase: [
    { doc: "cancellation", sections: ["4"] },
    { doc: "terms", sections: ["6"] },
  ],
} as const satisfies Record<string, readonly { doc: LegalDocKey; sections: readonly string[] }[]>;
