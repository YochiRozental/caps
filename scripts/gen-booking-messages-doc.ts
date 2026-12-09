/**
 * יוצר את docs/booking-messages.md מתוך הקטלוג המרכזי.
 *   npm run docs:messages                 כותב את הקובץ
 *   npm run docs:messages:check           נכשל (קוד 1) אם הקובץ אינו תואם לקטלוג
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderMessagesDoc } from "../src/lib/booking-messages-doc";

const target = path.join(process.cwd(), "docs", "booking-messages.md");
const content = renderMessagesDoc();
const norm = (s: string) => s.split("\r\n").join("\n");

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    current = "";
  }
  if (norm(current) !== norm(content)) {
    console.error("docs/booking-messages.md אינו מסונכרן עם src/lib/booking-messages.ts. הריצו: npm run docs:messages");
    process.exit(1);
  }
  console.log("docs/booking-messages.md מסונכרן");
} else {
  writeFileSync(target, content, "utf8");
  console.log(`נכתב ${target}`);
}
