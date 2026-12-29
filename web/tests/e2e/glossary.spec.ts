import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { entry, glossaryEntries } from "@/lib/glossary";

// A term opens the glossary's one sentence where the reader is, in a native popover: no page move, Escape or a tap
// outside closes it, and focus goes back to the term. These run in Chromium, which has popovers; the last test takes
// popovers away to check the fallback (the term goes to its entry on /glossary).

const DAY = "/days/2023-12-19";
const CARD = "#card-own-way-smh a.tile__link";
const ROBUST = entry("robust-z");

async function openCard(page: Page) {
  await page.goto(DAY);
  await page.locator(CARD).click();
  const panel = page.getByTestId("detail-panel");
  await expect(panel).toBeVisible();
  return panel;
}

test("a card's robust z opens its one sentence in place; Escape closes it and gives focus back", async ({ page }, info) => {
  const panel = await openCard(page);
  const term = panel.getByRole("button", { name: "Robust z" });
  const pop = panel.getByTestId("gloss-robust-z");
  await expect(pop).toBeHidden();
  await term.scrollIntoViewIfNeeded();
  const before = await term.boundingBox();
  await term.click();
  await expect(pop).toBeVisible();
  await expect(pop).toBeInViewport();
  await expect(page.getByRole("dialog", { name: ROBUST.name })).toBeVisible();
  await expect(pop).toContainText(ROBUST.short);
  await expect(pop).toContainText(ROBUST.read!);
  await expect(pop.getByRole("link", { name: "All terms" })).toHaveAttribute("href", "/glossary#robust-z");
  // Opening it moves nothing.
  expect(await term.boundingBox()).toEqual(before);
  if (info.project.name === "mobile-320") {
    // A sheet along the bottom of the screen, the screen's full width.
    const box = (await pop.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(vp.width);
    expect(Math.abs(box.y + box.height - vp.height)).toBeLessThanOrEqual(1);
  }
  await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()
    .then((r) => expect(r.violations.map((v) => v.id)).toEqual([]));
  await page.keyboard.press("Escape");
  await expect(pop).toBeHidden();
  await expect(term).toBeFocused();
  // Escape closed the term's sentence only: the card is still open.
  await expect(panel).toBeVisible();
  // Its own Close button closes it too.
  await term.click();
  await pop.getByRole("button", { name: "Close" }).click();
  await expect(pop).toBeHidden();
});

// Beside its term on a wide window, a term's sentence opens below it. With no room there it moves above, and at the right
// edge it opens to the left, so all of it is on screen (globals.css, position-try-fallbacks on an open pop-up).
test("on a wide window a term's sentence moves above its term, or to its left, where there is no room", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one window, set here");
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/days/2024-05-07");
  const term = page.getByTestId("strip-note").getByRole("button", { name: "Credit", exact: true });
  const pop = page.locator(":popover-open");
  const openAt = async (block: "center" | "end", toRightEdge = false) => {
    await term.evaluate((b, [at, right]) => {
      b.style.translate = "";
      b.scrollIntoView({ block: at as "center" | "end", behavior: "instant" });
      if (right) b.style.translate = `${document.documentElement.clientWidth - b.getBoundingClientRect().right}px 0`;
    }, [block, toRightEdge] as const);
    await term.click();
    await expect(pop).toHaveCount(1);
    await expect(pop).toBeInViewport({ ratio: 1 });
    const at = { term: (await term.boundingBox())!, pop: (await pop.boundingBox())! };
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    return { above: at.pop.y + at.pop.height <= at.term.y, below: at.pop.y >= at.term.y + at.term.height, left: at.pop.x < at.term.x };
  };
  expect(await openAt("center")).toEqual({ above: false, below: true, left: false });
  expect(await openAt("end")).toEqual({ above: true, below: false, left: false });
  expect(await openAt("center", true)).toEqual({ above: false, below: true, left: true });
});

test("a term is told from a link by the line's shape, not colour alone", async ({ page }) => {
  const panel = await openCard(page);
  const term = panel.getByRole("button", { name: "Robust z" });
  expect(await term.evaluate((e) => getComputedStyle(e).textDecorationStyle)).toBe("dotted");
  const link = page.locator("main a[href]").filter({ hasNotText: /^$/ }).first();
  expect(await link.evaluate((e) => getComputedStyle(e).textDecorationStyle)).toBe("solid");
});

test("industries: a term in the sensitivities key opens; a window click closes it, and it opens again there", async ({ page }) => {
  await page.goto("/industries#sens-title");
  const sens = page.getByTestId("sensitivities");
  // Below 48rem the table and its key are folded: open the fold, as a reader would.
  const fold = sens.getByText("Show the table for every fund");
  if (await fold.isVisible()) await fold.click();
  const term = sens.getByRole("button", { name: "r²" }).first();
  await term.click();
  await expect(page.locator(":popover-open")).toHaveCount(1);
  await expect(page.locator(":popover-open")).toContainText(entry("r2").short);
  // The window toggle is a client navigation to a sibling view of the same table.
  await sens.getByRole("link", { name: /60/ }).first().click();
  await expect(page).toHaveURL(/window=w?60/);
  await expect(page.locator(":popover-open")).toHaveCount(0);
  await sens.getByRole("button", { name: "r²" }).first().click();
  await expect(page.locator(":popover-open")).toHaveCount(1);
});

