import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { firstFrame } from "./first-frame";
import { codeHolds, settled } from "./settled";
import { practiceOff } from "./practice";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// The day page as tiles: what happened first, why next, detail in a panel with its own URL.

const packOf = (date: string) => packs.briefs.find((b) => b.date === date)!.data_pack;

async function expectNoA11yViolations(page: Page) {
  // Let the panel finish sliding in: mid-fade, text is measured at part opacity.
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  // With axe's own words for each, which give a contrast's two colours and its ratio.
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} (${[...n.any, ...n.all, ...n.none].map((c) => c.message).join("; ")})`).join(", ")}`)).toEqual([]);
}

test("cards are tiles: name, move, rarity, gist and cause, and nothing more until opened", async ({ page }) => {
  await practiceOff(page);
  await page.goto("/days/2023-12-19");
  const tiles = page.locator("article.tile");
  await expect(tiles).toHaveCount(packOf("2023-12-19").cards.length);
  const first = tiles.first();
  await expect(first.getByRole("heading", { level: 3 })).toHaveText("SMH");
  await expect(first.getByRole("link")).toHaveCount(1);
  await expect(first.getByTestId("card-move")).toBeVisible();
  await expect(first.getByTestId("rarity-badge")).toBeVisible();
  await expect(first.getByTestId("card-takeaway")).toBeVisible();
  await expect(first.getByTestId("cause-line")).toHaveAttribute("data-kind", "reported");
  await expect(page.getByTestId("split-bar")).toHaveCount(0);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
});

test("an open card says its cause under the move; the link goes down to why, and Close still shows the day", async ({ page }) => {
  await practiceOff(page);
  await page.goto("/days/2023-12-19");
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  const tile = page.locator("article.tile").first();
  const said = await tile.getByTestId("cause-line").textContent();
  await tile.getByRole("link").click();
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("cause-line")).toHaveText(said!);
  await expect(panel.getByTestId("cause-line")).toBeInViewport();
  const why = panel.getByRole("heading", { level: 3, name: "Why it moved" });
  await expect(why).not.toBeInViewport();
  await settled(page);
  await expectNoA11yViolations(page);

  const entries = await page.evaluate(() => history.length);
  await panel.getByRole("link", { name: "Read why it moved" }).click();
  await expect(why).toBeFocused();
  await expect(why).toBeInViewport();
  expect(await page.evaluate(() => history.length)).toBe(entries);
  await expect(page).toHaveURL(/\/days\/2023-12-19\?card=own-way-smh$/);

  await panel.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
});

test("in practice mode a card's cause and its place in the day wait, on the tile and in the panel, until it is shown", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const tile = page.locator("article.tile").first();
  await expect(tile.getByTestId("card-move")).toBeVisible();
  await expect(tile.getByTestId("tile-relation")).toBeHidden();
  // Nothing gives away that there is a driver: not the link's name, nor a gap where the label waits.
  await expect(tile.getByRole("link")).toHaveAccessibleName("SMH");
  const heights = () => page.locator("article.tile").evaluateAll((all) => all.map((t) => t.getBoundingClientRect().height));
  const held = await heights();
  expect(await page.locator("article.tile .tile__from").count()).toBeGreaterThan(0);
  await codeHolds(tile); // or the page's code would put them back
  await page.locator("article.tile .tile__from").evaluateAll((all) => all.forEach((p) => p.remove()));
  expect(await heights()).toEqual(held);
  await expect(page.locator("article.tile .tile__from"), "still gone").toHaveCount(0);

  await page.goto("/days/2023-12-19?card=own-way-smh");
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("facts-beside")).toBeVisible();
  await expect(panel.getByTestId("card-answer")).toBeHidden();
  await expect(panel.getByRole("link", { name: "Read why it moved" })).toHaveCount(0);

  await panel.getByTestId("why-show").click();
  await expect(panel.getByTestId("cause-line")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Read why it moved" })).toBeVisible();
  // Shown for good: also when the card, and the day, are opened again.
  await page.reload();
  await expect(panel.getByTestId("cause-line")).toBeVisible();
  await page.goto("/days/2023-12-19");
  await expect(tile.getByTestId("tile-relation")).toHaveText("Moved with the day’s driver");
  await expect(page.locator("article.tile").nth(1).getByTestId("tile-relation")).toBeHidden();
});

