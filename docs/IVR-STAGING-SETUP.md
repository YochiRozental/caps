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

`YEMOT_API_TOKEN` ב-`caps-staging`: האזנה להקלטות מתוך מסך "פניות מהקו".

`YEMOT_RECORDINGS_API_KEY` ב-`caps-ivr` (רק כשרוצים להחליף הקראה בהקלטות, ראו [IVR-RECORDINGS.md](IVR-RECORDINGS.md)): מפתח קבוע מ-https://www.call2all.co.il/firewall, מוגבל לשירות `GetIVR2Dir` בלבד. לא להשתמש בסיסמת המערכת ולא במפתח מלא.
