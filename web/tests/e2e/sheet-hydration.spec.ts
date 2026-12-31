import { expect, test, type Locator, type Page } from "@playwright/test";
import { recordFrames } from "./frame-record";
import { openCases } from "./folds";
import { holdScripts } from "./hold-scripts";
import { codeHolds, settled } from "./settled";

// A card's sheet drawn by the server is open before the page's code runs; once it runs, the sheet becomes a modal
// dialog (components/DetailPanel.tsx). On a slow phone the reader is already in the sheet by then, so that step must not
// undo what they did: it must not scroll the sheet or slide it in again, and a tap under way when it runs must land
// where it began.
// The page's code is held (./hold-scripts.ts) so the reader acts before it runs, every time.

const sheet = (page: Page) => page.getByTestId("detail-panel");
const modal = (page: Page) => page.locator("dialog.detail:modal");
const scrollTop = (page: Page) => sheet(page).evaluate((d) => d.scrollTop);

async function tapAcrossHydration(page: Page, motion: "on" | "reduced") {
  const release = await holdScripts(page);
  await page.goto("/days/2024-05-07?card=size-cper", { waitUntil: "commit" });
  const radio = page.getByTestId("past-cases").getByRole("radio", { name: /CPER Apr 26, 2024/ });
  await openCases(page);
  await expect(radio).not.toBeChecked();
  await expect(modal(page)).toHaveCount(0); // the page's code has not run

  // The reader scrolls the sheet to the case and presses on it.
  // With reduced motion the sheet has no slide-in at all, so there is none for the step to replay.
  if (motion === "reduced") expect(await sheet(page).evaluate((d) => d.getAnimations().length)).toBe(0);
  await radio.scrollIntoViewIfNeeded();
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(0);
  const box = (await radio.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();

  // The page's code runs while the finger is down; then the finger lifts.
  await release();
  await expect(modal(page)).toHaveCount(1);
  // Nothing has moved under the finger: not the sheet's scroll, not the sheet (its slide-in does not play again).
  expect(await scrollTop(page)).toBe(before);
  expect(await sheet(page).evaluate((d) => d.getAnimations().length)).toBe(0);
  expect(await radio.boundingBox()).toEqual(box);
  await page.mouse.up();

  await expect(radio).toBeChecked();
  await expect(page).toHaveURL(/[?&]case=CPER-2024-04-26/);
  expect(await scrollTop(page)).toBe(before);
}

test("a tap begun before the page's code runs lands where it began, and the sheet stays where it was scrolled", async ({ page }) => {
  await tapAcrossHydration(page, "on");
});

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test("the same tap lands, with no slide-in to replay", async ({ page }) => {
    await tapAcrossHydration(page, "reduced");
  });
});

// @cdp: slows the slide-in with Chromium's DevTools protocol (Animation.setPlaybackRate) to see it running.
test("a sheet opened by a click slides in and starts at its heading, with the focus on it", { tag: "@cdp" }, async ({ page }) => {
  await page.goto("/days/2024-05-07");
  await expect(page.locator("html")).toHaveAttribute("data-live", ""); // the page's code has run: the click opens it in place
  // The slide-in runs at a tenth of its speed (2 s, not 200 ms), so it is surely still running when it is looked for.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
  await page.locator("#card-size-cper a.tile__link").click();
  await expect(page).toHaveURL(/[?&]card=size-cper/);
  await expect(modal(page)).toHaveCount(1);
  expect(await sheet(page).evaluate((d) => d.getAnimations().map((a) => a.playState))).toEqual(["running"]);
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
  await expect(page.locator("#panel-title")).toBeFocused();
  expect(await scrollTop(page)).toBe(0);
  await expect(page.locator("#panel-title")).toBeInViewport();
});

test("a sheet's address with a place in it opens at that place, with the focus on the heading", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper#detail-size-cper-past");
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator("#panel-title")).toBeFocused();
  expect(await scrollTop(page)).toBeGreaterThan(0);
  await expect(page.locator("#detail-size-cper-past")).toBeInViewport();
});

