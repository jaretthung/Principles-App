import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import { cardId } from "../../lib/describe";
import type { Card } from "../../lib/types";

// A card's sheet: the gate's bar pinned at its foot while the explanation waits (practice mode, on by default), and
// Previous and Next between the day's cards, each a history entry of its own that opens at its top.

async function expectNoA11yViolations(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const cardsOf = (date: string) => packs.briefs.find((b) => b.date === date)!.data_pack.cards as unknown as Card[];
const DAY = "2024-12-03";
const CARDS = cardsOf(DAY);
const ids = CARDS.map(cardId);
const sheet = (page: Page) => page.getByTestId("detail-panel");
const scrollTop = (page: Page) => sheet(page).evaluate((d) => d.scrollTop);
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));

test.describe("the gate's bar in a card's sheet", () => {
  test("pinned at the sheet's foot wherever the reader is in the card, one bar, gone once the card is revealed", async ({ page }) => {
    await page.goto(`/days/${DAY}?card=${ids[3]}`);
    await settle(page);
    const bar = sheet(page).getByTestId("why-bar");
    await expect(bar).toBeVisible();
    for (const at of ["top", "middle"] as const) {
      await sheet(page).evaluate((d, at) => { d.scrollTop = at === "top" ? 0 : (d.scrollHeight - d.clientHeight) / 2; }, at);
      await expect(bar, at).toBeInViewport();
      const { barBottom, sheetBottom } = await page.evaluate(() => ({
        barBottom: document.querySelector('[data-testid="detail-panel"] [data-testid="why-bar"]')!.getBoundingClientRect().bottom,
        sheetBottom: document.querySelector('[data-testid="detail-panel"]')!.getBoundingClientRect().bottom,
      }));
      // Stuck to the foot (or sitting in its own place above it, never below).
      expect(barBottom, at).toBeLessThanOrEqual(sheetBottom + 1);
    }
    // One bar, the same one: one way to show the explanation in the accessibility tree.
    await expect(sheet(page).getByRole("button", { name: "Show the explanation" })).toHaveCount(1);
    await expectNoA11yViolations(page);
    await sheet(page).getByTestId("why-show").click();
    await expect(bar).toBeHidden();
    await expect(sheet(page).getByTestId("card-why")).toBeVisible();
  });

  test("every control the keyboard reaches is clear of the pinned bar, down to the last one", async ({ page }) => {
    await page.goto(`/days/${DAY}?card=${ids[3]}`);
    await settle(page);
    await expect(page.locator("#panel-title")).toBeFocused();
    const seen = new Set<string>();
    let reachedBar = false;
    for (let i = 0; i < 150; i++) {
      await page.keyboard.press("Tab");
      const r = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        const d = document.querySelector('[data-testid="detail-panel"]')!;
        const bar = d.querySelector('[data-testid="why-bar"]')!;
        if (!a || !d.contains(a)) return { key: "outside", inBar: false, overlap: 0 };
        const key = a.outerHTML.slice(0, 160) + [...d.querySelectorAll("*")].indexOf(a);
        if (bar.contains(a)) return { key, inBar: true, overlap: 0 };
        const x = a.getBoundingClientRect(), b = bar.getBoundingClientRect();
        if (x.width === 0 && x.height === 0) return { key, inBar: false, overlap: 0 };
        return { key, inBar: false, overlap: Math.max(0, Math.min(x.bottom, b.bottom) - Math.max(x.top, b.top)) };
      });
      if (r.key === "outside" || seen.has(r.key)) break;
      seen.add(r.key);
      if (r.inBar) reachedBar = true;
      else expect(r.overlap, r.key).toBe(0);
    }
    expect(reachedBar).toBe(true);
    expect(seen.size).toBeGreaterThan(3);
  });

  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false });
    test("nothing is hidden, so there is no bar", async ({ page }) => {
      await page.goto(`/days/${DAY}?card=${ids[3]}`);
      await expect(sheet(page).getByTestId("card-why")).toBeVisible();
      await expect(sheet(page).getByTestId("why-bar")).toBeHidden();
      // Previous and Next are real links.
      await expect(sheet(page).getByTestId("panel-prev")).toHaveAttribute("href", `/days/${DAY}?card=${ids[2]}`);
      await expect(sheet(page).getByTestId("panel-next")).toHaveCount(0);
    });
  });
});

