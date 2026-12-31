import { expect, test, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { landsBelowMenu } from "./below-menu";
import { codeHolds, settled } from "./settled";

// The links between a card and an event (lib/day-links.ts), on the real day whose cards and events meet both ways
// (3122, playwright.config.ts): TXN's card lists ADI's results, and Medtronic's chain names XLV, which has a card.
// Each tap goes one deeper, Back undoes one tap, and Close (Escape too) always leaves to the day, with the focus on the
// tile or the row of what was just closed. In the default projects, so at 1280 and at 320.

const BASE = "http://localhost:3122";
const PATH = "/days/2026-11-24";
const DAY = BASE + PATH;
const TXN = `${PATH}?card=size-txn`, XLV = `${PATH}?card=own-way-xlv`;
const ADI = `${PATH}?event=earnings-adi-2026-11-24`, MDT = `${PATH}?event=earnings-mdt-2026-11-24`;

const panel = (page: Page) => page.getByTestId("detail-panel");
const tile = (page: Page, t: string) => page.locator("a.tile__link", { hasText: t });
const at = (page: Page, url: string) => expect(page).toHaveURL(BASE + url);
const show = (page: Page) => panel(page).getByTestId("why-show").click();
async function open(page: Page, url: string) {
  await page.goto(BASE + url);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
}
/** The day on screen without a panel. */
async function onDay(page: Page) {
  await at(page, PATH);
  await expect(panel(page)).toHaveCount(0);
}
/**
 * Escape, once the panel is modal: it is on screen a moment before that, address and heading too, and doesn't hear a key
 * pressed then. If the address stays, the error says whether the panel heard the key (its cancel event) or not.
 */
async function escape(page: Page) {
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await page.evaluate(() => document.addEventListener("cancel", () => { document.documentElement.dataset.heard = ""; }, true));
  await page.keyboard.press("Escape");
  await at(page, PATH).catch(async (e: Error) => {
    const heard = await page.evaluate(() => "heard" in document.documentElement.dataset);
    throw new Error(`${heard ? "The panel heard Escape, and the step back was not taken" : "The panel did not hear Escape"}\n${e.message}`);
  });
}
/** From the day's TXN tile to ADI's event. */
async function toAdi(page: Page) {
  await open(page, PATH);
  await tile(page, "TXN").click();
  await at(page, TXN);
  await show(page);
  await panel(page).getByTestId("candidate-event").click();
  await at(page, ADI);
  await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText("Analog Devices (ADI) quarterly results, Q4 2026");
}
/** From the day's list of releases to Medtronic's event, and on to XLV's card. */
async function toXlv(page: Page) {
  await open(page, PATH);
  await page.getByTestId("releases-summary").click();
  await page.locator(`a[href="${MDT}"]`).first().click();
  await at(page, MDT);
  await show(page);
  await panel(page).getByTestId("step-card").click();
  await at(page, XLV);
  await expect(panel(page)).toHaveCount(1);
}

test("a card, then an event it lists: Back is the card, Forward the event, Close the day at that event's row", async ({ page }) => {
  await toAdi(page);
  await page.goBack();
  await at(page, TXN);
  await expect(panel(page).getByTestId("candidate-event")).toBeVisible();
  await page.goForward();
  await at(page, ADI);
  await expect(panel(page).getByTestId("event-detail")).toBeVisible();
  await page.getByTestId("detail-close").click();
  await onDay(page);
  await expect(page.locator("#event-earnings-adi-2026-11-24")).toBeFocused();
  await expect(page.getByTestId("releases")).toHaveAttribute("open", "");
});

test("an event, then a card its chain names: Back is the event, Forward the card, Close the day at that card's tile", async ({ page }) => {
  await toXlv(page);
  await page.goBack();
  await at(page, MDT);
  await expect(panel(page).getByTestId("step-card")).toBeVisible();
  await page.goForward();
  await at(page, XLV);
  await expect(panel(page).getByTestId("event-detail")).toHaveCount(0);
  await page.getByTestId("detail-close").click();
  await onDay(page);
  await expect(tile(page, "XLV")).toBeFocused();
});

test("a chain of four: Back undoes one tap at a time, and Close leaves it once", async ({ page }) => {
  await page.goto(`${BASE}/glossary`);
  await toXlv(page);
  // XLV is the second of the day's two cards.
  await page.getByTestId("panel-prev").click();
  await at(page, TXN);
  await show(page);
  await panel(page).getByTestId("candidate-event").click();
  await at(page, ADI);
  for (const url of [TXN, XLV, MDT]) {
    await page.goBack();
    await at(page, url);
  }
  for (const url of [XLV, TXN, ADI]) {
    await page.goForward();
    await at(page, url);
  }
  await page.getByTestId("detail-close").click();
  await onDay(page);
  await page.goBack();
  await expect(page).toHaveURL(`${BASE}/glossary`);
});

test("a Back the moment an event opens, then Forward: Close still leaves the chain once", async ({ page }) => {
  // Back is asked for as the event's entry goes into the history, and the page is kept busy until it has come: the
  // entry has to have its depth by then (components/PanelLinks.tsx), or Close leaves the card behind the day.
  await page.addInitScript(() => {
    const push = history.pushState.bind(history);
    let done = false;
    history.pushState = (...entry) => {
      push(...entry);
      if (done || !location.search.includes("event=")) return;
      done = true;
      history.back();
      for (const until = performance.now() + 100; performance.now() < until;);
      document.documentElement.setAttribute("data-went-back", "");
    };
  });
  await page.goto(`${BASE}/glossary`);
  await open(page, PATH);
  await tile(page, "TXN").click();
  await at(page, TXN);
  await show(page);
  await panel(page).getByTestId("candidate-event").click();
  await expect(page.locator("html")).toHaveAttribute("data-went-back", "");
  await at(page, TXN);
  await expect(panel(page).getByTestId("candidate-event")).toBeVisible();
  await page.goForward();
  await at(page, ADI);
  await expect(panel(page).getByTestId("event-detail")).toBeVisible();
  await page.getByTestId("detail-close").click();
  await onDay(page);
  await page.goBack();
  await expect(page).toHaveURL(`${BASE}/glossary`);
});

test("a card's own address, then an event: Close shows the day, and one Back is the page before", async ({ page }) => {
  await page.goto(`${BASE}/glossary`);
  await open(page, TXN);
  await show(page);
  await panel(page).getByTestId("candidate-event").click();
  await at(page, ADI);
  await page.getByTestId("detail-close").click();
  await onDay(page);
  await page.goBack();
  await expect(page).toHaveURL(`${BASE}/glossary`);
});

test("an event's own address, then a card: the day's line of releases, closed behind them, is still closed after Close", async ({ page }) => {
  await open(page, MDT);
  await show(page);
  await panel(page).getByTestId("step-card").click();
  await at(page, XLV);
  await page.getByTestId("detail-close").click();
  await onDay(page);
  // The focus moves after the event's panel would have opened the line, so the line is read after it.
  await expect(tile(page, "XLV")).toBeFocused();
  await expect(page.getByTestId("releases")).not.toHaveAttribute("open");
});

// The history, the focus and the scrolling after it are each engine's own. One window: a phone's.
test("the last card's way on leaves a whole chain once and lands on the day's releases", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "one window size");
  await open(page, PATH);
  // Every card but the one the chain ends on.
  await page.evaluate(() => {
    const day = document.querySelector("[data-day]")!, cards = JSON.parse(day.getAttribute("data-day-cards")!) as string[];
    localStorage.setItem("mca.revealed", JSON.stringify({ [day.getAttribute("data-day")!]: cards.filter((c) => c !== "own-way-xlv") }));
  });
  await toXlv(page);
  await expect(panel(page).getByTestId("last-card")).toHaveCount(0);
  await show(page);
  // This day has no brief, so its releases are what comes next.
  const place = page.getByTestId("releases-summary");
  await panel(page).getByTestId("last-card").getByRole("link", { name: "This day’s releases" }).click();
  await onDay(page);
  await expect(place).toBeFocused();
  // Just below the pinned menu, and it stays there once the browser has done its own scrolling for the step back.
  await landsBelowMenu(place);
  await settled(page);
  await landsBelowMenu(place);
  await page.goForward();
  await at(page, MDT);
});

