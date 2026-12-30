/** נוסחי הסגירה ומסך "האתר סגור". המסך הוא HTML עצמאי: אינו תלוי באפליקציה, בסקריפטים שלה או בהתחברות */
import type { Closure } from "@/lib/shabbat/times";

export interface Greeting {
  title: string;
  /** מה סגור ("... במהלך השבת") ומתי חוזרים */
  during: string;
  back: string;
}

export function greetingFor(closure: Closure | null): Greeting {
  if (!closure) return { title: "שלום", during: "כרגע", back: "נשוב לפעילות בהקדם." };
  const names = closure.holidays;
  const kippur = names.some((n) => n.startsWith("Yom Kippur"));
  const roshHashana = names.some((n) => n.startsWith("Rosh Hashana"));
  const chag = kippur ? "גמר חתימה טובה" : roshHashana ? "שנה טובה" : "חג שמח";
  if (closure.kind === "SHABBAT") return { title: "שבת שלום", during: "במהלך השבת", back: "נשוב לפעילות במוצאי שבת." };
  if (closure.kind === "CHAG") return { title: chag, during: kippur ? "ביום הכיפורים" : "במהלך החג", back: "נשוב לפעילות במוצאי החג." };
  return { title: `שבת שלום ו${chag}`, during: "במהלך השבת והחג", back: "נשוב לפעילות בצאת השבת והחג." };
}

/** הנתיב שהדפדפן שואל אם האתר סגור (ראו gate.ts) */
export const CLOSURE_STATUS_PATH = "/api/closure-status";

export function closedPageHtml(closure: Closure | null): string {
  const g = greetingFor(closure);
  // כל הערכים כאן הם קבועים מהקוד (לא קלט), ולכן אין צורך ב-escape
  return `<!DOCTYPE html>
<html lang="he-IL" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${g.title} | הקפסולה</title>
<style>
  /* המסך עצמאי ולכן טוען את Assistant בעצמו, מ-/brand (פתוח בזמן הסגירה) */
  @font-face{font-family:Assistant;font-weight:200 800;font-display:swap;src:url(/brand/assistant-hebrew.woff2) format("woff2");unicode-range:U+307-308,U+590-5FF,U+200C-2010,U+20AA,U+25CC,U+FB1D-FB4F}
  @font-face{font-family:Assistant;font-weight:200 800;font-display:swap;src:url(/brand/assistant-latin.woff2) format("woff2");unicode-range:U+0000-00FF,U+131,U+152-153,U+2BB-2BC,U+2C6,U+2DA,U+2DC,U+304,U+308,U+329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
  *{box-sizing:border-box;margin:0;padding:0}
  body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#f9f5ef;color:#3d3026;font-family:Assistant,"Segoe UI",Arial,sans-serif;text-align:center}
  main{width:100%;max-width:520px;background:#fff;border:1px solid #efe2d2;border-radius:28px;padding:48px 32px;box-shadow:0 18px 50px rgba(61,48,38,.10)}
  img{width:200px;max-width:70%;height:auto;margin-bottom:28px}
  h1{font-weight:700;font-size:2.4rem;line-height:1.2;margin-bottom:18px}
  .line{width:64px;height:3px;background:#d4b89d;border-radius:2px;margin:0 auto 20px}
  p{font-size:1.125rem;line-height:1.9;color:#695442}
</style>
</head>
<body>
<main>
  <img src="/brand/logo-full.png" alt="הקפסולה">
  <h1>${g.title}</h1>
  <div class="line" aria-hidden="true"></div>
  <p>האתר סגור ${g.during}.<br>${g.back}</p>
</main>
<script>
(function(){
  function check(){
    fetch("${CLOSURE_STATUS_PATH}",{cache:"no-store"}).then(function(r){return r.json()}).then(function(s){
      if(s.closed===false){location.reload();return}
      schedule(s.changesInMs);
    }).catch(function(){schedule()});
  }
  var timer;
  function schedule(ms){clearTimeout(timer);timer=setTimeout(check,Math.min(ms>0?ms+1000:60000,60000))}
  document.addEventListener("visibilitychange",function(){if(!document.hidden)check()});
  addEventListener("pageshow",check);
  check();
})();
</script>
</body>
</html>`;
}
