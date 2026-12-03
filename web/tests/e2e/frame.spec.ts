import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// The front door and the frame every page shares: / is the newest day, the
// pages' nav marks the one on screen (a header row, or a tab bar on a phone),
// controls are big enough to hit, and the font's arrival moves nothing.

const NEWEST = "2024-12-03";
const nav = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) <= 640;

test("/ is the newest day itself, with Today marked; the same day by its date is under Days", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tuesday, December 3, 2024");
  await expect(nav(page).locator("[aria-current=page]")).toHaveText("Today");
  // The Days tab is the way to the list here; the crumb shows only on a day reached by its date.
  await expect(page.getByRole("link", { name: "All trading days" })).toHaveCount(0);
  await page.goto(`/days/${NEWEST}`);
  await expect(nav(page).locator("[aria-current=page]")).toHaveText("Days");
  await expect(page.getByRole("link", { name: "All trading days" })).toHaveCount(1);
});

test("the day's section bar ends with the content on a wide screen, and runs edge to edge on a phone", async ({ page }) => {
  await page.goto(`/days/${NEWEST}`);
  const bar = (await page.getByTestId("section-nav").boundingBox())!;
  const head = (await page.locator(".day-head").boundingBox())!;
  if (isPhone(page)) {
    expect(bar.x).toBeLessThanOrEqual(0.5);
    expect(Math.abs(bar.x + bar.width - page.viewportSize()!.width)).toBeLessThanOrEqual(1);
  } else {
    expect(Math.abs(bar.x - head.x)).toBeLessThanOrEqual(1);
  }
});

test("at /, panels open and close on /, and the earlier day is linked by its date", async ({ page }) => {
  await page.goto("/");
  await page.locator("#card-volume-ktos a.tile__link").click();
  await expect(page).toHaveURL(/\/\?card=volume-ktos$/);
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);

  // Reached from outside, Close stays on /.
  await page.goto("/?ref=sectors");
  await expect(page.getByRole("dialog", { name: "Sectors" })).toBeVisible();
  await expect(page.getByTestId("detail-close")).toHaveAttribute("href", "/");
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/$/);

  for (const a of await page.locator('main a[href*="?"]').evaluateAll((ls) => ls.map((l) => l.getAttribute("href")!))) {
    expect(a.startsWith("/?") || !a.startsWith(`/days/${NEWEST}`), a).toBe(true);
  }
  await expect(page.getByRole("navigation", { name: "Other trading days" }).getByRole("link")).toHaveAttribute("href", "/days/2024-10-11");
});

test("each page marks itself; an older day is under Days", async ({ page }) => {
  for (const [path, name] of <[string, string][]>[["/days", "Days"], ["/days/2024-10-11", "Days"], ["/principles", "Principles"], ["/industries", "Industries"], ["/calls", "Your calls"]]) {
    await page.goto(path);
    await expect(nav(page).locator("[aria-current=page]")).toHaveText(name);
  }
  await expect(nav(page).getByRole("link")).toHaveText(["Today", "Days", "Principles", "Industries", "Your calls"]);
  await expect(nav(page).getByRole("link", { name: "Today" })).toHaveAttribute("href", "/");
});

test("one header row on a wide screen, a tab bar at the foot of a phone, every page link 44px tall", async ({ page }) => {
  await page.goto("/principles");
  const links = nav(page).getByRole("link");
  for (const box of await links.evaluateAll((ls) => ls.map((l) => l.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
  const vh = page.viewportSize()!.height;
  const bar = await nav(page).boundingBox();
  if (isPhone(page)) {
    expect(Math.round(bar!.y + bar!.height)).toBe(vh);
    // The page's last line clears the bar.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const lastBottom = await page.locator("main").evaluate((m) => m.getBoundingClientRect().bottom);
    expect(lastBottom).toBeLessThanOrEqual(vh - bar!.height + 1);
  } else {
    const row = await page.locator(".site-header__inner").boundingBox();
    expect(row!.height).toBeLessThan(70);
    const name = await page.locator(".site-name").boundingBox();
    expect(Math.abs(bar!.y - name!.y)).toBeLessThan(12);
  }
});

test("the card panel covers the tab bar while it is open", async ({ page }) => {
  test.skip(!isPhone(page), "phones only");
  await page.goto(`/days/${NEWEST}`);
  await page.locator("article.tile a.tile__link").first().click();
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await expect(nav(page)).toBeHidden();
});

test("the font's arrival moves nothing", async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { cls: number }).cls = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) (window as unknown as { cls: number }).cls += e.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  // Slow the font so it lands after the first paint, as on a phone network.
  await page.route(/\.woff2$/, async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue(); });
  for (const path of ["/days", `/days/${NEWEST}`, "/principles", "/industries"]) {
    await page.goto(path, { waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { cls: number }).cls), path).toBeLessThan(0.05);
  }
});

test("the frame passes WCAG 2.2 AA, target size included", async ({ page }) => {
  for (const path of ["/days", "/principles", "/industries", "/calls"]) {
    await page.goto(path);
    await expect(page).toHaveTitle(/\S/);
    const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
    expect(results.violations.map((v) => `${path} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  }
});