test.describe("Previous and Next", () => {
  test("walk the cards; Back steps through them; each opens at its top; Close lands on the day with the last card's tile focused", async ({ page }) => {
    await page.goto(`/days/${DAY}`);
    await page.locator(`#card-${ids[0]} a.tile__link`).click();
    await expect(sheet(page)).toBeVisible();
    await expect(page.getByTestId("detail-panel").locator(".detail__label")).toHaveText(`Card 1 of ${ids.length}`);
    await expect(sheet(page).getByTestId("panel-prev")).toHaveCount(0);
    for (let i = 1; i < ids.length; i++) {
      // Somewhere down the card before moving on.
      await settle(page);
      await sheet(page).evaluate((d) => { d.scrollTop = d.scrollHeight; });
      await sheet(page).getByTestId("panel-next").click();
      await expect(page).toHaveURL(new RegExp(`\\?card=${ids[i]}$`));
      await expect(sheet(page).locator(".detail__label")).toHaveText(`Card ${i + 1} of ${ids.length}`);
      await expect(page.locator("#panel-title")).toBeFocused();
      await settle(page);
      expect(await scrollTop(page)).toBe(0);
    }
    await expect(sheet(page).getByTestId("panel-next")).toHaveCount(0);
    await expect(sheet(page).getByRole("link", { name: /^Previous card: / })).toHaveCount(1);
    await expectNoA11yViolations(page);

    // Back: the card before, at its top.
    await sheet(page).evaluate((d) => { d.scrollTop = d.scrollHeight; });
    await page.goBack();
    const last = ids.length - 2;
    await expect(page).toHaveURL(new RegExp(`\\?card=${ids[last]}$`));
    await expect(sheet(page).locator(".detail__label")).toHaveText(`Card ${last + 1} of ${ids.length}`);
    await settle(page);
    expect(await scrollTop(page)).toBe(0);

    // Close: the day, with the card on screen's tile focused, and Back after it never reopens a card.
    await sheet(page).getByTestId("detail-close").click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
    await expect(page.locator(`#card-${ids[last]} a.tile__link`)).toBeFocused();
    await page.goBack();
    expect(page.url()).not.toContain("card=");
  });

  // A card reached from outside (a shared link, a fresh load) is the first entry, and it has a panel: Close after Next
  // must not go back to it, and Back after Close must not reopen a card.
  for (const steps of [1, 2]) {
    test(`a card's own address, Next ${steps === 1 ? "once" : "twice"}, Close: the day, once; Back after it opens no card`, async ({ page }) => {
      await page.goto(`/days/${DAY}`); // an entry of the app's own before the card's address, for Back to land on
      await page.goto(`/days/${DAY}?card=${ids[0]}`);
      await expect(page.locator("#panel-title")).toBeFocused(); // the page's code has run
      for (let i = 1; i <= steps; i++) {
        await sheet(page).getByTestId("panel-next").click();
        await expect(page).toHaveURL(new RegExp(`\\?card=${ids[i]}$`));
        await expect(page.locator("#panel-title")).toBeFocused();
      }
      await sheet(page).getByTestId("detail-close").click();
      await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
      await expect(page.getByTestId("detail-panel")).toHaveCount(0);
      await expect(page.locator(`#card-${ids[steps]} a.tile__link`)).toBeFocused();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
      await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    });
  }

  test("an address with a place in it still opens there; Next from it opens the next card at its top", async ({ page }) => {
    const day = "2024-05-07";
    const cards = cardsOf(day).map(cardId);
    expect(cards[0]).toBe("size-cper");
    await page.goto(`/days/${day}?card=size-cper#detail-size-cper-past`);
    await expect(page.locator("#detail-size-cper-past")).toBeInViewport();
    expect(await scrollTop(page)).toBeGreaterThan(0);
    await sheet(page).getByTestId("panel-next").click();
    await expect(page).toHaveURL(new RegExp(`\\?card=${cards[1]}$`));
    await expect(page.locator("#panel-title")).toBeFocused();
    await settle(page);
    expect(await scrollTop(page)).toBe(0);
  });
});

test.describe("on a 320 phone", () => {
  test.use({ viewport: { width: 320, height: 640 } });
  // Every target a thumb taps, at least 44 by 44 CSS px: measured as the area that takes the tap, so a link stretched
  // over its row by a pseudo-element counts as the row.
  const hitBox = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    const after = getComputedStyle(e, "::after");
    const stretched = after.content !== "none" && after.position === "absolute";
    const box = stretched ? (e.closest(".tile, .card") ?? e).getBoundingClientRect() : r;
    return { what: (e.textContent ?? "").trim().slice(0, 40), w: Math.round(box.width), h: Math.round(box.height) };
  }));

  test("every tappable target in the pinned bar, the card steps and the stacked rows is at least 44 by 44", async ({ page }) => {
    await page.goto(`/days/${DAY}`);
    const rows = await hitBox(page, "[data-testid=cards] a.tile__link");
    expect(rows.length).toBe(ids.length);
    for (const t of rows) expect([t.what, t.w >= 44 && t.h >= 44]).toEqual([t.what, true]);

    await page.goto(`/days/${DAY}?card=${ids[1]}`);
    await settle(page);
    const sel = '[data-testid=detail-panel] [data-testid=why-bar] :is(a, button):not([hidden]), [data-testid=detail-panel] .detail__step, [data-testid=detail-close]';
    const targets = (await hitBox(page, sel)).filter((t) => t.w > 0);
    expect(targets.length).toBeGreaterThanOrEqual(3);
    for (const t of targets) expect([t.what, t.w >= 44 && t.h >= 44]).toEqual([t.what, true]);
  });
});