// The line loses its names as it opens, so what it holds moves up by their height: each engine scrolls for that in its
// own way, or not at all. One window: a phone's, where the names take the most lines.
test("the releases opened from their last words start below the menu; opened with their first in view, nothing moves", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "one window size");
  await open(page, PATH);
  const line = page.getByTestId("releases-summary"), releases = page.getByTestId("releases");
  await codeHolds(releases);
  /** Scrolls until `px` of the line are left below the menu, then taps the line on its last words. */
  const tapWithInView = async (px: number) => {
    // In a loop: the menu is pinned only once the page has scrolled to it, and until then it is measured further down.
    await expect.poll(() => line.evaluate((e, left) => {
      const off = Math.round(e.getBoundingClientRect().bottom - document.querySelector('[data-testid="section-nav"]')!.getBoundingClientRect().bottom - left);
      if (Math.abs(off) > 1) scrollBy({ top: off, behavior: "instant" });
      return Math.abs(off) <= 1;
    }, px)).toBe(true);
    const box = (await line.boundingBox())!, from = await page.evaluate(() => scrollY);
    await page.mouse.click(box.x + 60, box.y + box.height - 15);
    await expect(releases).toHaveAttribute("open", "");
    return from;
  };
  const height = Math.ceil((await line.boundingBox())!.height);
  expect(height).toBeGreaterThan(90); // three lines of names or more, so there is something to lose
  await tapWithInView(40);
  await landsBelowMenu(line);
  await line.click();
  await expect(releases).not.toHaveAttribute("open");
  const from = await tapWithInView(height + 60);
  // Read two frames on: a scroll would come in the first.
  expect(await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(scrollY)))))).toBe(from);
});

