import { FOLDERS, RECORDINGS_ROOT } from "@/ivr/recordings/catalog";

/**
 * אילו הקלטות מערכת קיימות בימות. הרשימה נטענת ברקע ונשמרת בזיכרון: שיחה לעולם לא ממתינה לה.
 * תקלה ברשימה = נשארים עם הידוע, ובהיעדרו הקראה ממוחשבת.
 */
export interface Recordings {
  has(file: string): boolean;
  /** מתחיל טעינה ברקע אם הרשימה ישנה. חוזר מיד */
  refreshIfStale(): void;
}

export const LIST_URL = "https://www.call2all.co.il/ym/api/GetIVR2Dir";
const TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;

export class YemotRecordings implements Recordings {
  private files = new Map<number, string[]>();
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  has(file: string): boolean {
    for (const list of this.files.values()) if (list.includes(file)) return true;
    return false;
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
    let failed = 0;
    await Promise.all(
      FOLDERS.map(async ({ folder }) => {
        const list = await this.list(folder);
        if (list) this.files.set(folder, list);
        else failed++;
      }),
    );
    // תיקייה שעוד לא נוצרה בימות מחזירה שגיאה: זה מצב תקין, ולכן נרשם רק כשכולן נכשלו
    if (failed === FOLDERS.length) console.warn("[ivr] system recordings list unavailable, using text to speech");
  }

  /** null = לא ניתן לקבל את הרשימה (הקודמת נשמרת) */
  private async list(folder: number): Promise<string[] | null> {
    try {
      const response = await this.fetcher(LIST_URL, {
        method: "POST",
        // המפתח בגוף הבקשה ולא בכתובת, כדי שלא יופיע בלוגים
        body: new URLSearchParams({ token: this.apiKey, path: `ivr2:${RECORDINGS_ROOT}/${folder}` }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const data = (await response.json()) as { responseStatus?: string; files?: { name?: unknown }[] };
      if (data.responseStatus !== "OK" || !Array.isArray(data.files)) return null;
      return data.files.flatMap((f) => {
        const match = typeof f.name === "string" ? /^(\d{3})\.wav$/i.exec(f.name) : null;
        return match ? [`${RECORDINGS_ROOT}/${folder}/${match[1]}`] : [];
      });
    } catch {
      return null;
    }
  }
}