// The same address loaded on a slow phone: the browser has already scrolled the open sheet to the place before the
// page's code runs, and the reader may scroll on from there. Making the sheet modal must not move it either way.
async function anchoredBeforeCode(page: Page) {
  const release = await holdScripts(page);
  await page.goto("/days/2024-05-07?card=size-cper#detail-size-cper-past", { waitUntil: "commit" });
  await expect(sheet(page)).toBeVisible();
  await expect(modal(page)).toHaveCount(0);
  await expect.poll(() => scrollTop(page), { message: "the browser scrolled the sheet to the place" }).toBeGreaterThan(0);
  await expect(page.locator("#detail-size-cper-past")).toBeInViewport();
  return { release, anchored: await scrollTop(page) };
}

test("a sheet's address with a place in it, scrolled on before the page's code runs, stays where the reader scrolled it", async ({ page }) => {
  const { release } = await anchoredBeforeCode(page);
  // Safari's engine can still be settling the address's place when the sheet first stands at it, and takes a wheel sent
  // then back again. Two drawn frames later it is done; the place is read then.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const anchored = await scrollTop(page);
  // A real wheel, as a reader scrolls: WebKit can undo a scroll made by script here, taking the sheet back to the
  // address's place before the page's code runs (seen on CI). If the wheel moves nothing, this fails here.
  const box = (await sheet(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scrollTop(page), { message: "the wheel scrolled the sheet" }).toBe(anchored + 120);
  const moved = await scrollTop(page);
  expect(moved).toBe(anchored + 120);
  await release();
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator("#panel-title")).toBeFocused();
  expect(await scrollTop(page)).toBe(moved);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await scrollTop(page)).toBe(moved);
});

test("a sheet's address with a place in it, left alone before the page's code runs, stays at the place the browser scrolled to", async ({ page }) => {
  const { release, anchored } = await anchoredBeforeCode(page);
  await release();
  await expect(modal(page)).toHaveCount(1);
  // Making the sheet modal (close, then showModal) keeps its scroll: if an engine ever reset it, this says so.
  expect(await scrollTop(page)).toBe(anchored);
  await expect(page.locator("#detail-size-cper-past")).toBeInViewport();
});

// A case chosen before the page's code runs is chosen by the radio alone (CSS follows it), with nothing listening. The
// address must still take it once the code runs, or a reload or a shared link opens another case.
async function choseBeforeCode(page: Page) {
  const release = await holdScripts(page);
  await page.goto("/days/2024-05-07?card=size-cper", { waitUntil: "commit" });
  const radio = page.getByTestId("past-cases").getByRole("radio", { name: /CPER Apr 26, 2024/ });
  await openCases(page);
  await expect(radio).not.toBeChecked();
  await expect(modal(page)).toHaveCount(0); // the page's code has not run
  await radio.click();
  await expect(radio).toBeChecked();
  await expect(modal(page)).toHaveCount(0); // and still has not
  await expect(page).toHaveURL(/\?card=size-cper$/);
  await release();
  await expect(modal(page)).toHaveCount(1);
  return radio;
}

/** A term's explanation opened in the sheet before the page's code runs. */
async function explainedBeforeCode(page: Page) {
  const release = await holdScripts(page);
  await page.goto("/days/2024-05-07?card=size-cper", { waitUntil: "commit" });
  const word = sheet(page).getByRole("button", { name: "usual daily swing" }).first();
  await word.click();
  const pop = sheet(page).locator(`[id="${await word.getAttribute("popovertarget")}"]`);
  await expect(pop).toBeVisible();
  await expect(modal(page)).toHaveCount(0); // the page's code has not run
  return { release, word, pop };
}

test("a term's explanation opened before the page's code runs is still open, in its place, once it runs", async ({ page }) => {
  const { release, word, pop } = await explainedBeforeCode(page);
  await settled(page); // it stands beside its word, which is still sliding in with the sheet
  const before = await pop.boundingBox();
  await release();
  await expect(modal(page)).toHaveCount(1);
  await expect(pop).toBeVisible();
  await settled(page);
  expect(await pop.boundingBox()).toEqual(before);
  // It is the word's own still: a press on the word closes it and doesn't open it again.
  await word.press("Enter");
  await expect(pop).toBeHidden();
  // Opened again, Escape closes it alone: the sheet stays.
  await word.press("Enter");
  await expect(pop).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pop).toBeHidden();
  await expect(modal(page)).toHaveCount(1);
});

