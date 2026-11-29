/**
 * מפענח פשוט לטקסט המסמכים המשפטיים (src/content/legal). הטקסט נשמר כפי שנמסר, והמפענח רק מזהה מבנה:
 * כותרת, תאריך עדכון, סעיפים, סעיפים ממוספרים, תבליטים ופסקאות. אין כאן שום שינוי של הנוסח.
 */

export type LegalBlock =
  | { kind: "p"; text: string }
  | { kind: "ol"; items: { n: number; text: string }[] }
  | { kind: "ul"; items: string[] };

export type LegalSection = {
  /** מזהה לעוגן (#section-2) */
  id: string;
  /** מספר הסעיף כפי שנכתב בכותרת ("2"), אם יש */
  number: string | null;
  heading: string;
  blocks: LegalBlock[];
};

export type ParsedLegalDocument = {
  title: string;
  updated: string | null;
  /** תוכן לפני הסעיף הראשון (אם יש) */
  intro: LegalBlock[];
  sections: LegalSection[];
};

const UPDATED_PREFIX = "עדכון אחרון:";

export function parseLegalDocument(source: string): ParsedLegalDocument {
  const doc: ParsedLegalDocument = { title: "", updated: null, intro: [], sections: [] };
  let blocks = doc.intro;
  let listOpen = false;

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      listOpen = false;
      continue;
    }
    if (line.startsWith("## ")) {
      const heading = line.slice(3).trim();
      const number = /^(\d+)\.\s/.exec(heading)?.[1] ?? null;
      const section: LegalSection = { id: `section-${number ?? doc.sections.length + 1}`, number, heading, blocks: [] };
      doc.sections.push(section);
      blocks = section.blocks;
      listOpen = false;
      continue;
    }
    if (line.startsWith("# ") && !doc.title) {
      doc.title = line.slice(2).trim();
      continue;
    }
    if (line.startsWith(UPDATED_PREFIX) && doc.updated === null && doc.sections.length === 0) {
      doc.updated = line.slice(UPDATED_PREFIX.length).trim();
      continue;
    }
    const numbered = /^(\d+)\.\s+(.*)$/.exec(line);
    if (numbered) {
      const item = { n: Number(numbered[1]), text: numbered[2] };
      const last = blocks.at(-1);
      if (listOpen && last?.kind === "ol") last.items.push(item);
      else blocks.push({ kind: "ol", items: [item] });
      listOpen = true;
      continue;
    }
    const bullet = /^\*\s+(.*)$/.exec(line);
    if (bullet) {
      const last = blocks.at(-1);
      if (listOpen && last?.kind === "ul") last.items.push(bullet[1]);
      else blocks.push({ kind: "ul", items: [bullet[1]] });
      listOpen = true;
      continue;
    }
    blocks.push({ kind: "p", text: line });
    listOpen = false;
  }
  return doc;
}

/** הסעיפים לפי מספרם, בסדר המבוקש. מספר שאינו קיים במסמך מושמט */
export function pickSections(doc: ParsedLegalDocument, numbers: readonly string[]): LegalSection[] {
  return numbers.flatMap((n) => doc.sections.filter((s) => s.number === n));
}

/** כל שורות הטקסט שהמפענח שמר, בסדרן ובצורתן המקורית (לבדיקה שלא נשמט או השתנה דבר) */
export function legalDocumentLines(doc: ParsedLegalDocument): string[] {
  const fromBlocks = (bs: LegalBlock[]) =>
    bs.flatMap((b) => (b.kind === "p" ? [b.text] : b.kind === "ol" ? b.items.map((i) => `${i.n}. ${i.text}`) : b.items.map((i) => `* ${i}`)));
  return [
    `# ${doc.title}`,
    ...(doc.updated !== null ? [`${UPDATED_PREFIX} ${doc.updated}`] : []),
    ...fromBlocks(doc.intro),
    ...doc.sections.flatMap((s) => [`## ${s.heading}`, ...fromBlocks(s.blocks)]),
  ];
}

export type TextPart = { kind: "text"; text: string } | { kind: "link"; text: string; href: string; external: boolean };

const LINK_RE = /(https:\/\/[^\s]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+|0\d{1,2}-\d{7})/g;

/** פיצול טקסט לקטעים, כשכתובות דוא"ל, קישורי https ומספרי טלפון הופכים לקישורים. הטקסט עצמו אינו משתנה */
export function linkifyLegalText(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const start = m.index ?? 0;
    // נקודה בסוף משפט אינה חלק מהקישור
    const value = m[0].replace(/[.,]+$/, "");
    if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
    const href = value.startsWith("https://") ? value : value.includes("@") ? `mailto:${value}` : `tel:${value.replace(/-/g, "")}`;
    parts.push({ kind: "link", text: value, href, external: value.startsWith("https://") });
    last = start + value.length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}
