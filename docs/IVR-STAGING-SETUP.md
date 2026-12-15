# חיבור קו הטלפון לאתר הבדיקות

לפי הסדר. אין לדלג על שלב 3 לפני שלב 4: כרגע `caps-ivr` פועל מענף `main`, וייתכן ש-`DATABASE_URL` שלו הוא של Production.

## 1. Neon (מסד ה-Staging בלבד)

ב-SQL Editor, בענף של **Staging** (ודאי שזה אותו מסד שמוגדר ב-`DATABASE_URL` של `caps-staging`):

```sql
INSERT INTO "MockProviderRecord" (key, data) VALUES ('environment:test-database', '{"host":"ep-rough-math-b96trr0j","database":"caps_staging"}') ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data;
```

**לעולם לא בענף Production.**

## 2. Render: שירות `caps-staging`

Environment, להוסיף ולשמור:

| משתנה | ערך |
|---|---|
| `IVR_SIMULATED_PAYMENTS` | `true` |

בלעדיו האתר לא יוכל לבטל או להחזיר תשלום בדיקה שנעשה בטלפון. אחרי השמירה: Deploy latest commit.

## 3. Render: שירות `caps-ivr`, משתני סביבה

לשמור בלי לפרוס (Save only).

| משתנה | ערך |
|---|---|
| `DATABASE_URL` | **להחליף** לזה של `caps-staging` |
| `IVR_SHARED_SECRET` | ערך אקראי חדש, 32 תווים לפחות, אותיות וספרות בלבד |
| `AUTH_SECRET` | כמו ב-`caps-staging` |
| `AUTH_URL` | `https://caps-staging-ppb1.onrender.com` |
| `TZ` | `Asia/Jerusalem` |
| `STAGING_GATE_EXTRA_HOSTS` | `hakapsula-ivr.onrender.com` |
| `IVR_TEST_CALLERS` | מספרי הבודקים, מופרדים בפסיקים (`05XXXXXXXX`) |
| `IVR_SIMULATED_PAYMENTS` | `true` |
| `IVR_PAYMENTS_ENABLED` | `true` |
| `ONLINE_BOOKING_PAYMENT_ENABLED` | `true` |
| `ONLINE_SHIFT_PAYMENT_ENABLED` | `true` |
| `SHIFTS_ENABLED` | `true` |
| `PAYMENT_ENVIRONMENT` | `sandbox` |
| `PAYMENT_PROVIDER` וכל ה-`MAKE_*` | כמו ב-`caps-staging` |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_STAGING_ALLOWLIST`, `NEW_USER_ALERT_EMAIL` | כמו ב-`caps-staging` |

אין להגדיר `GROW_ALLOW_LIVE` או `MAKE_LIVE_ENABLED`. בלי `STAGING_GATE_EXTRA_HOSTS` השירות לא יזהה שהוא בסביבת בדיקות ולא יעלה.

## 4. Render: `caps-ivr`, החלפת ענף

Settings → Branch → `staging`. אם לא התחילה פריסה: Manual Deploy → Deploy latest commit.
בלוג צריך להופיע `[ivr] Yemot IVR server listening`.

## 5. ימות המשיח

שלוחה אחת (הראשית של הקו):

```
type=api
api_link=https://hakapsula-ivr.onrender.com/line-<IVR_SHARED_SECRET>
api_log=no
api_url_post=yes
```

- להסיר את ההגדרות של שלוחות ה-API הישנות (`check-`, `booking-`, `not-registered-`): הכתובות האלה כבר לא קיימות.
- תיקיית ההקלטות `/99/inquiries` נוצרת בהקלטה הראשונה; אם לא, ליצור אותה ידנית.
- השירות בתוכנית החינמית נרדם: השיחה הראשונה אחרי הפסקה עלולה להיכשל. לפני בדיקה לפתוח את כתובת השירות בדפדפן ולחכות כדקה.

## 6. משתמש בדיקה

באתר הבדיקות: לקוח מאושר שהטלפון שלו נמצא ב-`IVR_TEST_CALLERS`, עם **סיסמה בספרות** (אפשר דרך כרטיס הלקוח → "סיסמה זמנית בספרות"), מגדר, והצהרת 18.

## 7. בדיקה ראשונה (יכולות ימות שטרם אומתו)

אל תקישי סיסמה אמיתית לפני שבדקת שביומני ימות ההקשות לא נשמרות.

1. התחברות בסיסמה (בודק `api_url_post`).
2. כוכבית ואפס בתפריט.
3. הרשמה ממספר בודק שאינו רשום (זיהוי דיבור).
4. שלוחה 9 → 2: הקלטה והודעה, ובדיקה שהפנייה מופיעה באתר תחת "פניות מהקו".

אם משהו נכשל, לשלוח לי את השעה של השיחה ואת מה שנשמע.

## אופציונלי

`YEMOT_DOWNLOAD_API_KEY` ב-`caps-staging`: האזנה להקלטות בנגן, בכרטיס המשתמש (שם פרטי ושם משפחה מההרשמה בטלפון) ובמסך "פניות מהקו". מפתח קבוע ייעודי מ-https://www.call2all.co.il/firewall, מוגבל להורדת קבצים (`DownloadFile`) בלבד. אסור להשתמש בו לדבר אחר, ואין להשתמש כאן במפתח של `GetIVR2Dir` (`YEMOT_RECORDINGS_API_KEY`), במפתח הזיהוי של הקו או בטוקן שיחות האישור (`YEMOT_API_TOKEN`). הגישה: מנהלים בלבד, דרך השרת; הטוקן לא מגיע לדפדפן; הנתיב נקרא מהמסד ומוגבל לקובצי `/99/inquiries/*.wav`.

`YEMOT_RECORDINGS_API_KEY` ב-`caps-ivr` (רק כשרוצים להחליף הקראה בהקלטות, ראו [IVR-RECORDINGS.md](IVR-RECORDINGS.md)): מפתח קבוע מ-https://www.call2all.co.il/firewall, מוגבל לשירות `GetIVR2Dir` בלבד. לא להשתמש בסיסמת המערכת ולא במפתח מלא.

## לוגים ומידע רגיש

**חובה בכל שלוחת API** (בקובץ `ext.ini` של השלוחה): `api_log=no`. בלעדיה ימות שומרת ב-`Log/LogApi.ymgr` כל בקשה ותשובה בטקסט גלוי, כולל סיסמה, זהות, קודי אימות וכתובת הקו עם הסוד. מקור: https://f2.freeivr.co.il/topic/56

**בדיקה** (בנתוני בדיקה בלבד): רושמים את גודל `LogApi.ymgr` ומועד עדכונו, מחייגים ומקישים, ומוודאים ששניהם לא השתנו.

**לוגים ישנים:** מוחקים בממשק הניהול של ימות את `Log/LogApi.ymgr`, את `Log/STT_FALLBACK-*.ymgr` ואת `Api/voice_log.ini`, ואז מרוקנים את סל המיחזור. אחר כך מחליפים את `IVR_SHARED_SECRET` (ב-Render וב-`api_link`, לפי נוהל הפריסה) ואת כל סיסמה שהוקשה בקו.

**לא ניתן לאימות:** האם ימות שומרת הקשות במערכות פנימיות, וכמה זמן. יש לקבל תשובה בכתב לפני מעבר לייצור.

**הלוגים שלנו** (Render): מזהה שיחה, שלב, סטטוס, זמן תשובה, סוג זיהוי, סוג שגיאה ומיקום בקוד. בלי טלפון, קלט, שמות או כתובת (נבדק אוטומטית).

## הקלטות שם של הרשמה שלא הושלמה

משתמש נוצר רק בהסכמה הסופית, אבל הקלטות השם נשמרות בימות (`99/inquiries`, שמות `name…`) כבר בזמן ההרשמה. ניתוק באמצע משאיר אותן בלי משתמש.

```powershell
$env:DATABASE_URL = "<מסד Staging>"; $env:YEMOT_API_KEY = "<מפתח ימות לקריאה>"; npx tsx scripts/ivr-orphan-recordings.ts --hours=24
```

הסקריפט רק מציג (קבצים שאין להם פנייה במסד וישנים מ-24 שעות). את המחיקה עושים ידנית בממשק הניהול של ימות, תיקייה `99/inquiries`. מחיקה אוטומטית דורשת מפתח עם הרשאת כתיבה, וטרם אושרה. ימות שומרת גם עותקים בפח (`Trash/ApiRecord`), שאינם בשליטתנו.

## איפוס מגבלת ההרשמה למספר בדיקה אחד

ב-Neon, במסד `caps_staging` בלבד, עם המספר בפורמט `05XXXXXXXX`:

```sql
DELETE FROM "PinThrottle"
WHERE "scope" = 'PHONE_REGISTER'
  AND "subject" = encode(sha256('phone-register:05XXXXXXXX'::bytea), 'hex');
```