test("a term's explanation closed again before the page's code runs stays closed", async ({ page }) => {
  const { release, word, pop } = await explainedBeforeCode(page);
  await word.press("Enter");
  await expect(pop).toBeHidden();
  await release();
  await expect(modal(page)).toHaveCount(1);
  await expect(word).toBeFocused();
  await expect(pop).toBeHidden();
});

test("a table the reader is on when the page's code arrives keeps the focus, and stops being a tab stop once they leave", async ({ page }) => {
  const release = await holdScripts(page);
  await page.goto("/days/2023-12-19?ref=glance", { waitUntil: "commit" });
  const box = page.getByRole("region", { name: "The day at a glance" });
  await box.focus();
  await expect(box).toBeFocused();
  await release();
  // The code has run and the tables are measured: the one on the page behind, which fits too, is no tab stop any more.
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator(".table-scroll:not(dialog *)").first()).not.toHaveAttribute("tabindex");
  expect(await box.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0); // it fits, so nothing but the reader keeps it one
  await expect(box).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(box).not.toBeFocused();
  await expect(box).not.toHaveAttribute("tabindex");
});

test("a past case chosen before the page's code runs is in the address once it runs", async ({ page }) => {
  const radio = await choseBeforeCode(page);
  await expect(page).toHaveURL(/\?card=size-cper&case=CPER-2024-04-26$/);
  await expect(radio).toBeChecked();
});

test("a reload after that early choice, and its address opened afresh, show the case chosen", async ({ page, context }) => {
  const radio = await choseBeforeCode(page);
  await expect(page).toHaveURL(/[?&]case=CPER-2024-04-26/);
  await page.reload();
  await expect(modal(page)).toHaveCount(1);
  await expect(radio).toBeChecked();
  await expect(page).toHaveURL(/\?card=size-cper&case=CPER-2024-04-26$/);
  // A browser can put a form's choices back on a reload by itself; a new tab has only the address to go by.
  const shared = await context.newPage();
  await shared.goto(page.url());
  await expect(shared.getByTestId("past-cases").getByRole("radio", { name: /CPER Apr 26, 2024/ })).toBeChecked();
});

test("a sheet nobody has touched before the page's code runs keeps its address", async ({ page }) => {
  const release = await holdScripts(page);
  await page.goto("/days/2024-05-07?card=size-cper", { waitUntil: "commit" });
  await expect(page.getByTestId("past-cases").locator("input:checked")).toHaveCount(2); // the case and the unit
  await expect(modal(page)).toHaveCount(0); // the page's code has not run
  await release();
  await expect(modal(page)).toHaveCount(1);
  await expect(page.getByTestId("past-cases")).toHaveAttribute("data-live", ""); // set once the address has been seen to
  await expect(page).toHaveURL(/\?card=size-cper$/);
});

// A tile tapped before the page's code runs is a plain link: the card loads as a page of its own, over an entry for the
// day it was tapped on. Closing the card must still leave the day once, so the next Back goes to the page before it.
const depth = (page: Page) => page.evaluate(() => (history.state?.panelDepth as number | undefined) ?? 0);
async function openedBeforeCode(page: Page) {
  await page.goto("/days");
  const release = await holdScripts(page);
  await page.goto("/days/2023-12-19", { waitUntil: "commit" });
  await page.locator("#card-own-way-xlv a.tile__link").click();
  await expect(page).toHaveURL(/\/days\/2023-12-19\?card=own-way-xlv$/);
  await expect(modal(page)).toHaveCount(0); // the page's code has not run
  await release();
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
}

test("a card opened before the page's code runs, then closed: one Back leaves the day", async ({ page }) => {
  await openedBeforeCode(page);
  await page.getByTestId("detail-close").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
});

test("the same after going on to the next card: Close, and one Back leaves the day", async ({ page }) => {
  await openedBeforeCode(page);
  await page.getByTestId("panel-next").click();
  await expect(page).toHaveURL(/\?card=own-way-xlf$/);
  await page.getByTestId("detail-close").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
});

test("the same after a reload, and after going away and coming back: still one Back", async ({ page }) => {
  await openedBeforeCode(page);
  await expect.poll(() => depth(page)).toBe(1);
  await page.reload();
  await expect(modal(page)).toHaveCount(1);
  expect(await depth(page)).toBe(1);
  await page.goto("/terms");
  await page.goBack();
  await expect(page).toHaveURL(/\?card=own-way-xlv$/);
  await expect(modal(page)).toHaveCount(1);
  expect(await depth(page)).toBe(1); // read from its entry, not counted again
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
});