test("the cause under the move, and the link down to it, come and go with the practice switch", async ({ page }) => {
  // A brief written by code gives no why to go down to: only what else happened, where something is listed.
  for (const [path, kind, down] of [
    ["/days/2023-12-19?card=own-way-smh", "reported", "Read why it moved"],
    ["/days/2024-12-03?card=streak-jnj-200d", "by_code", "See what else happened that day"],
    ["/days/2024-12-03?card=volume-ktos", "by_code", null],
  ] as const) {
    await page.goto(path);
    const panel = page.getByTestId("detail-panel");
    const line = panel.getByTestId("cause-line");
    const link = panel.getByRole("link", { name: /^(Read why it moved|See what else happened that day)$/ });
    const practice = panel.getByTestId("practice-switch");
    await expect(line).toHaveAttribute("data-kind", kind);
    await expect(practice).toHaveAttribute("aria-checked", "true");
    await expect(line).toBeHidden();
    await expect(link).toHaveCount(0);
    await practice.click();
    await expect(line).toBeVisible();
    if (down) await expect(link).toHaveText(down);
    await expect(link).toHaveCount(down ? 1 : 0);
    if (down) await expect(link).toBeVisible();
    await practice.click();
    await expect(line).toBeHidden();
    await expect(link).toHaveCount(0);
  }
});

test("in practice mode a tile says what happened in the pack's words, and holds its title and cause back", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const first = page.locator("article.tile").first();
  await expect(first.getByRole("heading", { level: 3 })).toHaveText("SMH");
  await expect(first.getByTestId("card-move")).toBeVisible();
  await expect(first.getByTestId("card-takeaway-pack")).toBeVisible();
  // The written title can name the cause, so it waits with the cause line and its sources.
  await expect(first.getByTestId("card-takeaway")).toBeHidden();
  await expect(first.getByTestId("cause-line")).toBeHidden();
  await expect(first.getByTestId("tile-sources")).toBeHidden();
  await expectNoA11yViolations(page);
});

test("an open card gives its figures before any cause: beside the market, other markets that day, and up to this day", async ({ page }) => {
  // 390 as well as 320: more columns fit there, so each is narrower beside its words.
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/days/2024-10-11?card=size-acn");
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("card-is")).toHaveText("Company in IT Consulting & Other Services, Information Technology");
    // Practice mode is on and nothing has been shown: the figures are the day's facts, so they never wait.
    await expect(panel.getByTestId("why-gate").first()).toBeVisible();
    await expect(panel.getByTestId("facts-beside").getByRole("definition")).toHaveText(["+7.73%4.6 times its usual daily swing", "+2.58%", "+4.74%5.1 times its usual daily swing"]);
    await expect(panel.getByTestId("facts-lately").getByRole("definition")).toHaveText(["+9.4%", "+7.4%", "+13.1%", "+73.1%", "+51.7%"]);
    await expect(panel.getByTestId("facts-lately").getByRole("img", { name: /^The last 3 months, each day’s close against Jul 16, 2024/ })).toBeVisible();
    await expect(panel.getByTestId("facts-others")).toContainText("That alone doesn’t show that one moved the other.");
    const wide = await panel.evaluate((el) => [el, ...el.querySelectorAll(".facts, .facts-line")].filter((e) => e.scrollWidth > e.clientWidth + 1).length);
    expect(wide, `wider than the panel at ${width}`).toBe(0);
    await expectNoA11yViolations(page);
  }
});

