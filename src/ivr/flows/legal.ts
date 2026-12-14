import type { Dialog } from "@/ivr/engine";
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

/** הסעיפים שהאתר מצטט באותו שלב (§7.11) */
export async function playExcerpt(d: Dialog, context: keyof typeof LEGAL_EXCERPTS): Promise<void> {
  for (const excerpt of LEGAL_EXCERPTS[context]) {
    for (const number of excerpt.sections) {
      const section = documentOf(excerpt.doc).sections.find((s) => s.number === number);
      if (section) d.say(sectionText(section));
    }
  }
}
