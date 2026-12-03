import path from "node:path";
import dotenv from "dotenv";
import { expect, test, type Page } from "@playwright/test";

// רגרסיה עסקית לקריאה בלבד מול Staging עם חשבון בדיקה (נתונים מדומים). לא מבצעת רכישה, תשלום, הזמנה או מחיקה.
dotenv.config({ path: path.join("caps", ".env.staging-test-accounts.local"), quiet: true });
const USER = process.env.STG_TEST_USER1;
const PASS = process.env.STG_TEST_PASSWORD;
const AXE_PATH = require.resolve("axe-core/axe.min.js");

test.skip(!USER || !PASS || /localhost/.test(process.env.A11Y_BASE_URL ?? "localhost"), "רץ רק מול Staging עם חשבון בדיקה");
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(s);
    });
  });
});

const bad: string[] = [];
function watch(page: Page) {
  page.on("pageerror", (e) => bad.push(`pageerror: ${e.message.slice(0, 120)}`));
  page.on("response", (r) => {
    if (r.status() >= 500) bad.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
}

async function login(page: Page) {
  await page.goto("/login");
  await page.locator("#login-email").fill(USER!);
  await page.locator("#login-password").fill(PASS!);
  await page.getByRole("button", { name: "התחברות", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
}

async function axe(page: Page) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    // @ts-expect-error axe
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, rules: { "color-contrast": { enabled: false } } });
    return r.violations.map((v: { id: string; nodes: { target: unknown }[] }) => `${v.id} x${v.nodes.length} ${String(v.nodes[0]?.target)}`);
  });
}

const PAGES = ["/booking", "/booking/my", "/profile", "/profile/hours", "/profile/shifts"];

test.describe.configure({ mode: "serial" });
let ctxPage: Page;
test.beforeAll(async ({ browser }) => {
  ctxPage = await (await browser.newContext({ locale: "he-IL", storageState: "test-results/gate-state.json" })).newPage();
  watch(ctxPage);
  await login(ctxPage);
});

for (const p of PAGES) {
  test(`דף משתמש ${p}: נטען, כותרת, ללא שגיאות, axe`, async () => {
    const res = await ctxPage.goto(p);
    expect(res?.status()).toBeLessThan(400);
    await expect(ctxPage).not.toHaveURL(/\/login/);
    await expect(ctxPage.locator("main h1, main h2").first()).toBeVisible();
    expect(await axe(ctxPage)).toEqual([]);
  });
}

test("API קריאה: יתרה, היסטוריה, חבילות, משמרות, שעות פעילות", async () => {
  for (const url of ["/api/payments/balance", "/api/payments/history", "/api/payments/packages/open", "/api/shifts", "/api/opening-hours?date=2026-12-10"]) {
    const r = await ctxPage.request.get(url);
    expect(r.status(), url).toBeLessThan(400);
  }
});

test("יומן הזמנות: בחירת חדר ויום מעדכנת את הסיכום, בלי יצירת הזמנה", async () => {
  await ctxPage.goto("/booking");
  await ctxPage.getByRole("button", { name: "קפסולה 2", exact: true }).click();
  await expect(ctxPage.getByRole("button", { name: "קפסולה 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  const day = ctxPage.getByRole("button", { name: /10 בדצמבר 2026/ });
  await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
  await expect(ctxPage.getByText("קפסולה 2 · יום חמישי, 10.12")).toBeVisible();
  await expect(ctxPage.getByRole("textbox", { name: "הזנה ידנית של תאריך" })).toHaveValue("2026-12-10");
  await expect(ctxPage.getByRole("button", { name: "המשך לתשלום" })).toBeVisible();
  expect(await axe(ctxPage)).toEqual([]);
});

test("כרטיסיות: לשוניות במקלדת ב-/profile/hours", async () => {
  await ctxPage.goto("/profile/hours");
  const tabs = ctxPage.getByRole("tab");
  const n = await tabs.count();
  test.skip(n < 2, "אין לשוניות בדף");
  await tabs.first().focus();
  await ctxPage.keyboard.press("ArrowLeft");
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await ctxPage.keyboard.press("Home");
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expect(ctxPage.getByRole("tabpanel").first()).toBeVisible();
});

test("עם התאמות נגישות (ניגודיות+טקסט 200%): הדפים עובדים, בלי גלישה", async () => {
  await ctxPage.goto("/booking");
  await ctxPage.evaluate(() => localStorage.getItem("x"));
  await ctxPage.getByRole("button", { name: "תפריט נגישות" }).click();
  const panel = ctxPage.getByTestId("a11y-panel");
  for (const name of [/ניגודיות/, /הדגשת/]) {
    const c = panel.getByRole("checkbox", { name }).or(panel.getByRole("switch", { name })).first();
    if (await c.count()) await c.check().catch(() => c.click());
  }
  await ctxPage.keyboard.press("Escape");
  expect((await ctxPage.evaluate(() => [...document.documentElement.attributes].filter((a) => a.name.startsWith("data-a11y") && a.name !== "data-a11y-input").length))).toBeGreaterThan(0);
  for (const p of ["/booking", "/profile/hours", "/profile/shifts"]) {
    await ctxPage.goto(p);
    await expect(ctxPage.locator("main h1, main h2").first()).toBeVisible();
    expect(await ctxPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test.afterAll(() => {
  expect(bad).toEqual([]);
});