test("Next card tapped before the page's code runs, too: Close shows the day, and one Back leaves it", async ({ page }) => {
  const framesSoFar = await recordFrames(page);
  await page.goto("/days");
  const release = await holdScripts(page);
  await page.goto("/days/2023-12-19", { waitUntil: "commit" });
  await page.locator("#card-own-way-xlv a.tile__link").click();
  await expect(page).toHaveURL(/\?card=own-way-xlv$/);
  // In WebKit this tap has hung, now and then, on a page that gave it no animation frame. The record of the page's
  // frames and fonts goes to the run's log, whether the tap lands or not; a tap that hangs still fails the test.
  const log = async (when: string) => console.log(`FRAMES ${test.info().project.name} ${when}: ${await framesSoFar()}`);
  try {
    await page.getByTestId("panel-next").click({ timeout: 10_000 });
  } catch (e) {
    await log("tap hung");
    await release();
    await page.waitForTimeout(2000);
    await log("2 s after the page's code was let go");
    throw e;
  }
  await expect(page).toHaveURL(/\?card=own-way-xlf$/);
  await log("tap landed");
  await expect(modal(page)).toHaveCount(0); // the page's code has not run
  await release();
  await expect(modal(page)).toHaveCount(1);
  // The browser's own list of entries says how far back the day is. One without it starts afresh at this card, as for
  // any card's address, so the first card is still behind the day.
  const lists = await page.evaluate(() => "navigation" in window);
  // In the run's log: which of the two outcomes below this browser was held to.
  console.log(`${test.info().project.name}: the browser ${lists ? "lists" : "does not list"} its entries`);
  await expect.poll(() => depth(page)).toBe(lists ? 2 : 0);
  await page.getByTestId("detail-close").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await page.goBack();
  await expect(page).toHaveURL(lists ? /\/days$/ : /\?card=own-way-xlv$/);
});

// Reached by a link inside the site, not by its address: the router was there before the day, and heard Back first. The
// count of cards behind was then one too many, and Close went past the day.
test("on a day reached inside the site: Next card, Back, Close shows the day, and one Back leaves it; the same after another day's card", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "one window size");
  const DAY = /\/days\/2024-12-03$/, HD = /\?card=own-way-hd$/, JNJ = /\?card=streak-jnj-200d$/;
  const card = async (url: RegExp) => { await expect(page).toHaveURL(url); await expect(modal(page)).toHaveCount(1); };
  /** From JNJ's card: the next one, back, and Close. */
  const nextBackClose = async () => {
    await page.getByTestId("panel-next").click();
    await card(HD);
    await page.goBack();
    await card(JNJ);
    await expect(page.getByTestId("panel-next")).toBeVisible();
    await page.getByTestId("detail-close").click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page).toHaveURL(DAY);
    await expect(page.locator("#card-streak-jnj-200d a.tile__link")).toBeFocused();
  };
  await page.goto("/days");
  const day = page.locator('main a[href="/days/2024-12-03"]').first();
  await codeHolds(day); // so the day opens in place
  await day.click();
  await expect(page).toHaveURL(DAY);
  await page.locator("#card-streak-jnj-200d a.tile__link").click();
  await card(JNJ);
  await nextBackClose();

  await page.locator("#card-streak-jnj-200d a.tile__link").click();
  await card(JNJ);
  await sheet(page).getByTestId("why-show").click();
  await sheet(page).locator('a[href^="/days/2024-07-16?card="]').first().click();
  await card(/2024-07-16\?card=/);
  await page.goBack();
  await card(JNJ);
  await nextBackClose();
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
});

// Without every sign that the day is right behind it, a card's page load is the start of its walk, and Close puts the
// day in its place: going back from there would leave the app, or do nothing.
test("a card's address opened from elsewhere: Close shows the day, and Back goes to the page before", async ({ page }) => {
  await page.goto("/days");
  await page.goto("/days/2023-12-19?card=own-way-xlv");
  await expect(modal(page)).toHaveCount(1);
  expect(await depth(page)).toBe(0);
  await page.getByTestId("detail-close").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
});

