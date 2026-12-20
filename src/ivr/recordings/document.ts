import { FOLDERS, RECORDED_MESSAGES, RECORDINGS_ROOT } from "@/ivr/recordings/catalog";

const INTRO = `# הקלטות המערכת בקו הטלפון

נוצר מתוך \`src/ivr/recordings/catalog.ts\`. לא לערוך ידנית.

## איך מחליפים הקראה בהקלטה

1. בממשק הניהול של ימות המשיח יוצרים את התיקייה \`${RECORDINGS_ROOT.slice(1)}\` ובתוכה את תיקיית הנושא (למשל \`${RECORDINGS_ROOT.slice(1)}/2\`).
2. מעלים או מקליטים קובץ בשם המספר שבטבלה, למשל \`001.wav\`, עם הנוסח שלידו.
3. קובץ חדש נכנס לשימוש תוך כ-5 דקות (ובשיחה שאחרי טעינת הרשימה). החלפת קובץ קיים באותו שם נכנסת מיד.
4. חזרה להקראה: מוחקים את הקובץ וממתינים 5 דקות. בזמן ההמתנה אותה הודעה עלולה לא להישמע, ולכן לעדכון נוסח עדיף להחליף ולא למחוק.

- אין צורך בפריסה או בשינוי קוד. ההקלטה משנה רק את מה שנשמע, לא את המקשים ולא את התהליך: חובה לומר את אותם מקשים.
- נתונים משתנים (שמות, תאריכים, שעות, מחירים, יתרות) מוקראים תמיד, לפני ההקלטה או אחריה.
- תקנון, מדיניות והודעות פרטיות מוקראים תמיד מהנוסח המאושר באתר ואינם ניתנים להחלפה.
- הקלטות לקוחות (שמות ופניות) נשמרות ב-\`99/inquiries\` ואינן חלק מהרשימה.
- ימות משנה את שם הקובץ בהעלאה (000, 001, ...) ושומרת את השם המקורי בכותרת. הקו מזהה את ההודעה לפי הכותרת, ולכן מעלים קובץ בשם שבטבלה ואין צורך לשנות אותו אחר כך.
- דרוש בשירות הקו המשתנה \`YEMOT_RECORDINGS_API_KEY\`. בלעדיו הכול מוקרא.
`;

/** ההקלטות שנוספו עם תיקוני הניווט ברשימות, מרוכזות להפקה */
const NAVIGATION_IDS = [
  "payments.requestCancelOption",
  "payments.usedOrExpiredOption",
  "payments.repeat3",
  "sessions.previousSession",
  "info.previousSection",
  "info.sectionByNumber",
  "payments.cardsMenuNoCancel",
];

function navigationList(): string {
  const rows = NAVIGATION_IDS.map((id) => {
    const m = RECORDED_MESSAGES.find((x) => x.id === id)!;
    return `| \`${m.file.slice(1)}.wav\` | ${m.text} |`;
  });
  return `\n## הקלטות שנוספו לניווט ברשימות\n\n| נתיב | נוסח |\n|---|---|\n${rows.join("\n")}\n`;
}

export function recordingsDocument(): string {
  const tables = FOLDERS.map(
    (f) =>
      `\n## ${f.title}: תיקייה \`${RECORDINGS_ROOT.slice(1)}/${f.folder}\`\n\n| קובץ | מזהה | נוסח |\n|---|---|---|\n` +
      f.entries.map(([n, id, text]) => `| \`${String(n).padStart(3, "0")}.wav\` | \`${f.key}.${id}\` | ${text} |`).join("\n") +
      "\n",
  );
  return INTRO + navigationList() + tables.join("");
}
