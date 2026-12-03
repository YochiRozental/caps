import test from "node:test";
import assert from "node:assert/strict";
import { A11Y_BOOT_SCRIPT } from "./boot-script";
import { A11Y_STORAGE_KEY, parseStored, resolveState, stateToAttributes, stepScale } from "./prefs";

const NO_OS = { reducedMotion: false, moreContrast: false };

test("parseStored: קלט פגום או חסר מחזיר אובייקט ריק", () => {
  for (const raw of [null, undefined, "", "{", "null", "[]", "5", '"x"']) assert.deepEqual(parseStored(raw as string), {});
});

test("parseStored: מסנן ערכים לא מוכרים ומשאיר תקינים", () => {
  assert.deepEqual(parseStored('{"text":130,"contrast":"yes","links":true,"x":1}'), { links: true });
  assert.deepEqual(parseStored('{"text":150,"contrast":false,"motion":true}'), { text: 150, contrast: false, motion: true });
});

test("resolveState: ברירת מחדל ללא בחירה וללא העדפות מערכת היא ללא שינוי", () => {
  const attrs = stateToAttributes(resolveState({}, NO_OS));
  assert.ok(Object.values(attrs).every((v) => v === null));
});

test("resolveState: העדפות מערכת חלות רק כשאין בחירה מפורשת, ובחירה מפורשת גוברת", () => {
  const os = { reducedMotion: true, moreContrast: true };
  assert.equal(resolveState({}, os).motion, true);
  assert.equal(resolveState({}, os).contrast, true);
  assert.equal(resolveState({ motion: false, contrast: false }, os).motion, false);
  assert.equal(resolveState({ motion: false, contrast: false }, os).contrast, false);
});

test("stepScale: נעצר בגבולות 100–200", () => {
  assert.equal(stepScale(100, -1), 100);
  assert.equal(stepScale(200, 1), 200);
  assert.equal(stepScale(125, 1), 150);
});

// סקריפט ה-boot חייב להתנהג בדיוק כמו prefs.ts
function runBoot(stored: string | null, os: { reducedMotion: boolean; moreContrast: boolean }) {
  const attrs = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  const prev = { document: g.document, localStorage: g.localStorage, window: g.window };
  g.document = { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v) } };
  g.localStorage = { getItem: (k: string) => (k === A11Y_STORAGE_KEY ? stored : null) };
  g.window = {
    matchMedia: (q: string) => ({
      matches: q.includes("contrast") ? os.moreContrast : q.includes("reduced-motion") ? os.reducedMotion : false,
    }),
  };
  try {
    new Function(A11Y_BOOT_SCRIPT)();
  } finally {
    Object.assign(g, prev);
  }
  return Object.fromEntries(attrs);
}

test("boot script זהה ללוגיקה ב-prefs.ts בכל השילובים", () => {
  const samples = [null, "{", '{"text":175,"links":true}', '{"contrast":false,"motion":false}', '{"focus":true,"text":999}', "[]"];
  for (const raw of samples)
    for (const rm of [false, true])
      for (const mc of [false, true]) {
        const os = { reducedMotion: rm, moreContrast: mc };
        const expected = Object.fromEntries(
          Object.entries(stateToAttributes(resolveState(parseStored(raw), os))).filter(([, v]) => v !== null),
        );
        assert.deepEqual(runBoot(raw, os), expected, `${raw} ${rm} ${mc}`);
      }
});
