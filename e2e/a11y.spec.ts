import { expect, test, type Page } from "@playwright/test";

const AXE_PATH = require.resolve("axe-core/axe.min.js");

// דפים ציבוריים שאינם דורשים DB
const PAGES = ["/", "/login", "/register", "/forgot-password", "/accessibility"];

// מחוון הפיתוח של Next (נמצא בפינה השמאלית התחתונה, כמו כפתור הנגישות) קיים רק ב-dev ומיירט לחיצות
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(s);
    });
  });
});

const a11yAttrs = (page: Page) =>
  page.evaluate(() => [...document.documentElement.attributes].filter((a) => a.name.startsWith("data-a11y") && a.name !== "data-a11y-input").map((a) => `${a.name}=${a.value}`));

async function axe(page: Page, opts: { disable?: string[] } = {}) {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async (disable) => {
    // @ts-expect-error axe נטען ל-window
    const r = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      rules: Object.fromEntries(disable.map((id) => [id, { enabled: false }])),
    });
    return r.violations.map((v: { id: string; impact: string; nodes: { target: unknown }[] }) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      sample: v.nodes.slice(0, 2).map((n) => String(n.target)),
    }));
  }, opts.disable ?? []);
}

async function openMenu(page: Page) {
  // לחיצה לפני hydration לא פותחת — מנסים שוב עד שהפאנל נפתח
  const panel = page.getByTestId("a11y-panel");
  await expect(async () => {
    if (!(await panel.isVisible())) await page.getByTestId("a11y-fab").click();
    await expect(panel).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
}

test.describe("ברירת מחדל", () => {
  test("אין התאמות חזותיות ללא בחירה", async ({ page }) => {
    await page.goto("/login");
    expect(await a11yAttrs(page)).toEqual([]);
    await expect(page.getByTestId("a11y-fab")).toBeVisible();
  });

  test("skip link: ה-Tab הראשון מגיע אליו ומעביר ל-main", async ({ page }) => {
    await page.goto("/login");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "דילוג לתוכן הראשי" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
  });

  for (const path of PAGES) {
    test(`axe (ללא ניגודיות — חוב מתועד) ${path}`, async ({ page }) => {
      await page.goto(path);
      const v = await axe(page, { disable: ["color-contrast"] });
      expect(v, JSON.stringify(v, null, 1)).toEqual([]);
    });
  }
});

test.describe("תפריט נגישות", () => {
  test("מקלדת: פתיחה, Escape מחזיר Focus לכפתור", async ({ page }) => {
    await page.goto("/login");
    const fab = page.getByTestId("a11y-fab");
    await fab.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("a11y-panel")).toBeVisible();
    await expect(page.getByTestId("a11y-panel").locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("a11y-panel")).toBeHidden();
    await expect(fab).toBeFocused();
  });

  test("Tab לכוד בתוך הפאנל", async ({ page }) => {
    await page.goto("/login");
    await openMenu(page);
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      expect(await page.getByTestId("a11y-panel").locator(":focus").count()).toBe(1);
    }
  });

  test("העדפות נשמרות ב-localStorage וחלות לפני hydration אחרי רענון; איפוס מנקה", async ({ page }) => {
    await page.goto("/login");
    await openMenu(page);
    for (const sw of await page.getByRole("switch").all()) await sw.click();
    await page.getByRole("button", { name: "הגדלת טקסט" }).click();
    await page.getByRole("button", { name: "הגדלת טקסט" }).click();
    expect(await a11yAttrs(page)).toEqual(
      expect.arrayContaining(["data-a11y-contrast=high", "data-a11y-links=on", "data-a11y-focus=strong", "data-a11y-motion=reduce", "data-a11y-text=125"]),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    expect((await a11yAttrs(page)).length).toBe(5);
    await openMenu(page);
    await page.getByTestId("a11y-reset").click();
    expect(await a11yAttrs(page)).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("caps-a11y-v1"))).toBeNull();
  });

  test("מכבד prefers-reduced-motion ו-prefers-contrast של המערכת", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce", contrast: "more" });
    await page.goto("/login");
    expect(await a11yAttrs(page)).toEqual(expect.arrayContaining(["data-a11y-motion=reduce", "data-a11y-contrast=high"]));
    // בחירה מפורשת "כבוי" גוברת על העדפת המערכת
    await openMenu(page);
    await page.getByRole("switch", { name: /הפחתת תנועה/ }).click();
    expect(await a11yAttrs(page)).not.toContain("data-a11y-motion=reduce");
  });

  test("קישור להצהרת נגישות", async ({ page }) => {
    await page.goto("/login");
    await openMenu(page);
    await page.getByTestId("a11y-panel").getByRole("link", { name: "הצהרת נגישות" }).click();
    await expect(page).toHaveURL(/\/accessibility$/);
  });

  for (const path of PAGES) {
    test(`ניגודיות מוגברת + טקסט 150%: axe מלא כולל color-contrast ${path}`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("caps-a11y-v1", JSON.stringify({ contrast: true, text: 150 })));
      await page.goto(path);
      const v = await axe(page);
      expect(v, JSON.stringify(v, null, 1)).toEqual([]);
    });
  }
});

test.describe("הגדלת טקסט 200% — אין גלישה והפעולות נגישות", () => {
  for (const vp of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
    test(`${vp.width}px`, async ({ page }) => {
      await page.setViewportSize(vp);
      await page.addInitScript(() => localStorage.setItem("caps-a11y-v1", JSON.stringify({ text: 200 })));
      await page.goto("/login");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await expect(page.locator("#login-email")).toBeVisible();
      await expect(page.getByRole("button", { name: "התחברות", exact: true })).toBeVisible();
      await openMenu(page);
      const box = await page.getByTestId("a11y-panel").boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
    });
  }
});

test.describe("מובייל: תפריט נשלף", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("סגור: כל קישוריו מחוץ לסדר ה-Tab. פתוח: Focus לכוד, Escape סוגר ומחזיר", async ({ page }) => {
    await page.goto("/");
    const drawer = page.locator("#mobile-drawer");
    expect(await drawer.evaluate((el) => (el as HTMLElement).inert)).toBe(true);
    const opener = page.getByRole("button", { name: "פתח תפריט" });
    await opener.focus();
    await page.keyboard.press("Enter");
    expect(await drawer.evaluate((el) => (el as HTMLElement).inert)).toBe(false);
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await drawer.locator(":focus").count()).toBe(1);
    }
    await page.keyboard.press("Escape");
    expect(await drawer.evaluate((el) => (el as HTMLElement).inert)).toBe(true);
    await expect(opener).toBeFocused();
  });
});

test.describe("כפתור הנגישות לא מכסה שדה שמקבל Focus", () => {
  for (const vp of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
    test(`שדה הטלפון בטופס צור קשר (${vp.width}px)`, async ({ page }) => {
      await page.setViewportSize(vp);
      await page.goto("/login");
      await page.getByLabel("טלפון", { exact: true }).focus();
      await page.waitForTimeout(500);
      const phone = await page.getByLabel("טלפון", { exact: true }).boundingBox();
      const fab = await page.getByTestId("a11y-fab").boundingBox();
      const overlap = !(phone!.x + phone!.width <= fab!.x || fab!.x + fab!.width <= phone!.x || phone!.y + phone!.height <= fab!.y || fab!.y + fab!.height <= phone!.y);
      expect(overlap).toBe(false);
    });
  }
});