test("a tile opens its card in a panel with its own URL; Escape closes it and focus returns to the tile", async ({ page }) => {
  await page.goto("/days");
  await page.goto("/days/2023-12-19");
  // Opened in place is what this test is about, so the page's code must be running first. Before that the tile is a
  // plain link: the card loads as a page of its own, and Back after closing it lands on the day again.
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await page.evaluate(() => document.documentElement.setAttribute("data-same-page", ""));
  const link = page.locator("#card-own-way-xlv a.tile__link");
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/days\/2023-12-19\?card=own-way-xlv$/);
  const panel = page.getByRole("dialog", { name: "XLV" });
  await expect(panel).toBeVisible();
  await expect(page.locator("#panel-title")).toBeFocused();
  // In place: the same page, and its entry says it is one panel deep, which is how far Close goes back.
  await expect(page.locator("html")).toHaveAttribute("data-same-page", "");
  await expect.poll(() => page.evaluate(() => history.state?.panelDepth)).toBe(1);
  // Practice mode is on: "The move" is the pack's sentence until the card is open (the writer's can name the cause).
  await expect(panel.getByTestId("what-happened-pack")).toBeVisible();
  await expect(panel.getByTestId("what-happened")).toBeHidden();
  await expectNoA11yViolations(page);

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  await expect(link).toBeFocused();

  // The pinned menu's "Market" opens a section whose own tile is near the foot of the page. However it is left, the
  // reader is at the link they pressed and the page where it was.
  const market = page.getByRole("navigation", { name: "Sections of this day" }).getByRole("link", { name: "Market" });
  const at = () => page.evaluate(() => Math.round(scrollY));
  const was = await at();
  expect(was).toBeGreaterThan(0);
  const glance = page.locator("dialog.detail:modal");
  for (const leave of [() => glance.getByTestId("detail-close").click(), () => page.keyboard.press("Escape"), () => page.goBack()]) {
    await market.click();
    await expect(glance.locator("#panel-title")).toBeFocused();
    await leave();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await expect(market).toBeFocused({ timeout: 2_000 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await at()).toBe(was);
  }
  // Back after closing does not reopen it, or land on the day again: closing went back, not forward.
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
});

test("a card's URL works on its own: refresh, share, and the browser's Back", async ({ page }) => {
  await page.goto("/days/2023-12-19?card=volume-cper");
  await expect(page.getByRole("dialog", { name: "CPER" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "CPER" })).toBeVisible();
  // Reached from outside, Close stays on the day.
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);

  await page.locator("#card-own-way-smh a.tile__link").click();
  await expect(page).toHaveURL(/card=own-way-smh/);
  await page.goBack();
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  // An unknown card opens nothing.
  await page.goto("/days/2023-12-19?card=nope");
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
});

// Two taps on Close before the browser has taken the first one's step: a slow phone, or a very quick double tap.
for (const cards of [1, 2]) {
  test(`cards opened from the day, ${cards} deep: two Closes in one go are one, and stay on the day`, async ({ page }) => {
    await page.goto("/days");
    await page.goto("/days/2023-12-19");
    await page.locator("article.tile a.tile__link").first().click();
    await expect(page.locator("#panel-title")).toBeFocused();
    if (cards === 2) {
      await page.getByTestId("panel-next").click();
      await expect(page.locator(".detail__label")).toHaveText(/^Card 2 of /);
      await expect(page.getByTestId("panel-day")).toHaveText("Dec 19, 2023");
      await expect(page.locator("#panel-title")).toBeFocused();
    }
    await page.getByTestId("detail-close").evaluate((a: HTMLElement) => { a.click(); a.click(); });
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await expect(page).toHaveURL(/\/days\/2023-12-19$/);
    await expect(page.locator("article.tile a.tile__link").nth(cards - 1)).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/days$/);
  });
}

