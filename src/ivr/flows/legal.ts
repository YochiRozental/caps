import { listPosition, type Dialog } from "@/ivr/engine";
import { LEGAL_DOCUMENTS, LEGAL_EXCERPTS, type LegalDocKey } from "@/content/legal";
import type { LegalBlock, LegalSection } from "@/lib/legal-documents";

/** אותו מקור טקסט מפורק של האתר, בלי נוסח נפרד לקו. קישורים נשארים כטקסט שלהם */
const plain = (text: string) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_{}]+/g, "");

function blockText(block: LegalBlock): string {
  if (block.kind === "p") return plain(block.text);
  if (block.kind === "ol") return block.items.map((item) => `${item.n}, ${plain(item.text)}`).join(", ");
  return block.items.map(plain).join(", ");
}

export const sectionText = (section: LegalSection) =>
  `${section.number ? `סעיף ${section.number}, ` : ""}${section.heading}, ${section.blocks.map(blockText).join(", ")}`;

/** הודעה קצרה מהאתר בהקראה: מציין מקום ({privacy}) מוחלף בשם המסמך, ולא מוקרא כמו שהוא */
export const spokenNotice = (text: string) =>
  text.replace(/\{(\w+)\}/g, (match, key) => (key in LEGAL_DOCUMENTS ? LEGAL_DOCUMENTS[key as LegalDocKey].doc.title : match));

export const documentOf = (key: LegalDocKey) => LEGAL_DOCUMENTS[key].doc;

export const [NEXT_SECTION, PREVIOUS_SECTION, REPEAT_SECTION, SECTION_BY_NUMBER] =
  "לסעיף הבא 1, לקודם 2, לשמיעה חוזרת 3, לסעיף לפי מספר 4".split(", ");

/** סעיף ברשימה: בסעיף האחרון נאמר שזה סוף המסמך, ומוצעים רק המעברים שיש להם יעד */
export function sectionStep(sections: readonly LegalSection[], index: number) {
  const { next, previous } = listPosition(index, sections.length);
  return {
    text: `${sectionText(sections[index])}${next ? "" : ", סוף המסמך"}`,
    next: next && (["1", NEXT_SECTION] as const),
    previous: previous && (["2", PREVIOUS_SECTION] as const),
  };
}

/** הסעיפים שהאתר מצטט באותו שלב (§7.11) */
export async function playExcerpt(d: Dialog, context: keyof typeof LEGAL_EXCERPTS): Promise<void> {
  for (const excerpt of LEGAL_EXCERPTS[context]) {
    for (const number of excerpt.sections) {
      const section = documentOf(excerpt.doc).sections.find((s) => s.number === number);
      if (section) d.say(sectionText(section));
    }
  }
}