test("open, then click to a sibling view: the sentence is closed there, and the term opens it again", async ({ page }) => {
  await page.goto(DAY);
  const strip = page.getByTestId("market-strip");
  const term = strip.getByRole("button", { name: "usual daily swings" });
  const pop = strip.getByTestId("gloss-usual-daily-swing");
  await term.click();
  await expect(pop).toBeVisible();
  // A sibling view by the section links: a client navigation that opens a reference section in the panel.
  const link = page.getByTestId("section-nav").locator("a[data-panel-link]").first();
  await link.click();
  await expect(page).toHaveURL(/\?ref=/);
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await expect(page.locator(":popover-open")).toHaveCount(0);
  // Back to the day: the reader's place is kept and the same term opens the sentence again.
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(new RegExp(`${DAY}$`));
  await term.click();
  await expect(pop).toBeVisible();
  await expect(page.locator(":popover-open")).toHaveCount(1);
});

test("no term sits inside a link, button, summary or sorting header", async ({ page }) => {
  for (const url of [DAY, `${DAY}?ref=glance`, `${DAY}?ref=checks`, `${DAY}?ref=context`, "/glossary", "/industries",
    "/industries?view=rel", "/industries?view=unusual", "/industries?driver=oil", "/principles"]) {
    await page.goto(url);
    const nested = await page.locator("a .term-pop, button .term-pop, summary .term-pop, th .term-pop:has(~ a.sort), a [popover], summary [popover]").count();
    expect(nested, url).toBe(0);
  }
  await openCard(page);
  expect(await page.locator("a .term-pop, button .term-pop, summary .term-pop, a [popover]").count()).toBe(0);
});

test("n is a term once on a page, in a key line, never in a table cell", async ({ page }) => {
  for (const url of ["/industries", "/principles"]) {
    await page.goto(url);
    await expect(page.locator(".term-pop[data-term-id=n]"), url).toHaveCount(1);
    await expect(page.locator(":is(td, th) .term-pop[data-term-id=n]"), url).toHaveCount(0);
  }
});

test("/glossary: every entry, by its id, in the glossary's own words", async ({ page }) => {
  await page.goto("/glossary");
  await expect(page.getByRole("heading", { level: 1, name: "Terms" })).toBeVisible();
  const all = glossaryEntries();
  await expect(page.locator(".glossary__entry")).toHaveCount(all.length);
  for (const e of all) {
    const row = page.locator(`[id="${e.id}"]`);
    await expect(row).toContainText(e.name);
    await expect(row).toContainText(e.short);
    if (e.read) await expect(row).toContainText(e.read);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()
    .then((r) => expect(r.violations.map((v) => v.id)).toEqual([]));
  // Landing on an entry marks it and brings it into view.
  await page.goto("/glossary#beta");
  await expect(page.locator("#beta")).toBeInViewport();
  expect(await page.locator("#beta").evaluate((e) => e.matches(":target"))).toBe(true);
});

test("without popovers, a term goes to its entry on /glossary", async ({ page }) => {
  await page.addInitScript(() => { delete (HTMLElement.prototype as { popover?: unknown }).popover; });
  const panel = await openCard(page);
  await panel.getByRole("button", { name: "Robust z" }).click();
  await expect(page).toHaveURL(/\/glossary#robust-z$/);
  await expect(page.locator("#robust-z")).toContainText(ROBUST.short);
  await expect(page.locator("#robust-z")).toBeInViewport();
});

// A phone's term sheet covers the tab bar at the foot of the screen, so the bar steps aside while it is open, as it
// does for an open card: otherwise its links sit under the sheet, reachable by Tab but unseen, and axe reads the
// sheet's own "All terms" and "Close" as obscured. Read with the sheet OPEN, at both phone widths, on a page loaded
// and on pages reached by a click in the bar (client navigation).
for (const width of [320, 390]) {
  test(`at ${width}px an open term sheet passes axe, and the tab bar steps aside until it closes`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "one width per run, set here");
    await page.setViewportSize({ width, height: 800 });
    const bar = page.getByTestId("site-nav");
    const sheetOk = async (open: () => Promise<void>) => {
      await expect(bar).toBeVisible();
      await open();
      const sheet = page.locator(":popover-open");
      await expect(sheet).toHaveCount(1);
      await expect(bar).toBeHidden();
      const r = await new AxeBuilder({ page }).include(":popover-open").withTags(A11Y_TAGS).analyze();
      expect(r.violations.map((v) => v.id)).toEqual([]);
      // Tab from the sheet's last control never lands in the bar while the sheet is open.
      await sheet.getByRole("button", { name: "Close" }).focus();
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press("Tab");
        const where = await page.evaluate(() => (!document.querySelector(":popover-open") ? "closed" : document.activeElement?.closest(".site-nav") ? "bar" : ""));
        expect(where).not.toBe("bar");
        if (where === "closed") break;
      }
      await page.keyboard.press("Escape");
      await expect(page.locator(":popover-open")).toHaveCount(0);
      await expect(bar).toBeVisible();
    };
    await page.goto(DAY);
    await sheetOk(() => page.getByTestId("strip-note").getByRole("button", { name: "Credit", exact: true }).click());
    for (const name of ["Industries", "Principles"]) {
      await bar.getByRole("link", { name }).click();
      await expect(bar.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
      await sheetOk(() => page.locator("main .term-pop").filter({ visible: true }).first().click());
    }
  });
}
