import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { tablesMeasured } from "./card-bar";
import { settled as settle } from "./settled";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import { cardId } from "../../lib/describe";
import type { Card } from "../../lib/types";

// A card's sheet: the gate's bar pinned at its foot while the explanation waits (practice mode, on by default), and
// Previous and Next between the day's cards, each a history entry of its own that opens at its top.

async function expectNoA11yViolations(page: Page) {
  await settle(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const cardsOf = (date: string) => packs.briefs.find((b) => b.date === date)!.data_pack.cards as unknown as Card[];
const DAY = "2024-12-03";
const CARDS = cardsOf(DAY);
const ids = CARDS.map(cardId);
const sheet = (page: Page) => page.getByTestId("detail-panel");
const scrollTop = (page: Page) => sheet(page).evaluate((d) => d.scrollTop);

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
    // One bar, the same one: one way to show what is held back in the accessibility tree. Code wrote this day's brief,
    // so the button promises no explanation.
    await expect(sheet(page).getByRole("button", { name: "Show the rest" })).toHaveCount(1);
    await expectNoA11yViolations(page);
    await sheet(page).getByTestId("why-show").click();
    await expect(bar).toBeHidden();
    await expect(sheet(page).getByTestId("card-why")).toBeVisible();
  });

  test("the call stands apart from what is above it, and from why it moved once that is shown", async ({ page }) => {
    await page.goto(`/days/${DAY}?card=${ids[3]}`);
    await settle(page);
    const gaps = () => sheet(page).evaluate((d) => {
      const call = d.querySelector(".card__call")!, box = call.getBoundingClientRect(), why = d.querySelector(".card__why")!.getBoundingClientRect();
      return { above: box.top - call.previousElementSibling!.getBoundingClientRect().bottom, below: why.height ? why.top - box.bottom : null };
    });
    expect(await gaps()).toEqual({ above: expect.closeTo(24, 0), below: null });
    await sheet(page).getByTestId("why-show").click();
    await expect(sheet(page).getByTestId("card-why")).toBeVisible();
    expect(await gaps()).toEqual({ above: expect.closeTo(24, 0), below: expect.closeTo(24, 0) });
  });

  test("every control the keyboard reaches is clear of the pinned bar, down to the last one", async ({ page }) => {
    await page.goto(`/days/${DAY}?card=${ids[3]}`);
    await settle(page);
    await expect(page.locator("#panel-title")).toBeFocused();
    await tablesMeasured(page);
    const seen = new Set<string>();
    let reachedBar = false;
    const read = () => page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      const d = document.querySelector('[data-testid="detail-panel"]')!;
      const bar = d.querySelector('[data-testid="why-bar"]')!;
      if (!a || !d.contains(a)) return { key: "outside", inBar: false, overlap: 0, onScreen: false };
      const key = a.outerHTML.slice(0, 160) + [...d.querySelectorAll("*")].indexOf(a);
      if (bar.contains(a)) return { key, inBar: true, overlap: 0, onScreen: true };
      const x = a.getBoundingClientRect(), b = bar.getBoundingClientRect(), s = d.getBoundingClientRect();
      if (x.width === 0 && x.height === 0) return { key, inBar: false, overlap: 0, onScreen: true };
      return { key, inBar: false, overlap: Math.max(0, Math.min(x.bottom, b.bottom) - Math.max(x.top, b.top)), onScreen: x.top >= s.top - 1 && x.bottom <= s.bottom + 1 };
    });
    for (let i = 0; i < 150; i++) {
      await page.keyboard.press("Tab");
      const r = await read();
      if (r.key === "outside" || seen.has(r.key)) break;
      seen.add(r.key);
      if (r.inBar) reachedBar = true;
      // On the screen too: what the sheet has yet to scroll to stands below the bar, and clear of it.
      else await expect.poll(async () => { const { overlap, onScreen } = await read(); return { overlap, onScreen }; }, r.key).toEqual({ overlap: 0, onScreen: true });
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
  test("walk the cards; Next and Previous open each at its top; Back finds the card before where it was left; Close lands on the day with the last card's tile focused", async ({ page }) => {
    await page.goto(`/days/${DAY}`);
    await page.locator(`#card-${ids[0]} a.tile__link`).click();
    await expect(sheet(page)).toBeVisible();
    await expect(page.getByTestId("detail-panel").locator(".detail__label")).toHaveText(`Card 1 of ${ids.length}`);
    await expect(sheet(page).getByTestId("panel-prev")).toHaveCount(0);
    let left = 0;
    for (let i = 1; i < ids.length; i++) {
      // Somewhere down the card before moving on.
      await settle(page);
      left = await sheet(page).evaluate((d) => { d.scrollTop = d.scrollHeight; return d.scrollTop; });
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

    // Back: the card before, where it was left, with the focus on the link it was left by.
    await sheet(page).evaluate((d) => { d.scrollTop = d.scrollHeight; });
    await page.goBack();
    const last = ids.length - 2;
    const backAt = async (place: number, link: string) => {
      await expect(page).toHaveURL(new RegExp(`\\?card=${ids[last]}$`));
      await expect(sheet(page).locator(".detail__label")).toHaveText(`Card ${last + 1} of ${ids.length}`);
      await expect(sheet(page).getByTestId(link)).toBeFocused();
      await settle(page);
      expect(place, "the card was left some way down").toBeGreaterThan(0);
      expect(Math.abs(await scrollTop(page) - place), "px from where it was left").toBeLessThanOrEqual(1);
    };
    await backAt(left, "panel-next");
    // Previous from there opens its card at the top, too; and Back from it is the same as after Next.
    await sheet(page).getByTestId("panel-prev").click();
    await expect(page).toHaveURL(new RegExp(`\\?card=${ids[last - 1]}$`));
    await expect(page.locator("#panel-title")).toBeFocused();
    await settle(page);
    expect(await scrollTop(page)).toBe(0);
    await page.goBack();
    await backAt(left, "panel-prev");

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

  // On its way out Close passes the entry of the first card. When the page was told of that step, it could draw that card
  // again for a moment (if the day's data came in just as it drew), and leave the focus on that card's tile. That was
  // one Close in dozens, so this checks what rules it out: nothing on the page hears of the step.
  test("closing a walk that began on a card's own address: the router never hears of the first card, and hears every Back and Forward of the reader's", async ({ page }) => {
    // Counts the window's popstate listeners that are called, the router's own among them.
    await page.addInitScript(() => {
      const w = window as unknown as { called: number };
      w.called = 0;
      const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
      const counted = new Map<unknown, EventListener>();
      window.addEventListener = ((type: string, f: EventListener, o?: boolean | AddEventListenerOptions) => {
        if (type !== "popstate") return add(type, f, o);
        const g: EventListener = (e) => { w.called++; f(e); };
        counted.set(f, g);
        add(type, g, o);
      }) as typeof window.addEventListener;
      window.removeEventListener = ((type: string, f: EventListener, o?: boolean | EventListenerOptions) =>
        remove(type, counted.get(f) ?? f, o)) as typeof window.removeEventListener;
    });
    /** How many listeners one move called. */
    const heard = async (move: () => Promise<unknown>, after: () => Promise<unknown>) => {
      await page.evaluate(() => { (window as unknown as { called: number }).called = 0; });
      await move();
      await after();
      return page.evaluate(() => (window as unknown as { called: number }).called);
    };
    const shows = async (n: number) => {
      await expect(sheet(page).locator(".detail__label")).toHaveText(`Card ${n} of ${ids.length}`);
      await expect(page.locator("#panel-title")).toBeFocused();
    };
    const showsDay = async () => {
      await expect(sheet(page)).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
    };
    await page.goto(`/days/${DAY}`);
    await page.goto(`/days/${DAY}?card=${ids[0]}`);
    await shows(1);
    // At rest first: to press a link in a panel still sliding in, the test's own click may scroll the panel some pixels,
    // and a card left some way down is come back to there, with the focus on the link it was left by.
    await settle(page);
    await sheet(page).getByTestId("panel-next").click();
    await shows(2);
    // Between the cards, Back is the reader's, though it goes to the very entry Close passes.
    expect(await heard(() => page.goBack(), () => shows(1))).toBeGreaterThan(1);
    await sheet(page).getByTestId("panel-next").click();
    await shows(2);
    // Close: one, the listener that ends the step there. Two or more, and the router heard of it.
    expect(await heard(() => sheet(page).getByTestId("detail-close").click(), showsDay)).toBe(1);
    await expect(page.locator(`#card-${ids[1]} a.tile__link`)).toBeFocused();
    // Right after it, Forward and Back are the reader's again.
    expect(await heard(() => page.goForward(), () => shows(2))).toBeGreaterThan(1);
    expect(await heard(() => page.goBack(), showsDay)).toBeGreaterThan(1);
    // And on pages without panels.
    await page.getByRole("link", { name: "Principles", exact: true }).first().click();
    await expect(page).toHaveURL(/\/principles$/);
    await page.getByRole("link", { name: "Industries", exact: true }).first().click();
    await expect(page).toHaveURL(/\/industries$/);
    expect(await heard(() => page.goBack(), () => expect(page).toHaveURL(/\/principles$/))).toBeGreaterThan(1);
    expect(await heard(() => page.goForward(), () => expect(page).toHaveURL(/\/industries$/))).toBeGreaterThan(0);
  });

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