test("a card opened from the day in a new tab: nothing is behind it, and Close still shows the day", async ({ page, context }) => {
  await page.goto("/days/2023-12-19");
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  const opened = context.waitForEvent("page");
  await page.locator("#card-own-way-xlv a.tile__link").click({ modifiers: ["ControlOrMeta"] });
  const tab = await opened;
  await expect(tab).toHaveURL(/\?card=own-way-xlv$/);
  await expect(modal(tab)).toHaveCount(1);
  expect(await tab.evaluate(() => history.length)).toBe(1);
  await tab.getByTestId("detail-close").click();
  await expect(sheet(tab)).toHaveCount(0);
  await expect(tab).toHaveURL(/\/days\/2023-12-19$/);
});

test("a card opened early where the browser withholds the referrer: Close still shows the day", async ({ page }) => {
  await page.route(/\/days\/2023-12-19$/, async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, headers: { ...r.headers(), "referrer-policy": "no-referrer" } });
  });
  await openedBeforeCode(page);
  expect(await page.evaluate(() => document.referrer)).toBe("");
  expect(await depth(page)).toBe(0);
  await page.getByTestId("detail-close").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
});

// The history, the kept page and the scrolling are each engine's own. One window: a phone's, where a card is longest.
test("Back to a card finds it where the reader left it, by a source and by another day's card; a reload starts at its top", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "one window size");
  await page.route("https://example.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>A story</title><h1>A story</h1>" }));
  // Where the card stands and what has the focus, once two frames have been drawn.
  const stands = () => page.evaluate(() => new Promise<{ top: number; on: string | null }>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const d = document.querySelector("dialog.detail:modal"), a = document.activeElement;
    done({ top: d ? Math.round(d.scrollTop) : -1, on: a?.getAttribute("href") ?? a?.id ?? null });
  }))));
  /** Out by a link near the card's foot, and Back. */
  const outAndBack = async (link: Locator, there: () => Promise<void>) => {
    await link.evaluate((a) => a.scrollIntoView({ block: "center", behavior: "instant" }));
    const { top } = await stands(), href = await link.getAttribute("href");
    expect(top).toBeGreaterThan(500);
    await link.click();
    await there();
    await page.goBack();
    await expect(modal(page)).toHaveCount(1);
    await expect.poll(stands, "the card's place, and the link left by").toEqual({ top, on: href });
  };

  // Practice mode, the explanation opened: it opens again only once the page's code has run, so the card is short at first.
  await page.goto("/days/2023-12-19?card=own-way-smh");
  await expect(modal(page)).toHaveCount(1);
  await sheet(page).getByTestId("why-show").click();
  await page.evaluate(() => {
    const w = window as unknown as { kept?: boolean };
    window.addEventListener("pageshow", (e) => { w.kept = e.persisted; });
  });
  await outAndBack(sheet(page).locator('a[href^="https://example.com/"]:visible').last(), async () => { await expect(page.getByRole("heading", { name: "A story" })).toBeVisible(); });
  const kept = await page.evaluate(() => (window as unknown as { kept?: boolean }).kept === true);
  console.log(`Back from a source, ${project.name}: ${kept ? "the page was kept whole" : "the page was loaded again"}`);
  // A page kept whole draws no card anew. Where this browser keeps none, it is told that it did: the card at its top, and
  // the same event a kept page gets.
  const { top, on } = await stands();
  await sheet(page).evaluate((d) => { d.scrollTop = 0; window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await expect.poll(stands, "the place, on a page kept whole").toEqual({ top, on });
  // From here it is the reader's: what they scroll to stays.
  await sheet(page).evaluate((d) => { d.scrollTop = 200; });
  await page.waitForTimeout(1200);
  expect((await stands()).top).toBe(200);
  await page.reload();
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator("#panel-title")).toBeFocused();
  await page.waitForTimeout(1200);
  expect((await stands()).top).toBe(0);

  await page.goto("/days/2024-12-03?card=streak-jnj-200d");
  await expect(modal(page)).toHaveCount(1);
  await sheet(page).getByTestId("why-show").click();
  await outAndBack(sheet(page).locator('a[href^="/days/2024-07-16?card="]:visible').last(), async () => {
    await expect(page).toHaveURL(/2024-07-16\?card=/);
    await expect(modal(page)).toHaveCount(1);
    expect((await stands()).top).toBe(0);
  });
});