// A tile lies under the page's dark cover once its card is open beside it, and a press on the cover closes the card. So a
// double click on a tile, or an impatient second press, shut what the first one had opened.
test.describe("a second press on a tile, where its card opens beside the page", () => {
  /**
   * Presses a tile, and the same place again as soon as the card is there. Says how long after the card was put on
   * screen the second press came, by the page's own clock, and whether it was the cover that took it.
   */
  async function twice(page: Page, press: (x: number, y: number) => Promise<void>) {
    await page.goto("/days/2023-12-19");
    const link = page.locator("article.tile a.tile__link").first();
    await codeHolds(link);
    await link.evaluate((a) => a.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(() => {
      const w = window as unknown as { __put: number; __second: { after: number; cover: boolean } | null };
      const show = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function () { w.__put = performance.now(); show.call(this); };
      w.__second = null;
      document.addEventListener("click", (e) => {
        if (document.querySelector("dialog.detail:modal")) w.__second ??= { after: e.timeStamp - w.__put, cover: (e.target as Element).matches("dialog.detail") };
      }, true);
    });
    const b = (await link.boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await press(x, y);
    await page.locator("dialog.detail:modal").waitFor(); // looked for in every frame, so the second press comes soon after
    await press(x, y);
    const second = await page.waitForFunction(() => (window as unknown as { __second: { after: number; cover: boolean } | null }).__second);
    return (await second.jsonValue())!;
  }
  /** The card stays, and an ordinary press beside it, once it has stood a while, closes it. A press that came late, on a slow machine, shows nothing: again. */
  async function staysThenCloses(page: Page, press: (x: number, y: number) => Promise<void>) {
    const tries: number[] = [];
    do {
      const { after, cover } = await twice(page, press);
      expect(cover, "the second press falls on the cover").toBe(true);
      tries.push(Math.round(after));
    } while (tries.at(-1)! > 450 && tries.length < 5);
    expect(tries.at(-1), `a second press within 450 ms of the card; the tries: ${tries.join(", ")}`).toBeLessThanOrEqual(450);
    // Past the half second, and with the card at rest: what the second press did would show by now.
    await page.waitForTimeout(700);
    await settled(page);
    await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
    await expect(page).toHaveURL(/card=own-way-smh$/);
    await press(40, 450);
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  }

  test("by mouse: the card stays open; a press beside it later closes it, and Escape closes one at once", async ({ page }, { project }) => {
    test.skip(project.name.endsWith("320"), "the sheet covers the page there: nothing is beside it");
    const press = (x: number, y: number) => page.mouse.click(x, y);
    await staysThenCloses(page, press);
    await page.locator("article.tile a.tile__link").first().click();
    await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  });

  // Left out of WebKit by its tag, though it opens no DevTools session: there the one by mouse is enough.
  test.describe("by touch", () => {
    test.use({ hasTouch: true });
    test("the card stays open, and a tap beside it later closes it", { tag: "@cdp" }, async ({ page }, { project }) => {
      test.skip(project.name.endsWith("320"), "the sheet covers the page there: nothing is beside it");
      await staysThenCloses(page, (x, y) => page.touchscreen.tap(x, y));
    });
  });
});

// A tap while the page's code is taking over: React answers it in place, before the page's own effects have run.
test.describe("a panel link tapped as the page's code takes over", () => {
  const DAY = "/days/2023-12-19";
  const TILE = "article.tile a.tile__link", NEXT = '[data-testid="panel-next"]';
  /** On this address, tap this link right after React first touches it: it writes its mark on it, and nothing else says so. */
  const tapInTheGap = (page: Page, at: string, link: string) => page.addInitScript(({ at, link }) => {
    if (location.pathname + location.search !== at) return;
    const seen = new MutationObserver(() => {
      const a = document.querySelector<HTMLElement>(link);
      if (!a) return;
      seen.disconnect();
      let tapped = false;
      Object.setPrototypeOf(a, new Proxy(Object.getPrototypeOf(a), {
        set(_t, key, value, el) {
          if (!tapped && String(key).startsWith("__reactFiber$")) {
            tapped = true;
            queueMicrotask(() => { document.documentElement.setAttribute("data-tapped", ""); a.click(); });
          }
          return Reflect.defineProperty(el, key, { value, writable: true, configurable: true, enumerable: true });
        },
      }));
    });
    seen.observe(document, { childList: true, subtree: true });
  }, { at, link });
  const onCard = async (page: Page, n: number) => {
    await expect(page.locator(".detail__label")).toHaveText(new RegExp(`^Card ${n} of `));
    await expect(page.locator("#panel-title")).toBeFocused();
  };
  /** Opened by that tap, in place: a page load would have left no mark, and proves nothing. */
  const inPlace = (page: Page) => expect(page.locator("html")).toHaveAttribute("data-tapped", "");
  /** One Close shows the day, and Back after it leaves the day: it is in the history once. */
  const closesToTheDay = async (page: Page) => {
    await page.getByTestId("detail-close").click();
    await expect(page).toHaveURL(new RegExp(`${DAY}$`));
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/days$/);
  };

  for (const deep of [1, 2]) {
    test(`a card on the day, ${deep} deep: Close goes to the day, once`, async ({ page }) => {
      await page.goto("/days");
      await tapInTheGap(page, DAY, TILE);
      await page.goto(DAY);
      await onCard(page, 1);
      await inPlace(page);
      if (deep === 2) {
        await page.getByTestId("panel-next").click();
        await onCard(page, 2);
      }
      await closesToTheDay(page);
    });
  }

  test("Next, on a card that was a page load from the day: Close goes to the day, once", async ({ page }) => {
    await page.goto("/days");
    await page.goto(DAY);
    const first = await page.locator(TILE).first().getAttribute("href");
    await tapInTheGap(page, first!, NEXT);
    // The tile as a plain link, as it is before the page's code has run at all.
    await page.evaluate((href) => { location.href = href; }, first!);
    await onCard(page, 2);
    await inPlace(page);
    await closesToTheDay(page);
  });
});

// A card's own address, Next, then Close: the browser is back on the first card's entry at once, and the panel stays on
// screen until the day's data has come. On a slow phone that is long enough for another tap.
test.describe("while the day a Close asked for is still on its way", () => {
  const DAY = "/days/2023-12-19";
  /** The second card on screen, in a walk that began on the first card's own address, with /days before it. */
  async function closing(page: Page) {
    await page.goto(DAY);
    const ids = await page.locator("article.tile a.tile__link").evaluateAll((a) => a.map((l) => new URL((l as HTMLAnchorElement).href).searchParams.get("card")!));
    await page.goto("/days");
    await page.goto(`${DAY}?card=${ids[0]}`);
    await expect(page.locator("#panel-title")).toBeFocused(); // the page's code has run
    await page.getByTestId("panel-next").click();
    await expect(page).toHaveURL(new RegExp(`\\?card=${ids[1]}$`));
    await expect(page.locator("#panel-title")).toBeFocused();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route((u) => u.pathname === DAY && u.searchParams.has("_rsc") && !u.searchParams.has("card"), async (r) => {
      await gate;
      await r.continue().catch(() => {}); // a request the page has since dropped
    });
    /**
     * Close's own step has been taken, and the day is not there yet: the panel is still in the page. Not always in
     * sight: at an Escape with no tap since the last one, Chromium hides the panel itself, without asking the page.
     */
    const waiting = async () => {
      await expect(page).toHaveURL(new RegExp(`\\?card=${ids[0]}$`));
      await expect(page.getByTestId("detail-panel")).toHaveCount(1);
    };
    /** The day shows, on the tile of the card closed, and Back after it leaves the cards behind. */
    const endsOnTheDay = async (closed = ids[1]) => {
      release();
      await expect(page).toHaveURL(new RegExp(`${DAY}$`));
      await expect(page.getByTestId("detail-panel")).toHaveCount(0);
      await expect(page.locator(`#card-${closed} a.tile__link`)).toBeFocused();
      await page.goBack();
      await expect(page).toHaveURL(/\/days$/);
    };
    return { ids, waiting, endsOnTheDay };
  }

  const ways: [string, (page: Page) => Promise<void>][] = [
    ["a tap on Close", (page) => page.getByTestId("detail-close").click()],
    ["Escape", (page) => page.keyboard.press("Escape")],
  ];
  for (const [name, close] of ways) {
    test(`${name} again, and again, still ends on the day`, async ({ page }) => {
      const { waiting, endsOnTheDay } = await closing(page);
      for (let i = 0; i < 3; i++) { await close(page); await waiting(); }
      await endsOnTheDay();
    });
  }

  test("two Closes in one go are one", async ({ page }) => {
    const { waiting, endsOnTheDay } = await closing(page);
    await page.getByTestId("detail-close").evaluate((a: HTMLElement) => { a.click(); a.click(); });
    await waiting();
    await endsOnTheDay();
  });

  test("Forward is the reader's, back to the card they closed, and Close there ends on the day", async ({ page }) => {
    const { ids, waiting, endsOnTheDay } = await closing(page);
    await page.getByTestId("detail-close").click();
    await waiting();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`\\?card=${ids[1]}$`));
    await page.getByTestId("detail-close").click();
    await waiting();
    await endsOnTheDay();
  });

  test("Forward to the card they closed, then Next: Close there leaves no card behind the day either", async ({ page }) => {
    const { ids, waiting, endsOnTheDay } = await closing(page);
    await page.getByTestId("detail-close").click();
    await waiting();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`\\?card=${ids[1]}$`));
    await page.getByTestId("panel-next").click();
    await expect(page).toHaveURL(new RegExp(`\\?card=${ids[2]}$`));
    await expect(page.locator("#panel-title")).toBeFocused();
    await page.getByTestId("detail-close").click();
    await waiting();
    await endsOnTheDay(ids[2]);
  });
});