test("Escape does as Close does, from either end", async ({ page }) => {
  await toAdi(page);
  await escape(page);
  await onDay(page);
  await expect(page.locator("#event-earnings-adi-2026-11-24")).toBeFocused();
  await toXlv(page);
  await escape(page);
  await onDay(page);
  await expect(tile(page, "XLV")).toBeFocused();
});

test("Escape the moment a panel is drawn, while the page is still busy, closes it", async ({ page }) => {
  // A busy phone, made certain: from the moment the panel is in the page, React's own queue waits a second. What it does
  // in the step that draws the panel is done by then, and what it leaves for after the paint is not.
  await page.addInitScript(() => {
    let until = 0;
    const own = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage")!;
    Object.defineProperty(MessagePort.prototype, "onmessage", { ...own, set(f: ((e: MessageEvent) => void) | null) {
      own.set!.call(this, f && ((e: MessageEvent) => {
        const wait = until - performance.now();
        if (wait > 0) setTimeout(() => f.call(this, e), wait); else f.call(this, e);
      }));
    } });
    new MutationObserver((_, seen) => {
      if (!document.querySelector("dialog.detail")) return;
      seen.disconnect();
      until = performance.now() + 1000;
      document.documentElement.dataset.drawn = "";
    }).observe(document, { childList: true, subtree: true });
  });
  await open(page, PATH);
  await tile(page, "TXN").click();
  await page.locator("html[data-drawn]").waitFor();
  await page.keyboard.press("Escape");
  await onDay(page);
  await expect(tile(page, "TXN")).toBeFocused();
});

test("in practice mode both links wait with what they stand in, and the event says why its chain is hidden and what opens it", async ({ page }) => {
  await open(page, TXN);
  await expect(panel(page).getByTestId("candidate-event")).toBeHidden();
  await show(page);
  await panel(page).getByTestId("candidate-event").click();
  await at(page, ADI);
  // XLV's card is still unread, so this chain waits. No story waits with it: this day has none written.
  await expect(panel(page).getByTestId("event-chain")).toBeHidden();
  const bar = panel(page).getByTestId("why-bar");
  await expect(bar).toContainText("Practice mode: how this day’s moves fit its usual chain stays hidden until you have shown every card, or choose to show it.");
  await expect(bar.getByTestId("why-left")).toHaveText("1 of 2 cards still to show.");
  await expect(bar.getByTestId("why-show")).toHaveText("Show the explanation");

  await open(page, MDT);
  await expect(panel(page).getByTestId("step-card")).toBeHidden();
  await show(page);
  await expect(panel(page).getByTestId("step-card")).toBeVisible();
});

/** Whether a finger's 24 by 24 px at the middle of the link lands on it at every point. */
const takesAFinger = (link: Locator) => link.evaluate((a) => {
  a.scrollIntoView({ block: "center" });
  const r = a.getBoundingClientRect();
  const missed: string[] = [];
  for (let x = -11; x <= 11; x += 2) for (let y = -11; y <= 11; y += 2) {
    const hit = document.elementFromPoint(r.left + r.width / 2 + x, r.top + r.height / 2 + y);
    if (!hit || !(hit === a || a.contains(hit))) missed.push(`${x},${y}`);
  }
  return missed;
});

