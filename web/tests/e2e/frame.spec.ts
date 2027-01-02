import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// The front door and the frame every page shares: / is the newest day, the
// pages' nav marks the one on screen (a header row, or a tab bar on a phone),
// controls are big enough to hit, and the font's arrival moves nothing.

const NEWEST = "2024-12-03";
const nav = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) <= 640;

test("/ is the newest day itself, with Latest day marked; the same day by its date is under Days", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tuesday, December 3, 2024");
  await expect(nav(page).locator("[aria-current=page]")).toHaveText("Latest day");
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
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1); // a click before the page's code runs loads the card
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
  // Your calls is in the bar on a wide screen and in the header on a phone: one link, marked where it is shown.
  const calls = (p: Page) => (isPhone(p) ? p.getByTestId("calls-link") : nav(p).getByRole("link", { name: "Your calls" }));
  for (const [path, name] of <[string, string][]>[["/morning", "Morning"], ["/days", "Days"], ["/days/2024-10-11", "Days"], ["/principles", "Principles"], ["/industries", "Industries"]]) {
    await page.goto(path);
    await expect(nav(page).locator("[aria-current=page]"), path).toHaveText(name);
    await expect(calls(page), path).not.toHaveAttribute("aria-current", /./);
  }
  await page.goto("/calls");
  await expect(calls(page)).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[aria-current=page]:visible")).toHaveCount(1);
  const pages = ["Morning", "Latest day", "Days", "Principles", "Industries"];
  await expect(nav(page).getByRole("link")).toHaveText(isPhone(page) ? pages : [...pages, "Terms", "Your calls"]);
  await expect(nav(page).getByRole("link", { name: "Morning" })).toHaveAttribute("href", "/morning");
  await expect(nav(page).getByRole("link", { name: "Latest day" })).toHaveAttribute("href", "/");
  // Never both: one Your calls link in the accessibility tree at any width.
  await expect(page.getByRole("link", { name: "Your calls" })).toHaveCount(1);

  // Terms: in the bar on a wide screen, at the page's foot on a phone (the bar is full); one link, marked where shown.
  await page.goto("/glossary");
  const terms = isPhone(page) ? page.getByTestId("terms-link") : nav(page).getByRole("link", { name: "Terms" });
  await expect(terms).toHaveAttribute("aria-current", "page");
  await expect(terms).toHaveAttribute("href", "/glossary");
  await expect(page.getByRole("link", { name: "Terms", exact: true })).toHaveCount(1);
  await expect(page.locator("[aria-current=page]:visible")).toHaveCount(1);
});

test("Your calls is a click away at every width: from the bar on a wide screen, the header on a phone", async ({ page }) => {
  await page.goto("/principles");
  const link = page.getByRole("link", { name: "Your calls" });
  await expect(link).toBeVisible();
  const box = (await link.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  if (isPhone(page)) {
    // In the header row, under the site name's row or beside it: never past the screen.
    const header = (await page.locator(".site-header").boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height);
  }
  await link.click();
  await expect(page).toHaveURL(/\/calls$/);
  await expect(page.getByRole("heading", { level: 1, name: "Your calls" })).toBeVisible();
});

test("the header fits at every width between a phone and a desktop: wrapped, never squeezed or past the screen", async ({ page }) => {
  test.skip(isPhone(page), "one sweep is enough");
  for (const width of [320, 390, 640, 641, 700, 768, 834, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/calls");
    const r = await page.evaluate(() => {
      const h = document.querySelector(".site-header__inner")!;
      const links = [...document.querySelectorAll<HTMLElement>(".site-nav__link, .calls-link, .search-link")].filter((l) => l.getClientRects().length);
      return {
        fits: h.scrollWidth <= h.clientWidth && document.documentElement.scrollWidth <= innerWidth,
        // A label squeezed onto two lines is taller than its one-line box.
        squeezed: links.filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => l.textContent),
      };
    });
    expect(r.fits, `${width}`).toBe(true);
    expect(r.squeezed, `${width}`).toEqual([]);
  }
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
