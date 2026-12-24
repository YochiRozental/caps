import path from "node:path";
import dotenv from "dotenv";
import { expect, test, type Page } from "@playwright/test";

// אינטראקציות מקלדת/חלוניות/גלריה והזמנה מלאה מהיתרה, מול Staging בלבד עם חשבון בדיקה (נתונים מדומים).
// ההזמנה נעשית בתאריך רחוק ומבוטלת בסוף הבדיקה.
dotenv.config({ path: path.join("caps", ".env.staging-test-accounts.local"), quiet: true });
const USER = process.env.STG_TEST_USER1;
const PASS = process.env.STG_TEST_PASSWORD;
test.skip(!USER || !PASS || /localhost/.test(process.env.A11Y_BASE_URL ?? "localhost"), "רץ רק מול Staging עם חשבון בדיקה");
test.describe.configure({ mode: "serial" });

let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ locale: "he-IL", storageState: "test-results/gate-state.json" })).newPage();
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(s);
    });
  });
  await page.goto("/login");
  await page.locator("#login-email").fill(USER!);
  await page.locator("#login-password").fill(PASS!);
  await page.getByRole("button", { name: "התחברות", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
});

const active = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim().slice(0, 40) ?? "");

test("יומן: Tab מגיע ללוח, חצים מזיזים Focus בין ימים, Enter בוחר", async () => {
  await page.goto("/booking");
  const d10 = page.getByRole("button", { name: /10 בדצמבר 2026/ });
  await d10.focus();
  await page.keyboard.press("ArrowRight");
  expect(await active()).toMatch(/(9|11) בדצמבר 2026/);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  expect(await active()).toMatch(/(9|11) בדצמבר 2026/);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /(9|11) בדצמבר 2026/ }).and(page.locator("[aria-pressed=true]"))).toBeVisible();
  // מעבר חודש במקלדת
  await page.getByRole("button", { name: "חודש הבא" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("ינואר 2027").first()).toBeVisible();
});

test("בורר שעות: הקלדה בשדה שעות/דקות מעדכנת את הסיכום, ערך שגוי לא מתקבל", async () => {
  await page.goto("/booking");
  await page.getByRole("button", { name: /21 בדצמבר 2026/ }).click();
  await expect(page.locator("main")).toContainText(/07:00\D+24:00/); // שעות היום נטענו
  const hours = page.getByRole("textbox", { name: "שעות (00–23)" });
  await hours.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("15");
  await page.keyboard.press("Tab");
  await expect(page.locator("main")).toContainText(/15:00\D+16:00/);
  await expect(page.getByTestId("time-field-end")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("time-field-start").click();
  await hours.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("99");
  await page.keyboard.press("Tab");
  await expect(page.getByText(/99:00/)).toHaveCount(0);
});

test("חלונית נגישות כחלונית: Focus נכנס, נלכד, Escape סוגר ומחזיר", async () => {
  await page.goto("/booking");
  const trigger = page.getByRole("button", { name: "תפריט נגישות" });
  await trigger.click();
  const panel = page.getByRole("dialog", { name: /נגישות/ });
  await expect(panel).toBeVisible();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("גלריה: פתיחה, חצים, Escape, Focus חוזר לתמונה", async () => {
  await page.goto("/gallery");
  const thumbs = page.locator("main button:has(img)");
  const n = await thumbs.count();
  test.skip(n === 0, "אין תמונות בגלריה ב-Staging");
  await thumbs.first().click();
  const dlg = page.getByRole("dialog", { name: "תצוגה מוגדלת של תמונה" });
  await expect(dlg).toBeVisible();
  const counter = dlg.locator("[aria-live=polite]");
  const before = await counter.innerText();
  if (n > 1) {
    await page.keyboard.press("ArrowLeft");
    await expect(counter).not.toHaveText(before);
    await page.keyboard.press("ArrowRight");
    await expect(counter).toHaveText(before);
  }
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
  await expect(thumbs.first()).toBeFocused();
});

test("הזמנה מלאה מהיתרה: החזקה, אישור, הופעה ב'ההזמנות שלי', ביטול ושחרור", async () => {
  const bal = async () => (await (await page.request.get("/api/payments/balance")).json()).totalMinutes as number;
  const existing = ((await (await page.request.get("/api/appointments")).json()) as { status: string }[]).filter((a) => a.status !== "CANCELLED");
  const resume = existing.length > 0; // שאריות מריצה קודמת שנקטעה: ממשיכים לביטול
  const before = (await bal()) + (resume ? 60 : 0);
  test.skip(!resume && before < 60, "אין יתרה לבדיקה");
  if (!resume) {
  await page.goto("/booking");
  await page.getByRole("button", { name: /21 בדצמבר 2026/ }).click();
  await expect(page.locator("main")).toContainText(/07:00\D+24:00/);
  const h = page.getByRole("textbox", { name: "שעות (00–23)" });
  // מוצאים משבצת פנויה (ייתכנו הזמנות/החזקות קיימות ב-Staging)
  const cont = page.getByRole("button", { name: "המשך לתשלום" });
  let found = false;
  for (const room of ["קפסולה 3", "קפסולה 4", "קפסולה 2"]) {
    await page.getByRole("button", { name: room, exact: true }).click();
    for (const hh of ["19", "20", "21", "22", "17", "16"]) {
      await page.getByTestId("time-field-start").click();
      await h.click();
      await page.keyboard.press("Control+A");
      await page.keyboard.type(hh);
      await page.keyboard.press("Tab");
      await page.waitForTimeout(700);
      if (await cont.isEnabled()) { found = true; break; }
    }
    if (found) break;
  }
  expect(found, "לא נמצאה משבצת פנויה").toBe(true);
  await page.getByRole("button", { name: "המשך לתשלום" }).click();
  await page.waitForURL(/\/booking\/checkout\//);
  await expect(page.getByText("החדר שמור עבורכם").first()).toBeVisible();
  await page.getByRole("button", { name: /אישור מהיתרה/ }).click();
  await expect(page.getByRole("heading", { name: "ההזמנה אושרה" })).toBeVisible({ timeout: 30_000 });
  expect(await bal()).toBe(before - 60);
  const appts = await (await page.request.get("/api/appointments")).json();
  expect(Array.isArray(appts) && appts.length).toBeGreaterThan(0);
  }
  // ביטול (ההזמנה בעוד כ-18 ימים, מעל חלון הביטול)
  await page.goto("/booking/my");
  await expect(page.getByText(/21\.12|21 בדצמבר/).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("main").getByRole("button", { name: "ביטול", exact: true }).first().click();
  await expect.poll(bal, { timeout: 20_000 }).toBe(before);
});
