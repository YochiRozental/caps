import type { Call, Msg } from "yemot-router2";
import { RECORDINGS_ROOT } from "@/ivr/recordings/catalog";
import { renderText } from "@/ivr/recordings/render";
import type { Recordings } from "@/ivr/recordings/store";
import { closureSpeech } from "@/ivr/closure";
import { currentClosure } from "@/lib/shabbat/times";

/**
 * מנוע התפריטים (אפיון §4): הקשה שגויה, אין תגובה, כוכבית לחזרה ואפס לתפריט הראשי. כל הקלט נקלט כאן בלבד.
 * ניווט מתבצע בזריקת Nav; שגיאות היציאה של הספרייה (ניתוק, סיום) עוברות הלאה ולעולם לא נתפסות.
 */
export class Nav extends Error {
  constructor(readonly to: "back" | "main" | "restart") {
    super(to);
    this.name = "Nav";
  }
}

export const G = {
  invalid: "ההקשה אינה תקינה",
  goodbye: "לא התקבלה הקשה, תודה ולהתראות",
  fault: "אירעה תקלה זמנית והפעולה לא בוצעה, אפשר לנסות שוב, או להקיש 9 לשירות לקוחות",
  unknown: "לא הצלחנו לוודא את תוצאת הפעולה, אל תבצעו אותה שוב, בדקו בהזמנות שלי או בתשלומים, או פנו לשירות",
  cancelled: "הפעולה בוטלה, לא בוצע שינוי",
  forbidden: "הפעולה אינה זמינה בחשבון שלכם, לשירות לקוחות 9",
  sessionEnded: "ההתחברות הסתיימה, חייגו שוב",
  closed: "השירות אינו זמין כרגע, לשירות לקוחות 9",
} as const;

const EMPTY = "NONE";
const SEC_WAIT = 10;
/** כמה פעמים מושמעת ההנחיה בלי שתתקבל הקשה, לפני ניתוק */
const MAX_PLAYS = 5;
/** שיחה נטושה נקטעת: אין תשובה מימות בכלל (ניתוק שלא דווח) */
export const STEP_TIMEOUT_MS = 120_000;

/** סיסמה נקלטת רק מגוף POST בלי שום פרמטר בכתובת */
export function secureTransport(call: Call): boolean {
  const req = call.req;
  return req?.method === "POST" && Object.keys(req.query ?? {}).length === 0;
}

/**
 * ההודעה שקריאת ההקלטה נושאת: פסיק, שאינו מוקרא. הספרייה דורשת הודעה, וימות משמיעה גם אותה וגם את
 * ה-id_list_message שלפניה, ולכן נוסח ההנחיה לא חוזר כאן (אחרת הוא נשמע פעמיים)
 */
const SILENT = ",";

/** חלון אחרי קלט שנשלח אוטומטית, שבו הקשה ריקה נחשבת סולמית מיותרת ולא שתיקה */
const STRAY_TERMINATOR_MS = 4000;

/** מצבי ההקלדה של ימות: ימות מנהלת את ההקלדה, התיקון והסיום, ומחזירה טקסט */
export type Keyboard = "HebrewKeyboard" | "EnglishKeyboard" | "EmailKeyboard";
/** המתנה בין הקשות בהקלדה */
const TYPING_SEC_WAIT = 20;
/** הקלדה ארוכה מגיעה בתשובה אחת, ולכן ההמתנה לה ארוכה משלב רגיל */
const TYPING_TIMEOUT_MS = 10 * 60_000;

/** מיקום ברשימה: ניווט מוצע רק כשיש לאן. פריט יחיד: אין; ראשון: הבאה בלבד; אחרון: הקודמת בלבד */
export function listPosition(index: number, count: number) {
  return { next: index < count - 1, previous: index > 0 };
}

/** אפשרות בתפריט: המקש והנוסח שלו. false = אינה רלוונטית עכשיו, לא מושמעת והמקש שלה אינו תקין */
export type Option<K extends string> = readonly [key: K, label: string] | false;

/** פענוח הקשה בתפריט: כוכבית = חזרה, אפס = תפריט ראשי (אלא אם הם מבין האפשרויות) */
function digit<K extends string>(keys: readonly K[]) {
  return (raw: string): K | null => {
    if ((keys as readonly string[]).includes(raw)) return raw as K;
    if (raw === "*") throw new Nav("back");
    if (raw === "0") throw new Nav("main");
    return null;
  };
}

