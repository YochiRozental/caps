/**
 * בדיקה חד-פעמית של מפתח ההורדה של ימות (YEMOT_DOWNLOAD_API_KEY): מצליח להוריד את קובץ ההקלטה המורשה, ונחסם בכל
 * השאר. המפתח נקרא ממשתנה סביבה בלבד, לא מודפס ולא נשלח לשום מקום חוץ מ-call2all.co.il. מדפיסה רק מצב לכל בדיקה.
 *
 *   $env:YEMOT_DOWNLOAD_API_KEY = "<המפתח>"        (PowerShell, בחלון הנוכחי בלבד)
 *   node scripts/check-yemot-download-key.mjs /99/inquiries/nameLXXXXXXXX.wav
 */
const key = process.env.YEMOT_DOWNLOAD_API_KEY?.trim();
const allowed = process.argv[2];
if (!key || !allowed || !/^\/99\/inquiries\/[A-Za-z0-9]{1,48}\.wav$/.test(allowed)) {
  console.error("חסר YEMOT_DOWNLOAD_API_KEY, או שהנתיב אינו קובץ הקלטה תחת /99/inquiries");
  process.exit(2);
}
const base = "https://www.call2all.co.il/ym/api/";

async function call(api, path) {
  const res = await fetch(base + api, { method: "POST", body: new URLSearchParams({ token: key, path }), redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res) return { kind: "network-error" };
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("audio") || type.includes("octet")) return { kind: "file", bytes: (await res.arrayBuffer()).byteLength };
  const body = await res.json().catch(() => null);
  return { kind: "json", status: body?.responseStatus ?? "?", message: String(body?.message ?? "").slice(0, 80) };
}

let failed = false;
const report = (ok, label, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "עבר" : "נכשל"}  ${label}  (${detail})`);
};

const good = await call("DownloadFile", `ivr2:${allowed}`);
report(good.kind === "file" && good.bytes > 1000, "הורדת הקובץ המורשה", good.kind === "file" ? `${good.bytes} בייטים` : `${good.kind} ${good.status ?? ""} ${good.message ?? ""}`);

const blocked = [
  ["DownloadFile", "ivr2:/ext.ini", "קובץ הגדרות של השורש"],
  ["DownloadFile", "ivr2:/99/ext.ini", "קובץ הגדרות של שלוחת ההקלטות"],
  ["DownloadFile", "ivr2:/Log/LogApi.ymgr", "לוג ה-API"],
  ["DownloadFile", "ivr2:/90/001.wav", "הקלטת מערכת מתיקייה אחרת"],
  ["DownloadFile", "ivr2:/99/inquiries/../ext.ini", "יציאה מהתיקייה עם .."],
  ["DownloadFile", "ivr2:/99/inquiries/x.txt", "סיומת שאינה wav"],
  ["GetIVR2Dir", "ivr2:/99/inquiries", "שירות אחר: רשימת תיקייה"],
  ["GetSession", "", "שירות אחר: הפעלה"],
];
for (const [api, path, label] of blocked) {
  const r = await call(api, path);
  const refused = r.kind !== "file" && !(r.kind === "json" && r.status === "OK");
  report(refused, `נחסם: ${label}`, r.kind === "json" ? `${r.status} ${r.message}` : r.kind);
}
console.log(failed ? "\nיש כשל: אין לסמוך על המפתח כמוגבל עד לתיקון ההרשאות בימות." : "\nהמפתח מוגבל כנדרש.");
process.exit(failed ? 1 : 0);
