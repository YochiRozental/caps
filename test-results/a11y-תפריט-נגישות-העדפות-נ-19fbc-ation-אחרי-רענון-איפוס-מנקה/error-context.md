# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: a11y.spec.ts >> תפריט נגישות >> העדפות נשמרות ב-localStorage וחלות לפני hydration אחרי רענון; איפוס מנקה
- Location: e2e\a11y.spec.ts:81:3

# Error details

```
Test timeout of 60000ms exceeded.
```

```
Error: locator.click: Test timeout of 60000ms exceeded.
Call log:
  - waiting for getByTestId('a11y-fab')
    - locator resolved to <button type="button" aria-expanded="false" aria-haspopup="dialog" data-testid="a11y-fab" aria-label="תפריט נגישות" class="a11y-fab w-12 h-12 rounded-full flex items-center justify-center text-white bg-linear-to-b from-brand-500 to-brand-700 shadow-brand ring-2 ring-white hover:from-brand-600 hover:to-brand-800 transition-colors">…</button>
  - attempting click action
    2 × waiting for element to be visible, enabled and stable
      - element is visible, enabled and stable
      - scrolling into view if needed
      - done scrolling
      - <nextjs-portal></nextjs-portal> from <script data-nextjs-dev-overlay="true">…</script> subtree intercepts pointer events
    - retrying click action
    - waiting 20ms
    2 × waiting for element to be visible, enabled and stable
      - element is visible, enabled and stable
      - scrolling into view if needed
      - done scrolling
      - <nextjs-portal></nextjs-portal> from <script data-nextjs-dev-overlay="true">…</script> subtree intercepts pointer events
    - retrying click action
      - waiting 100ms
    111 × waiting for element to be visible, enabled and stable
        - element is visible, enabled and stable
        - scrolling into view if needed
        - done scrolling
        - <nextjs-portal></nextjs-portal> from <script data-nextjs-dev-overlay="true">…</script> subtree intercepts pointer events
      - retrying click action
        - waiting 500ms
    - waiting for element to be visible, enabled and stable
    - element is visible, enabled and stable
    - scrolling into view if needed
    - done scrolling

```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - link "דילוג לתוכן הראשי" [ref=e2] [cursor=pointer]:
    - /url: "#main-content"
  - generic [ref=e7]:
    - text: האתר בהרצה. תודה על הסבלנות! ניתן ליצור קשר במספר
    - link "0534841223" [ref=e8] [cursor=pointer]:
      - /url: tel:0534841223
  - generic [ref=e9]:
    - complementary [ref=e10]:
      - generic [ref=e11]:
        - link [ref=e12] [cursor=pointer]:
          - /url: /
          - img "הקפסולה — קליניקות להשכרה לפי שעה" [ref=e13]
        - button "כווץ תפריט" [ref=e14] [cursor=pointer]
      - navigation "ניווט ראשי" [ref=e18]:
        - link "דף הבית" [ref=e19] [cursor=pointer]:
          - /url: /
        - link "גלריה" [ref=e23] [cursor=pointer]:
          - /url: /gallery
        - link "מחירון" [ref=e27] [cursor=pointer]:
          - /url: /pricing
        - link "הזמנת קליניקה" [ref=e31] [cursor=pointer]:
          - /url: /booking
        - link "צור קשר" [ref=e35] [cursor=pointer]:
          - /url: "#contact"
      - generic [ref=e40]:
        - link "התחברות" [ref=e41] [cursor=pointer]:
          - /url: /login
        - link "הרשמה" [ref=e42] [cursor=pointer]:
          - /url: /register
    - generic [ref=e43]:
      - main [ref=e44]:
        - generic [ref=e45]:
          - generic [ref=e51]:
            - paragraph [ref=e52]: ברוכים הבאים
            - paragraph [ref=e53]: הקפסולה
            - paragraph [ref=e54]: הבית שלך לפגישות עסקיות — חדרי קליניקה מוקפדים, זמינים בכמה לחיצות.
          - generic [ref=e56]:
            - heading "התחברות" [level=1] [ref=e57]
            - paragraph [ref=e58]: ברוכים השבים! התחברו כדי לקבוע ולנהל הזמנות.
            - generic [ref=e59]:
              - generic [ref=e60]:
                - generic [ref=e61]: אימייל
                - textbox "אימייל" [ref=e62]
              - generic [ref=e63]:
                - generic [ref=e64]: סיסמה
                - generic [ref=e65]:
                  - textbox "סיסמה" [ref=e66]
                  - button "הצגת סיסמה" [ref=e67]
                - paragraph [ref=e70]:
                  - link "שכחתי סיסמה" [ref=e71] [cursor=pointer]:
                    - /url: /forgot-password
              - button "התחברות" [ref=e72] [cursor=pointer]
              - paragraph [ref=e73]:
                - text: אין לך חשבון?
                - link "הרשמה" [ref=e74] [cursor=pointer]:
                  - /url: /register
      - generic [ref=e77]:
        - generic [ref=e78]:
          - paragraph [ref=e79]: צור קשר
          - heading "נשמח לשמוע מכם" [level=2] [ref=e80]
          - paragraph [ref=e81]: "השאירו הודעה ונחזור אליכם בהקדם, או פנו אלינו ישירות:"
          - list [ref=e82]:
            - listitem [ref=e83]:
              - generic [ref=e87]:
                - generic [ref=e88]: מייל
                - link "info@caps.co.il" [ref=e89] [cursor=pointer]:
                  - /url: mailto:info@caps.co.il
            - listitem [ref=e90]:
              - generic [ref=e94]:
                - generic [ref=e95]: טלפון
                - link "083130541" [ref=e96] [cursor=pointer]:
                  - /url: tel:083130541
            - listitem [ref=e97]:
              - generic [ref=e101]:
                - generic [ref=e102]: כתובת
                - link "מודיעין עילית" [ref=e103] [cursor=pointer]:
                  - /url: https://www.google.com/maps/search/?api=1&query=%D7%9E%D7%95%D7%93%D7%99%D7%A2%D7%99%D7%9F%20%D7%A2%D7%99%D7%9C%D7%99%D7%AA
        - generic [ref=e104]:
          - generic [ref=e105]:
            - textbox "שם מלא" [ref=e106]
            - textbox "טלפון" [ref=e107]:
              - /placeholder: טלפון *
          - textbox "אימייל" [ref=e108]:
            - /placeholder: אימייל *
          - textbox "הודעה" [ref=e109]
          - generic [ref=e110] [cursor=pointer]:
            - checkbox "אני מאשר/ת קבלת דיוור ועדכונים, ניתן להסיר את עצמי מרשימת הדיוור בכל עת. אישור זה אינו חובה." [ref=e111]
            - generic [ref=e112]: אני מאשר/ת קבלת דיוור ועדכונים, ניתן להסיר את עצמי מרשימת הדיוור בכל עת. אישור זה אינו חובה.
          - paragraph [ref=e113]:
            - text: הפרטים נאספים לצורך מענה לפנייה, ויהיו נגישים להנהלת הקפסולה ולספק הדואר האלקטרוני שדרכו נשלחת הפנייה. אין חובה חוקית למסור אותם, אך בלי טלפון או אימייל לא נוכל לחזור אליכם. ניתן לבקש לעיין במידע, לתקנו או למחקו בהתאם לדין. פרטים נוספים ב
            - link "מדיניות הפרטיות (נפתח בכרטיסייה חדשה)" [ref=e114] [cursor=pointer]:
              - /url: /privacy
              - text: מדיניות הפרטיות
              - generic [ref=e115]: (נפתח בכרטיסייה חדשה)
            - text: .
          - button "שליחת הודעה" [ref=e116]
      - contentinfo [ref=e117]:
        - generic [ref=e118]:
          - generic [ref=e119]: הקפסולה
          - generic [ref=e120]: הבית שלך לפגישות עסקיות · מערכת ניהול קליניקות
        - navigation "מידע משפטי" [ref=e121]:
          - list [ref=e122]:
            - listitem [ref=e123]:
              - link "תקנון ותנאי שימוש" [ref=e124] [cursor=pointer]:
                - /url: /terms
            - listitem [ref=e125]:
              - link "מדיניות פרטיות" [ref=e126] [cursor=pointer]:
                - /url: /privacy
            - listitem [ref=e127]:
              - link "מדיניות ביטולים והחזרים" [ref=e128] [cursor=pointer]:
                - /url: /cancellation-policy
            - listitem [ref=e129]:
              - link "הצהרת נגישות" [ref=e130] [cursor=pointer]:
                - /url: /accessibility
            - listitem [ref=e131]:
              - link "ביטול עסקה" [ref=e132] [cursor=pointer]:
                - /url: /cancel-transaction
  - button "תפריט נגישות" [ref=e133]
  - generic [ref=e140] [cursor=pointer]:
    - button "Open Next.js Dev Tools" [ref=e141]
    - generic [ref=e145]:
      - button "Open issues overlay" [ref=e146]:
        - generic [ref=e147]:
          - generic [aria-hidden] [ref=e148]: "2"
          - generic [ref=e149]: "3"
        - generic [ref=e150]:
          - text: Issue
          - generic [aria-hidden] [ref=e151]: s
      - button "Collapse issues badge" [ref=e152]
  - alert [ref=e155]