test("each link says where it goes, takes a finger, and leaves its panel sound", async ({ page }) => {
  for (const [url, id, name] of [
    [TXN, "candidate-event", "About this event: ADI earnings (Q4 2026)"],
    [MDT, "step-card", "Card for XLV, Health Care Select Sector"],
  ] as const) {
    await open(page, url);
    await show(page);
    const link = panel(page).getByRole("link", { name, exact: true });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("data-testid", id);
    await settled(page);
    expect(await takesAFinger(link)).toEqual([]);
    expect(await page.evaluate(() => { const d = document.querySelector("dialog.detail")!; return d.scrollWidth - d.clientWidth; })).toBeLessThanOrEqual(0);
    const found = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
    expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  }
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  // With JavaScript off Playwright's own click waits for a stillness it cannot see, so the pointer does it, and the link
  // has to stand still between being measured and being tapped. So: not before the panel has stopped sliding in (asked
  // again and again, as a promise in the page may never settle here), and not by the wheel, whose scrolling WebKit shows
  // late: it once moved the link by 20 px, most of its height, after it was measured.
  async function tap(page: Page, link: Locator) {
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
    await link.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const b = (await link.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  }

  test("both are plain links, nothing is hidden, and Close goes to the day", async ({ page }) => {
    await page.goto(BASE + TXN);
    // tap() brings its link into view by itself, which would hide a panel nobody can scroll.
    const { overflow, more } = await panel(page).evaluate((d) => ({ overflow: getComputedStyle(d).overflowY, more: d.scrollHeight - d.clientHeight }));
    expect(["auto", "scroll"]).toContain(overflow);
    expect(more).toBeGreaterThan(0);
    await tap(page, page.getByTestId("candidate-event"));
    await at(page, ADI);
    await expect(page.getByTestId("event-chain")).toBeVisible();
    await page.goto(BASE + MDT);
    await tap(page, page.getByTestId("step-card"));
    await at(page, XLV);
    await tap(page, page.getByTestId("detail-close"));
    await onDay(page);
  });
});

test("a card says when in the day it moved, before the call, and leads to that day's events and back", async ({ page }) => {
  await open(page, TXN);
  const timing = panel(page).getByTestId("card-numbers").getByTestId("card-timing");
  await expect(timing).toContainText("Half of TXN’s move that day was first in place by 9:40 a.m. ET, in the first 30 minutes.");
  await expect(timing.getByTestId("timing-releases")).toHaveText(/^Scheduled releases between the last close and this one: Industrial Production.*, 9:15 a\.m\. ET\.$/);
  // Counted, not named: the reader hasn't made a call yet.
  await expect(timing.getByTestId("timing-results")).toHaveText("8 companies’ results also came out in this stretch: see Events and reactions.");
  await expect(panel(page).getByTestId("card-why")).toBeHidden();
  const wide = await panel(page).evaluate((d) => d.scrollWidth - d.clientWidth);
  expect(wide, "the panel scrolls sideways").toBeLessThanOrEqual(0);
  await settled(page);
  const axe = await new AxeBuilder({ page }).withTags(A11Y_TAGS).include("[data-testid=card-timing]").analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  await timing.getByRole("link", { name: "Events and reactions" }).click();
  await at(page, `${PATH}?ref=events`);
  await expect(panel(page).getByTestId("reaction-same-close")).toHaveCount(1);
  // The eight stand under the words the card used, with the release; what came after the close is apart.
  await expect(panel(page).getByRole("list", { name: "Between the last close and this one" }).getByRole("listitem")).toHaveCount(9);
  await expect(panel(page).getByRole("list", { name: "After this day’s close" }).getByRole("listitem")).toHaveCount(4);
  await page.goBack();
  await at(page, TXN);
  await expect(timing).toBeVisible();
  // The release's name opens the release, and Back brings the card.
  await timing.getByRole("link", { name: /^Industrial Production/ }).click();
  await at(page, `${PATH}?event=industrial-production-2026-11-24`);
  await expect(panel(page).getByRole("heading", { level: 2, name: "Industrial production", exact: true })).toBeFocused();
  await page.goBack();
  await at(page, TXN);
  await expect(timing).toBeVisible();
  // The part beyond a usual link is named as that, not as the whole move.
  await open(page, XLV);
  await expect(timing).toContainText("The part of XLV’s move beyond its usual link to SPY: half of it was first in place by 9:40 a.m. ET");
});
