import "dotenv/config";
import { createIvrApp } from "@/ivr/app";
import { readLineConfig } from "@/ivr/config";
import { lineHandler } from "@/ivr/flows/entry";

const secret = process.env.IVR_SHARED_SECRET;
if (!secret) {
  throw new Error(
    "IVR_SHARED_SECRET לא מוגדר ב-.env. יש להגדיר מחרוזת סודית אקראית כדי שרק ימות המשיח יוכל לקרוא לנתיב הזה."
  );
}

// כשל סגור: קונפיגורציה אסורה (למשל תשלום מדומה מחוץ לבדיקות) מפילה את העלייה
const config = readLineConfig();
const app = createIvrApp({ secret, line: lineHandler(config) });

const port =
  Number(process.env.PORT) ||
  Number(process.env.IVR_PORT) ||
  3001;
app.listen(port, () => {
  console.log(`[ivr] Yemot IVR server listening on port ${port}`);
  // הנתיב כולל את IVR_SHARED_SECRET, ולכן לא מודפס ללוג. מציגים רק את התבנית
  console.log(`[ivr] שלוחת API אחת (api_url_post=yes) -> http://<your-domain>:${port}/line-<IVR_SHARED_SECRET>`);
  console.log(`[ivr] testers=${config.testers ? config.testers.size : "unrestricted"} simulatedPayments=${config.simulate}`);
});
