import { test } from "node:test";
import assert from "node:assert/strict";
import { legalDocumentLines, linkifyLegalText, parseLegalDocument, pickSections } from "@/lib/legal-documents";
import { LEGAL_DOCUMENTS, LEGAL_EXCERPTS } from "@/content/legal";
import { LEGAL_NOTICES } from "@/content/legal/notices";

const sourceLines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

test("every legal document keeps every source line verbatim and in order", () => {
  for (const entry of Object.values(LEGAL_DOCUMENTS)) {
    assert.deepEqual(legalDocumentLines(entry.doc), sourceLines(entry.source), entry.key);
  }
});

test("documents expose title, update date and the expected section counts", () => {
  const expected = { terms: 15, privacy: 17, cancellation: 10, accessibility: 4 } as const;
  for (const entry of Object.values(LEGAL_DOCUMENTS)) {
    assert.ok(entry.doc.title.includes("הקפסולה"), entry.key);
    const updated = entry.key === "terms" || entry.key === "cancellation" ? "23.12.2026" : "29.11.2026";
    assert.equal(entry.doc.updated, updated, entry.key);
    assert.equal(entry.doc.sections.length, expected[entry.key], entry.key);
    assert.equal(new Set(entry.doc.sections.map((s) => s.id)).size, entry.doc.sections.length, `${entry.key} unique anchors`);
  }
});

test("numbered clauses keep their original numbers; bullets and paragraphs stay separate", () => {
  const doc = parseLegalDocument("# T\nעדכון אחרון: 1.1.2026\n## 2. S\n1. a\n2. b\nפסקה\n* x\n* y\n\nסוף");
  const s = doc.sections[0];
  assert.equal(s.number, "2");
  assert.equal(s.id, "section-2");
  assert.deepEqual(s.blocks, [
    { kind: "ol", items: [{ n: 1, text: "a" }, { n: 2, text: "b" }] },
    { kind: "p", text: "פסקה" },
    { kind: "ul", items: ["x", "y"] },
    { kind: "p", text: "סוף" },
  ]);
});

test("quoted excerpts resolve to existing sections", () => {
  for (const [kind, list] of Object.entries(LEGAL_EXCERPTS)) {
    for (const e of list) {
      assert.equal(pickSections(LEGAL_DOCUMENTS[e.doc].doc, e.sections).length, e.sections.length, `${kind}:${e.doc}`);
    }
  }
});

test("emails, https links and phone numbers become links without changing the text", () => {
  const text = "בדואר אלקטרוני: info@caps.co.il. טלפון: 053-4841223 אתר: https://caps.co.il";
  const parts = linkifyLegalText(text);
  assert.equal(parts.map((p) => p.text).join(""), text);
  const links = parts.filter((p) => p.kind === "link");
  assert.deepEqual(
    links.map((l) => (l.kind === "link" ? l.href : "")),
    ["mailto:info@caps.co.il", "tel:0534841223", "https://caps.co.il"],
  );
});

test("notices reference only known documents and add no mandatory marketing consent", () => {
  for (const [key, text] of Object.entries(LEGAL_NOTICES)) {
    for (const m of text.matchAll(/\{(\w+)\}/g)) assert.ok(m[1] in LEGAL_DOCUMENTS, `${key}: {${m[1]}}`);
    assert.ok(!/דיוור|שיווק/.test(text), key);
  }
});