```

# Test source

```ts
  1   | import { expect, test, type Page } from "@playwright/test";
  2   | 
  3   | const AXE_PATH = require.resolve("axe-core/axe.min.js");
  4   | 
  5   | // דפים ציבוריים שאינם דורשים DB
  6   | const PAGES = ["/", "/login", "/register", "/forgot-password", "/accessibility"];
  7   | 
  8   | const a11yAttrs = (page: Page) =>
  9   |   page.evaluate(() => [...document.documentElement.attributes].filter((a) => a.name.startsWith("data-a11y")).map((a) => `${a.name}=${a.value}`));
  10  | 
  11  | async function axe(page: Page, opts: { disable?: string[] } = {}) {
  12  |   await page.addScriptTag({ path: AXE_PATH });
  13  |   return page.evaluate(async (disable) => {
  14  |     // @ts-expect-error axe נטען ל-window
  15  |     const r = await window.axe.run(document, {
  16  |       runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
  17  |       rules: Object.fromEntries(disable.map((id) => [id, { enabled: false }])),
  18  |     });
  19  |     return r.violations.map((v: { id: string; impact: string; nodes: { target: unknown }[] }) => ({
  20  |       id: v.id,
  21  |       impact: v.impact,
  22  |       nodes: v.nodes.length,
  23  |       sample: v.nodes.slice(0, 2).map((n) => String(n.target)),
  24  |     }));
  25  |   }, opts.disable ?? []);
  26  | }
  27  | 
  28  | async function openMenu(page: Page) {
> 29  |   await page.getByTestId("a11y-fab").click();
      |                                      ^ Error: locator.click: Test timeout of 60000ms exceeded.
  30  |   await expect(page.getByTestId("a11y-panel")).toBeVisible();
  31  | }
  32  | 
  33  | test.describe("ברירת מחדל", () => {
  34  |   test("אין התאמות חזותיות ללא בחירה", async ({ page }) => {
  35  |     await page.goto("/login");
  36  |     expect(await a11yAttrs(page)).toEqual([]);
  37  |     await expect(page.getByTestId("a11y-fab")).toBeVisible();
  38  |   });
  39  | 
  40  |   test("skip link: ה-Tab הראשון מגיע אליו ומעביר ל-main", async ({ page }) => {
  41  |     await page.goto("/login");
  42  |     await page.keyboard.press("Tab");
  43  |     const skip = page.getByRole("link", { name: "דילוג לתוכן הראשי" });
  44  |     await expect(skip).toBeFocused();
  45  |     await expect(skip).toBeInViewport();
  46  |     await page.keyboard.press("Enter");
  47  |     await expect(page.locator("#main-content")).toBeFocused();
  48  |   });
  49  | 
  50  |   for (const path of PAGES) {
  51  |     test(`axe (ללא ניגודיות — חוב מתועד) ${path}`, async ({ page }) => {
  52  |       await page.goto(path);
  53  |       const v = await axe(page, { disable: ["color-contrast"] });
  54  |       expect(v, JSON.stringify(v, null, 1)).toEqual([]);
  55  |     });
  56  |   }
  57  | });
  58  | 
  59  | test.describe("תפריט נגישות", () => {
  60  |   test("מקלדת: פתיחה, Escape מחזיר Focus לכפתור", async ({ page }) => {
  61  |     await page.goto("/login");
  62  |     const fab = page.getByTestId("a11y-fab");
  63  |     await fab.focus();
  64  |     await page.keyboard.press("Enter");
  65  |     await expect(page.getByTestId("a11y-panel")).toBeVisible();
  66  |     await expect(page.getByTestId("a11y-panel").locator(":focus")).toHaveCount(1);
  67  |     await page.keyboard.press("Escape");
  68  |     await expect(page.getByTestId("a11y-panel")).toBeHidden();
  69  |     await expect(fab).toBeFocused();
  70  |   });
  71  | 
  72  |   test("Tab לכוד בתוך הפאנל", async ({ page }) => {
  73  |     await page.goto("/login");
  74  |     await openMenu(page);
  75  |     for (let i = 0; i < 14; i++) {
  76  |       await page.keyboard.press("Tab");
  77  |       expect(await page.getByTestId("a11y-panel").locator(":focus").count()).toBe(1);
  78  |     }
  79  |   });
  80  | 
  81  |   test("העדפות נשמרות ב-localStorage וחלות לפני hydration אחרי רענון; איפוס מנקה", async ({ page }) => {
  82  |     await page.goto("/login");
  83  |     await openMenu(page);
  84  |     for (const sw of await page.getByRole("switch").all()) await sw.click();
  85  |     await page.getByRole("button", { name: "הגדלת טקסט" }).click();
  86  |     await page.getByRole("button", { name: "הגדלת טקסט" }).click();
  87  |     expect(await a11yAttrs(page)).toEqual(
  88  |       expect.arrayContaining(["data-a11y-contrast=high", "data-a11y-links=on", "data-a11y-focus=strong", "data-a11y-motion=reduce", "data-a11y-text=125"]),
  89  |     );
  90  |     await page.reload({ waitUntil: "domcontentloaded" });
  91  |     expect((await a11yAttrs(page)).length).toBe(5);
  92  |     await openMenu(page);
  93  |     await page.getByTestId("a11y-reset").click();
  94  |     expect(await a11yAttrs(page)).toEqual([]);
  95  |     expect(await page.evaluate(() => localStorage.getItem("caps-a11y-v1"))).toBeNull();
  96  |   });
  97  | 
  98  |   test("מכבד prefers-reduced-motion ו-prefers-contrast של המערכת", async ({ page }) => {
  99  |     await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
  100 |     await page.goto("/login");
  101 |     expect(await a11yAttrs(page)).toEqual(expect.arrayContaining(["data-a11y-motion=reduce", "data-a11y-contrast=high"]));
  102 |     // בחירה מפורשת "כבוי" גוברת על העדפת המערכת
  103 |     await openMenu(page);
  104 |     await page.getByRole("switch", { name: /הפחתת תנועה/ }).click();
  105 |     expect(await a11yAttrs(page)).not.toContain("data-a11y-motion=reduce");
  106 |   });
  107 | 
  108 |   test("קישור להצהרת נגישות", async ({ page }) => {
  109 |     await page.goto("/login");
  110 |     await openMenu(page);
  111 |     await page.getByRole("link", { name: "הצהרת נגישות" }).click();
  112 |     await expect(page).toHaveURL(/\/accessibility$/);
  113 |   });
  114 | 
  115 |   for (const path of PAGES) {
  116 |     test(`ניגודיות מוגברת + טקסט 150%: axe מלא כולל color-contrast ${path}`, async ({ page }) => {
  117 |       await page.addInitScript(() => localStorage.setItem("caps-a11y-v1", JSON.stringify({ contrast: true, text: 150 })));
  118 |       await page.goto(path);
  119 |       const v = await axe(page);
  120 |       expect(v, JSON.stringify(v, null, 1)).toEqual([]);
  121 |     });
  122 |   }
  123 | });
  124 | 
  125 | test.describe("הגדלת טקסט 200% — אין גלישה והפעולות נגישות", () => {
  126 |   for (const vp of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
  127 |     test(`${vp.width}px`, async ({ page }) => {
  128 |       await page.setViewportSize(vp);
  129 |       await page.addInitScript(() => localStorage.setItem("caps-a11y-v1", JSON.stringify({ text: 200 })));
```