test.describe("without JavaScript", () => {
  // Reduced motion: without JavaScript, Playwright's "stable" check never settles on the
  // panel's slide-in (a real browser settles in 200 ms), and this also covers the no-slide path.
  test.use({ javaScriptEnabled: false, contextOptions: { reducedMotion: "reduce" } });
  test("a card's URL is a plain page with the panel open and a Close link", async ({ page }) => {
    await page.goto("/days/2023-12-19?card=own-way-smh");
    const panel = page.getByTestId("detail-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("what-happened")).toBeVisible();
    await expect(page.getByTestId("detail-close")).toHaveAttribute("href", "/days/2023-12-19");
    await page.getByTestId("detail-close").click();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  });
});

test("reference sections are tiles that open in the same panel", async ({ page }) => {
  await page.goto("/days/2024-07-16");
  await expect(page.locator(".ref-tiles > li")).toHaveCount(10);
  await page.locator("#ctx-sectors a").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\?ref=sectors$/);
  const panel = page.getByRole("dialog", { name: "Sectors" });
  await expect(panel.getByRole("heading", { level: 2, name: "Sectors" })).toBeVisible();
  await expect(panel.getByRole("region", { name: "Sectors" })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.keyboard.press("Escape");
  await expect(page.locator("#ctx-sectors a")).toBeFocused();
});

test("on a phone a tile's name and its figure never run into each other, at any common width", async ({ page }, info) => {
  test.skip(info.project.use.viewport?.width !== 320, "narrow screens only");
  for (const date of ["2024-10-11", "2024-12-03", "2024-07-16"]) {
    await page.goto(`/days/${date}`);
    for (const width of [320, 360, 375, 390, 412]) {
      await page.setViewportSize({ width, height: 900 });
      const close = await page.locator("article.tile").evaluateAll((all) => all.flatMap((t) => {
        const text = document.createRange();
        text.selectNodeContents(t.querySelector(".tile__link")!);
        const name = text.getBoundingClientRect();
        const beside = [...t.querySelectorAll(".card__figures > *")].map((e) => e.getBoundingClientRect())
          .filter((r) => r.top < name.bottom && r.bottom > name.top);
        const gap = Math.min(...beside.map((r) => r.left)) - name.right;
        return gap < 8 ? [`${t.getAttribute("data-card-id")}: ${gap.toFixed(1)}px`] : [];
      }));
      expect(close, `${date} at ${width}`).toEqual([]);
    }
  }
});

test("on a phone the tiles are compact rows one under another, nothing runs past the screen, and arrow keys move along them", async ({ page }, info) => {
  test.skip(info.project.use.viewport?.width !== 320, "narrow screens only");
  await page.goto("/days/2024-07-16");
  const n = packOf("2024-07-16").cards.length;
  const tiles = page.locator(".tiles > li");
  await expect(tiles).toHaveCount(n);
  // One column: each tile starts below the one before, at the same left edge, and none is wider than the screen.
  const boxes = await tiles.evaluateAll((ls) => ls.map((l) => l.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })));
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom);
    expect(boxes[i]!.left).toBe(boxes[0]!.left);
  }
  for (const b of boxes) expect(b.right).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  // No swipe and no count to read.
  await expect(page.getByTestId("tiles-count")).toHaveCount(0);
  expect(await page.locator("ol.tiles").evaluate((e) => getComputedStyle(e).overflowX)).toBe("visible");
  const links = page.locator("a.tile__link");
  await links.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(links.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(links.first()).toBeFocused();
  // Every tile is in the tab order: nothing is out of reach.
  for (let i = 1; i < n; i++) await page.keyboard.press("Tab");
  await expect(links.nth(n - 1)).toBeFocused();
  await expect(links.nth(n - 1)).toBeInViewport();
  // Wherever the last Tab leaves the page, the section bar can stand over a tile's name. The size rule counts only the
  // name's own box there, not the whole tile its link covers, so a tile's link is measured by what a finger hits: the
  // largest square in which every point answers with it. Every other target, and every other rule, is axe's.
  const tapped = await links.evaluateAll((as) => as.map((a) => {
    const r = a.closest("article")!.getBoundingClientRect(), cols = Math.floor(r.width / 2), rows = Math.floor(r.height / 2);
    const bars = [...document.querySelectorAll("nav")].filter((n) => /sticky|fixed/.test(getComputedStyle(n).position)).map((n) => n.getBoundingClientRect());
    const from = Math.max(0, ...bars.filter((b) => b.top <= 0).map((b) => b.bottom)), to = Math.min(innerHeight, ...bars.filter((b) => b.bottom >= innerHeight).map((b) => b.top));
    let above: number[] = Array(cols).fill(0), side = 0;
    for (let y = 0; y < rows; y++) {
      const row: number[] = [];
      for (let x = 0; x < cols; x++) {
        const hit = document.elementFromPoint(r.left + x * 2 + 1, r.top + y * 2 + 1) === a;
        row[x] = hit ? 1 + (x ? Math.min(row[x - 1]!, above[x]!, above[x - 1]!) : 0) : 0;
        side = Math.max(side, row[x]! * 2);
      }
      above = row;
    }
    return { name: a.textContent, inView: Math.min(r.bottom, to) - Math.max(r.top, from), side };
  }));
  const seen = tapped.filter((t) => t.inView >= 24);
  expect(seen.length).toBeGreaterThan(2);
  expect(seen.filter((t) => t.side < 24)).toEqual([]);
  const found = [
    ...(await new AxeBuilder({ page }).withTags(A11Y_TAGS).disableRules(["target-size"]).analyze()).violations,
    ...(await new AxeBuilder({ page }).withRules(["target-size"]).exclude("a.tile__link").analyze()).violations,
  ];
  expect(found.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});

