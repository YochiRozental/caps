import type { Msg } from "yemot-router2";
import { clean, toMessages } from "@/ivr/say";
import { RECORDED_MESSAGES } from "@/ivr/recordings/catalog";
import type { Recordings } from "@/ivr/recordings/store";

const BY_TEXT = new Map(RECORDED_MESSAGES.map((m) => [clean(m.text), m.file]));

/**
 * טקסט להודעות: משפט קבוע מהקטלוג שיש לו קובץ מושמע כהקלטה, וכל השאר (כולל נתונים דינמיים) מוקרא.
 * ההתאמה רק על רצף שלם בין פסיקים, ומעדיפה את הארוך ביותר.
 */
export function renderText(text: string, recordings?: Recordings): Msg[] {
  if (!recordings) return toMessages(text);
  const parts = text.split(/,\s*/);
  const messages: Msg[] = [];
  let spoken: string[] = [];
  const flush = () => {
    if (spoken.length) messages.push(...toMessages(spoken.join(", ")));
    spoken = [];
  };
  for (let i = 0; i < parts.length; ) {
    let end = parts.length;
    let file: string | undefined;
    for (; end > i; end--) {
      const found = BY_TEXT.get(clean(parts.slice(i, end).join(", ")));
      if (found && recordings.has(found)) {
        file = found;
        break;
      }
    }
    if (file) {
      flush();
      messages.push({ type: "file", data: file } as Msg);
      i = end;
    } else spoken.push(parts[i++]);
  }
  flush();
  return messages;
}