export class Dialog {
  private queue: (string | Msg)[] = [];

  constructor(
    readonly call: Call,
    private readonly recordings?: Recordings,
    private readonly now: () => Date = () => new Date(),
  ) {
    recordings?.refreshIfStale();
  }

  /** הודעה שתושמע לפני הקלט הבא */
  say(text: string): this {
    this.queue.push(text);
    return this;
  }

  private strayUntil = 0;

  private take(prompt: string): Msg[] {
    const all = [...this.queue, prompt].flatMap((item) => (typeof item === "string" ? renderText(item, this.recordings) : [item]));
    this.queue = [];
    // כמה הקלטות מערכת נשלחו להשמעה בהנחיה הזו: החיווי היחיד בלוג שהקו מפנה לקבצים ולא מקריא
    const played = all.filter((m) => m.type === "file" && String(m.data).startsWith(`${RECORDINGS_ROOT}/`)).length;
    if (played) console.log(`[ivr] system recordings in prompt=${played} of ${all.length} parts callId=${this.call.callId}`);
    return all;
  }

  /** השמעת הקלטה שמורה (נתיב בלי סיומת) לפני הקלט הבא */
  playback(file: string): this {
    const data = file.replace(/\.wav$/i, "");
    // בפרוטוקול של ימות נקודה ומקף הם מפרידים: נתיב כזה היה מפיל את השיחה, ולכן לא מושמע
    if (/[.\-"'&|=]/.test(data)) console.error("[ivr] recording path cannot be played (reserved character)");
    else this.queue.push({ type: "file", data } as Msg);
    return this;
  }

  /**
   * משמיע את ההודעות ומנתק. תמיד זורק.
   * הניתוק הוא פקודה נפרדת (go_to_folder=hangup): בתוך id_list_message ימות קוראת אותו כמעבר לשלוחה בשם hangup,
   * ומשמיעה "לשלוחה אליה רציתם לעבור אין הגדרות"
   */
  end(text: string): never {
    this.call.id_list_message(this.take(text), { prependToNextAction: true });
    this.call.hangup();
    throw new Error("unreachable");
  }

  /** מעביר לשלוחה בימות. תמיד זורק */
  transfer(folder: string): never {
    this.call.go_to_folder(folder);
    throw new Error("unreachable");
  }

  private async read(messages: Msg[], maxDigits: number, secWait = SEC_WAIT): Promise<string> {
    for (;;) {
      const raw = await this.readOnce(messages, maxDigits, secWait);
      // ימות שולחת מיד עם הספרה האחרונה. מי שמסיימת בסולמית בכל זאת: הסולמית מגיעה כהקשה ריקה לקלט הבא,
      // תוך שניות ספורות. היא נבלעת וההנחיה מושמעת שוב, בלי להיחשב שתיקה או בקשת חזרה
      const stray = !raw && this.strayUntil > Date.now();
      this.strayUntil = 0;
      if (!stray) return raw;
    }
  }

  /**
   * שבת וחג: משמיע את הודעת הסגירה ומנתק. נבדק לפני כל קלט (שיחה שהתחילה לפני הכניסה) ואחריו, כדי
   * שהקשה שהגיעה אחרי הכניסה לא תבצע פעולה
   */
  assertOpen(): void {
    const state = currentClosure(this.now());
    if (!state.closed) return;
    this.queue = [];
    console.log(`[ivr] closed for Shabbat or Yom Tov callId=${this.call.callId}`);
    this.end(closureSpeech(state.closure));
  }

  private async readOnce(messages: Msg[], maxDigits: number, secWait: number): Promise<string> {
    this.assertOpen();
    const value = await this.call.read(messages, "tap", {
      max_digits: maxDigits,
      min_digits: 1,
      sec_wait: secWait,
      allow_empty: true,
      empty_val: EMPTY,
      typing_playback_mode: "No",
      block_asterisk_key: false,
      block_zero_key: false,
      timeout: STEP_TIMEOUT_MS,
    } as Parameters<Call["read"]>[2]);
    this.assertOpen();
    return value === EMPTY || value === undefined ? "" : String(value);
  }

  /**
   * קלט מהמקשים עם המתנה: בלי הקשה ההנחיה מושמעת שוב, בלי הודעת שגיאה ובלי מה שהושמע לפניה,
   * ואחרי ההמתנה החמישית השיחה מנותקת. המונה מקומי: כל הקשה וכל שלב חדש מתחילים מחדש.
   * secret = רק מגוף POST
   */
  private async listen(prompt: string, maxDigits: number, secWait = SEC_WAIT, secret = false): Promise<string> {
    const requireSecure = () => {
      if (secret && !secureTransport(this.call)) this.end("אימות בסיסמה אינו זמין כרגע, לא בוצעה פעולה");
    };
    for (let play = 1; ; play++) {
      requireSecure();
      const raw = await this.read(this.take(prompt), maxDigits, secWait);
      requireSecure();
      if (raw) return raw;
      if (play >= MAX_PLAYS) this.end(G.goodbye);
    }
  }

  /**
   * קלט כללי: parse מחזיר null להקשה שגויה. שלוש הקשות שגויות = חזרה. בלי הקשה: listen,
   * חוץ משלב עם onSilence, שממשיך הלאה אחרי המתנה אחת.
   * back=false: כוכבית עוברת ל-parse (למשל במסך הסיסמה).
   */
  private async ask<T>(
    prompt: string,
    maxDigits: number,
    parse: (raw: string) => T | null,
    { onSilence, secWait }: { onSilence?: T; secWait?: number } = {},
  ): Promise<T> {
    let invalid = 0;
    for (;;) {
      let raw: string;
      if (onSilence === undefined) raw = await this.listen(prompt, maxDigits, secWait);
      else {
        raw = await this.read(this.take(prompt), maxDigits, secWait);
        if (!raw) return onSilence;
      }
      const parsed = parse(raw);
      if (parsed !== null) return parsed;
      if (++invalid >= 3) throw new Nav("back");
      this.say(G.invalid);
    }
  }

  /** תפריט של ספרה אחת. כוכבית = חזרה, אפס = תפריט ראשי (אלא אם הם מבין האפשרויות) */
  async menu<K extends string>(prompt: string, keys: readonly K[]): Promise<K> {
    return this.ask(prompt, 1, digit(keys));
  }

  /** כמו choose, אבל בלי הקשה תוך secWait שניות ממשיכים הלאה (מחזיר null). לסוף השמעה שאין אחריה מה לבחור */
  async chooseOrContinue<K extends string>(lead: string, options: readonly Option<K>[], secWait: number): Promise<K | null> {
    const open = options.filter((o) => o !== false);
    const keys = open.map(([key]) => key);
    const choice = await this.ask<K | "">([lead, ...open.map(([, label]) => label)].join(", "), 1, digit<K>(keys), { onSilence: "", secWait });
    return choice || null;
  }

  /**
   * תפריט שהאפשרויות שלו תלויות במצב: מושמעות ומתקבלות רק הרלוונטיות.
   * tail: סיום ההנחיה; כשאין אף אפשרות, ברירת המחדל היא איך חוזרים
   */
  async choose<K extends string>(lead: string, options: readonly Option<K>[], tail?: string): Promise<K> {
    const open = options.filter((o) => o !== false);
    const end = tail ?? (open.length ? "" : "לחזרה כוכבית");
    return this.menu([lead, ...open.map(([, label]) => label), end].filter(Boolean).join(", "), open.map(([key]) => key));
  }

  /**
   * מספר. אפס הוא ספרה; כוכבית = חזרה. autoSubmit: אורך קבוע, נשלח עם הספרה האחרונה בלי סולמית.
   * zeroToMain: הקשת 0 לבדה (ולא כחלק ממספר) = תפריט ראשי
   */
  async number<T = string>(
    prompt: string,
    maxDigits: number,
    parse: (digits: string) => T | null,
    { autoSubmit = false, zeroToMain = false } = {},
  ): Promise<T> {
    return this.ask(prompt, maxDigits, (raw) => {
      if (autoSubmit && raw.length === maxDigits) this.strayUntil = Date.now() + STRAY_TERMINATOR_MS;
      if (raw.includes("*")) throw new Nav("back");
      if (zeroToMain && raw === "0") throw new Nav("main");
      return /^\d+$/.test(raw) ? parse(raw) : null;
    });
  }

  /** הקשת סוד (סיסמה). מחזיר null על כוכבית. בלי הקשה: listen. לא נרשם בשום לוג */
  async secret(prompt: string): Promise<string | null> {
    const raw = await this.listen(prompt, 128, SEC_WAIT, true);
    return raw.includes("*") ? null : raw;
  }

  /** הקשת סיסמה בכניסה: כוכבית = בקשת עזרה. בלי הקשה: listen. לא נרשם בשום לוג */
  async secretOrHelp(prompt: string): Promise<{ value: string } | "help"> {
    const raw = await this.listen(prompt, 128, SEC_WAIT, true);
    return raw.includes("*") ? "help" : { value: raw };
  }

  /**
   * שלב בתהליך שמנהל בעצמו את כוכבית ואפס (הרשמה): מחזיר את ההקשה כמו שהיא, כולל "*" ו-"0".
   * בלי הקשה: listen. secret = רק מגוף POST ולא נרשם בשום לוג
   */
  async step(prompt: string, maxDigits: number, { secret = false, autoSubmit = false, secWait = SEC_WAIT } = {}): Promise<string> {
    const raw = await this.listen(prompt, maxDigits, secWait, secret);
    this.strayUntil = autoSubmit && raw.length === maxDigits ? Date.now() + STRAY_TERMINATOR_MS : 0;
    return raw;
  }

  /**
   * הקלדת טקסט במקלדת הטלפון של ימות. לא הוקלד דבר: ההנחיה חוזרת כמו ב-listen, ואחרי החמישית ניתוק.
   * null = ימות החזירה טקסט ריק (יציאה מההקלדה)
   */
  async type(prompt: string, keyboard: Keyboard): Promise<string | null> {
    this.strayUntil = 0;
    for (let play = 1; ; play++) {
      const value = await this.readTyped(prompt, keyboard);
      if (value !== undefined && value !== EMPTY) return String(value) || null;
      if (play >= MAX_PLAYS) this.end(G.goodbye);
    }
  }

  private async readTyped(prompt: string, keyboard: Keyboard): Promise<unknown> {
    this.assertOpen();
    const value = await this.call.read(this.take(prompt), "tap", {
      typing_playback_mode: keyboard,
      min_digits: 1,
      max_digits: "",
      sec_wait: TYPING_SEC_WAIT,
      allow_empty: true,
      empty_val: EMPTY,
      block_asterisk_key: false,
      block_zero_key: false,
      timeout: TYPING_TIMEOUT_MS,
    } as unknown as Parameters<Call["read"]>[2]);
    this.assertOpen();
    return value;
  }

  /** הקלטה בלבד, בלי זיהוי דיבור ותמלול. מחזיר את נתיב הקובץ בימות, או null אם לא נקלטה */
  async record(prompt: string, path: string, fileName: string, seconds = { min: 2, max: 120 }): Promise<string | null> {
    // כל מה שצריך להישמע לפני ההקלטה, כולל ההנחיה, נשלח פעם אחת כ-id_list_message משורשר: בשיחת בדיקה הוא
    // נשמע, בעוד שהודעה בתוך ה-read בלבד לא נשמעה. אין להעביר את ההנחיה ל-read (שקט לפני הקלטה) ואין לשכפל אותה בו
    this.assertOpen();
    const spoken = this.take(prompt);
    this.call.id_list_message(spoken, { prependToNextAction: true });
    const value = await this.call.read([{ type: "text", data: SILENT }], "record", {
      path,
      file_name: fileName,
      no_confirm_menu: true,
      save_on_hangup: false,
      min_length: seconds.min,
      max_length: seconds.max,
      timeout: STEP_TIMEOUT_MS * 2,
    } as Parameters<Call["read"]>[2]);
    this.assertOpen();
    const file = String(value ?? "").trim();
    if (!file || file === EMPTY) return null;
    const full = file.includes("/") ? `/${file.replace(/^\/+/, "")}` : `${path}/${file}`;
    return /\.wav$/i.test(full) ? full : `${full}.wav`;
  }
}

/**
 * לולאת תפריט: כוכבית בתוך פעולה חוזרת לתפריט הזה, וכוכבית בתפריט עצמו (choose זורק) חוזרת למעלה.
 * handle שמחזיר "exit" יוצא מהלולאה.
 */
export async function menuLoop<K>(choose: () => Promise<K>, handle: (key: K) => Promise<"exit" | void>): Promise<void> {
  for (;;) {
    const key = await choose();
    try {
      if ((await handle(key)) === "exit") return;
    } catch (err) {
      if (!(err instanceof Nav) || err.to !== "back") throw err;
    }
  }
}