test("the count against chance, the story and the markets are never behind a click", async ({ page }) => {
  for (const b of packs.briefs) {
    await page.goto(`/days/${b.date}`);
    const { flags, tests } = b.data_pack.chance;
    await expect(page.getByTestId("head-chance")).toBeVisible();
    await expect(page.getByTestId("head-chance")).toContainText(`${flags} flags in ${tests} tests for anything unusual, about 5 expected by chance`);
    await expect(page.getByTestId("brief")).toBeVisible();
    // Every fixture day carries display.glance, so Markets today stands in for the older key numbers.
    await expect(page.getByTestId("market-strip")).toBeVisible();
    await expect(page.getByTestId("key-numbers")).toHaveCount(0);
    await expect(page.locator("#chance-title")).toBeVisible();
    await expect(page.getByTestId("flag-meaning")).toContainText("marks a reading");
    await expect(page.getByTestId("flag-meaning")).toBeVisible();
    await expect(page.getByTestId("verdict-meaning")).toBeVisible();
    await expect(page.getByTestId("test-grid")).toBeHidden();
  }
});

test("a brief written by code says so at the top, and the line leads to the reason, clear of the bar", async ({ page }) => {
  await page.goto("/days/2024-12-03");
  const line = page.getByTestId("brief-status");
  await expect(line).toHaveText("Brief written by code, without the model");
  await expect(line).toBeInViewport({ ratio: 1 });
  await line.getByRole("link").click();
  await expect(page).toHaveURL(/\/days\/2024-12-03#brief$/);
  // Where the reason stands against the bar that stays at the top: below it, and on the screen.
  const place = () => page.evaluate(() => {
    const at = document.querySelector("[data-testid=written-by-code]")!.getBoundingClientRect();
    return at.top >= document.querySelector(".section-nav")!.getBoundingClientRect().bottom - 1 && at.bottom <= window.innerHeight
      && window.scrollY > 0;
  });
  // The jump, then a place that holds: a poll alone is content with the first good moment of a scroll.
  await expect.poll(place).toBe(true);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await place()).toBe(true);
  await expectNoA11yViolations(page);
});

