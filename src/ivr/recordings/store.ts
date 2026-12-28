import { FOLDERS, RECORDED_MESSAGES, RECORDINGS_ROOT } from "@/ivr/recordings/catalog";
import { parseYemotTime } from "@/ivr/recordings/orphans";

/**
 * אילו הקלטות מערכת קיימות בימות. הרשימה נטענת ברקע ונשמרת בזיכרון: שיחה לעולם לא ממתינה לה.
 * תקלה ברשימה = נשארים עם הידוע, ובהיעדרו הקראה ממוחשבת.
 */
export interface Recordings {
  /** הנתיב להשמעה של הודעת הקטלוג, או undefined כשאין לה הקלטה. ימות משנה שמות בהעלאה, ולכן הוא עשוי להיות שונה */
  find(file: string): string | undefined;
  /** מתחיל טעינה ברקע אם הרשימה ישנה. חוזר מיד */
  refreshIfStale(): void;
}

interface RemoteRecording {
  name?: unknown;
  mtime?: unknown;
  meta?: { title?: unknown } | null;
}

/**
 * ימות ממספרת מחדש קבצים שמועלים (000, 001, ...) ושומרת את השם המקורי בכותרת. לכן מספר ההודעה נלקח מהכותרת,
 * ורק לקובץ בלי כותרת משם הקובץ. כמה קבצים לאותה הודעה: החדש ביותר
 */
function mapRecordings(dir: string, files: RemoteRecording[]): Map<string, string> {
  const found = new Map<string, { actual: string; titled: boolean; at: number }>();
  for (const file of files) {
    const name = typeof file.name === "string" ? /^(\d{3})\.wav$/i.exec(file.name)?.[1] : undefined;
    if (!name) continue;
    const title = typeof file.meta?.title === "string" ? file.meta.title.trim() : "";
    const number = title ? /^(\d{3})(\.\w+)?$/.exec(title)?.[1] : name;
    if (!number) continue;
    const entry = { actual: `${dir}/${name}`, titled: !!title, at: typeof file.mtime === "string" ? (parseYemotTime(file.mtime)?.getTime() ?? 0) : 0 };
    const key = `${dir}/${number}`;
    const current = found.get(key);
    if (!current || Number(entry.titled) > Number(current.titled) || (entry.titled === current.titled && entry.at > current.at)) found.set(key, entry);
  }
  return new Map([...found].map(([key, value]) => [key, value.actual]));
}

export const LIST_URL = "https://www.call2all.co.il/ym/api/GetIVR2Dir";
const TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
/** תקלת רשת רגעית (TypeError של fetch, או פסק זמן) בתיקייה אחת: בלי ניסיון נוסף ההודעות שלה מוקראות עד הטעינה הבאה */
const ATTEMPTS = 3;

export class YemotRecordings implements Recordings {
  /** לכל תיקייה: נתיב הקטלוג -> הנתיב בפועל בימות */
  private files = new Map<number, Map<string, string>>();
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  find(file: string): string | undefined {
    for (const list of this.files.values()) {
      const actual = list.get(file);
      if (actual) return actual;
    }
  }

  refreshIfStale(): void {
    if (!this.loading && this.now() - this.loadedAt >= TTL_MS) void this.refresh();
  }

  refresh(): Promise<void> {
    this.loading ??= this.load().finally(() => {
      this.loadedAt = this.now();
      this.loading = null;
    });
    return this.loading;
  }

  private async load() {
    const failures: [folder: number, reason: string][] = [];
    await Promise.all(
      FOLDERS.map(async ({ folder }) => {
        const list = await this.list(folder);
        if (typeof list === "string") failures.push([folder, list]);
        else this.files.set(folder, list);
      }),
    );
    this.report(failures.sort(([a], [b]) => a - b));
  }

  /** שורה לכל טעינה: כמה הודעות קטלוג זוהו, ואילו תיקיות נכשלו ולמה. תיקייה שעוד לא נוצרה בימות נכשלת, וזה תקין */
  private report(failures: [number, string][]) {
    if (failures.length === FOLDERS.length) {
      console.warn(`[ivr] system recordings list unavailable, using text to speech (${failures[0][1]})`);
      return;
    }
    const identified = RECORDED_MESSAGES.filter((m) => this.find(m.file)).length;
    const failed = failures.map(([folder, reason]) => `${folder} (${reason})`).join("; ");
    console.log(
      `[ivr] system recordings loaded: identified=${identified}/${RECORDED_MESSAGES.length} folders=${FOLDERS.length - failures.length}/${FOLDERS.length}${failed ? ` failed: ${failed}` : ""}`,
    );
  }

  /** מחרוזת = למה לא ניתן לקבל את הרשימה (הקודמת נשמרת) */
  private async list(folder: number, attempt = 1): Promise<Map<string, string> | string> {
    try {
      const response = await this.fetcher(LIST_URL, {
        method: "POST",
        // המפתח בגוף הבקשה ולא בכתובת, כדי שלא יופיע בלוגים
        body: new URLSearchParams({ token: this.apiKey, path: `ivr2:${RECORDINGS_ROOT}/${folder}` }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = (await response.json()) as { responseStatus?: string; message?: unknown; files?: RemoteRecording[] };
      if (data.responseStatus !== "OK" || !Array.isArray(data.files)) {
        // נוסח התשובה של ימות, בלי המפתח: בלעדיו אי אפשר לדעת למה הרשימה נדחתה
        return `http ${response.status}, ${data.responseStatus}: ${String(data.message ?? "").replaceAll(this.apiKey, "***").slice(0, 150)}`;
      }
      return mapRecordings(`${RECORDINGS_ROOT}/${folder}`, data.files);
    } catch (err) {
      if (attempt < ATTEMPTS) return this.list(folder, attempt + 1);
      return err instanceof Error ? err.name : "unknown error";
    }
  }
}
