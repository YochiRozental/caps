import { type DayInterval } from "@/lib/opening-hours";
import { loadDay } from "@/lib/opening-hours-db";
import { jerusalemTodayIso, jerusalemWallInstant } from "@/lib/jerusalem-time";
import type { LegalDocKey } from "@/content/legal";
import { menuLoop } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Line } from "@/ivr/session";
import { documentOf, playExcerpt, sectionStep, REPEAT_SECTION, SECTION_BY_NUMBER } from "@/ivr/flows/legal";
import { addDays } from "@/ivr/flows/booking";

const ABOUT =
  "הקפסולה, קליניקות מעוצבות להשכרה לפי שעה במודיעין עילית, מרחב מקצועי, נעים ומעורר השראה לטיפולים, ייעוץ, אימון, סדנאות ופגישות עסקיות";
const HOW_TO_BOOK =
  "נרשמים וממתינים לאישור, אחר כך מתקשרים מהמספר הרשום, מקישים סיסמה, ובוחרים תאריך, שעה וקליניקה, אפשר להזמין גם באתר";
const HOW_TO_CALL = "בכל תפריט כוכבית לחזרה ואפס לתפריט הראשי, פעולות בחשבון דורשות סיסמה בספרות";

/** שעות הפעילות לשבעת הימים הקרובים, מאותו מקור של האתר. המסלולים מאוחדים: הקו הציבורי אינו יודע את המסלול */
async function openingHours(): Promise<string> {
  const today = jerusalemTodayIso();
  const lines: string[] = [];
  for (let offset = 0; offset < 7; offset++) {
    const iso = addDays(today, offset);
    const day = await loadDay(iso);
    const at = jerusalemWallInstant(iso, 12 * 60);
    const windows: DayInterval[] = [];
    for (const w of day.closed ? [] : [...day.windows].sort((a, b) => a.startMinutes - b.startMinutes)) {
      const last = windows.at(-1);
      if (last && w.startMinutes <= last.endMinutes) last.endMinutes = Math.max(last.endMinutes, w.endMinutes);
      else windows.push({ ...w });
    }
    const clock = (minutes: number) => say.clock(jerusalemWallInstant(iso, minutes));
    lines.push(
      `ב${say.dayAndDate(at)}, ${windows.length ? windows.map((w) => `פתוח משעה ${clock(w.startMinutes)} עד ${clock(w.endMinutes)}`).join(" ו") : "סגור"}`,
    );
  }
  return lines.join(", ");
}

/** מסמך מלא, סעיף אחר סעיף */
async function readDocument(line: Line, key: LegalDocKey) {
  const { d } = line;
  const doc = documentOf(key);
  if (!doc.sections.length) {
    d.say("המסמך אינו זמין כרגע, לשירות 9");
    return;
  }
  d.say(`${doc.title}${doc.updated ? `, עודכן ב${doc.updated}` : ""}, ${doc.sections.length} סעיפים`);
  let index = 0;
  await menuLoop(
    () => {
      const { text, next, previous } = sectionStep(doc.sections, index);
      return d.choose(text, [next, previous, ["3", REPEAT_SECTION], doc.sections.length > 1 && ["4", SECTION_BY_NUMBER]]);
    },
    async (choice) => {
      if (choice === "1") index++;
      else if (choice === "2") index--;
      else if (choice === "4") {
        const number = await d.number("הקישו את מספר הסעיף וסולמית", 3, (raw) => raw);
        const found = doc.sections.findIndex((s) => s.number === number);
        if (found >= 0) index = found;
        else d.say("אין סעיף כזה");
      }
    },
  );
}

async function legalMenu(line: Line) {
  const { d } = line;
  await menuLoop(
    () => d.menu("לתקנון 1, למדיניות הפרטיות 2, למדיניות הביטולים 3, להצהרת הנגישות 4, לתמצית הביטולים 5", ["1", "2", "3", "4", "5"]),
    async (key) => {
      if (key === "5") await playExcerpt(d, "booking");
      else await readDocument(line, (["terms", "privacy", "cancellation", "accessibility"] as const)[Number(key) - 1]);
    },
  );
}

/** שלוחה 7 */
export async function info(line: Line): Promise<void> {
  const { d } = line;
  await menuLoop(
    () => d.menu("על הקפסולה 1, איך מזמינים 2, איך משתמשים בקו 3, שעות פעילות 4, תקנון ומדיניות 5", ["1", "2", "3", "4", "5"]),
    async (key) => {
      if (key === "1") d.say(ABOUT);
      else if (key === "2") d.say(HOW_TO_BOOK);
      else if (key === "3") d.say(HOW_TO_CALL);
      else if (key === "4") d.say(await openingHours());
      else await legalMenu(line);
    },
  );
}