test("the section nav links only sections the day has, stays in reach, and opens reference sections", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const nav = page.getByRole("navigation", { name: "Sections of this day" });
  const pack = packOf("2023-12-19");
  const hasEvents = (pack.events_today ?? []).length + (pack.reactions ?? []).length > 0;
  const expected = ["Story", "Flags", "Market", ...((pack.sector_table ?? []).length ? ["Sectors"] : []), ...(hasEvents ? ["Events and reactions"] : [])];
  await expect(nav.getByRole("link")).toHaveText(expected);

  await nav.getByRole("link", { name: "Flags" }).click();
  await expect(nav).toBeInViewport();
  const [navBottom, targetTop] = await page.evaluate(() => [
    document.querySelector(".section-nav")!.getBoundingClientRect().bottom,
    document.querySelector("#cards-title")!.getBoundingClientRect().top,
  ]);
  expect(targetTop).toBeGreaterThanOrEqual(navBottom - 1);

  await nav.getByRole("link", { name: "Market" }).click();
  await expect(page.getByRole("dialog", { name: "The day at a glance" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("same-day candidates sit under their fixed label, and fund cards carry the peer note", async ({ page }) => {
  const cards = packs.briefs.flatMap((b) => b.data_pack.cards.map((c) => ({ date: b.date, c: c as { id: string; cause_candidates?: { items: unknown[]; peer_note?: string } } })));
  const withItems = cards.find((x) => (x.c.cause_candidates?.items.length ?? 0) > 0)!;
  await page.goto(`/days/${withItems.date}?card=${withItems.c.id}`);
  const box = page.getByTestId("detail-panel").getByTestId("cause-candidates");
  await expect(box.locator("li")).toHaveCount(withItems.c.cause_candidates!.items.length);
  for (const li of await box.locator("li").all()) await expect(li).toContainText("Same-day candidate, not confirmed:");
  await expect(box).not.toContainText(/because|caused|driven by/i);

  const fund = cards.find((x) => x.c.cause_candidates?.peer_note)!;
  await page.goto(`/days/${fund.date}?card=${fund.c.id}`);
  await expect(page.getByTestId("detail-panel").getByTestId("peer-note")).toHaveText(
    /^Also looked at the \d+ largest S&P 500 members in .+, for events of their own or a move among the day’s rarest\. They stand in for the fund’s own holdings, which aren’t stored\.$/);
});

test("a gap between SPY and its index today is a compact notice above the cards", async ({ page }) => {
  await page.goto("/days/2024-10-11");
  const before = await page.evaluate(() => {
    const n = document.querySelector('[data-testid="benchmark-gap"]')!;
    return n.compareDocumentPosition(document.querySelector('[data-testid="cards"]')!) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  expect(before).toBeTruthy();
});

// Safari's engine once drew nothing of a day page at 48rem and wider until all of the page's code had arrived: a blank
// screen on a slow line. The cause was one declaration on the closed glossary pop-ups (globals.css, .gloss-pop). It did
// not happen every single time, so the page is opened eight times and must be drawn in each.
test("a wide day page is drawn while its code is still on the way", async ({ browser, baseURL }, info) => {
  test.setTimeout(60_000);
  const look = (width: number) => firstFrame(browser, { url: "/days/2024-05-07", width, height: 900, baseURL: baseURL!, userAgent: info.project.use.userAgent });
  // Under 48rem it was always drawn: blank here means a machine too slow to tell, not the fault.
  expect(await look(700), "at 700, where it was never blank: this machine is too slow to tell").toBe("drawn");
  const looks: string[] = [];
  for (let i = 0; i < 8; i++) looks.push(await look(1280));
  expect(looks).toEqual(Array(8).fill("drawn"));
});
