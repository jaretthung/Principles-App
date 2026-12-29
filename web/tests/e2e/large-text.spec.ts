import { expect, test, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { largeText } from "./card-bar";
import { settled } from "./settled";

test.beforeEach(({}, info) => {
  test.skip(!["desktop", "webkit"].includes(info.project.name), "sets its own width, 320");
});

/** What stands past the screen's edge, and the cards whose words run over their own edge. */
const past = (page: Page) => page.evaluate(() => {
  // A box that scrolls by itself (the section menu, a table) may hold more than the screen shows.
  const scrolls = (e: Element) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") return true; return false; };
  const names = (es: Element[]) => [...new Set(es.map((e) => `${e.tagName}.${e.getAttribute("class") ?? ""}`))];
  return {
    sideways: document.documentElement.scrollWidth - innerWidth,
    parts: names([...document.body.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > innerWidth + 0.5 && !scrolls(e))),
    cards: names([...document.querySelectorAll(".ratio, .claim, .mstory__chain")].filter((e) => e.scrollWidth > e.clientWidth)),
  };
});
const NOTHING = { sideways: 0, parts: [], cards: [] };

// A day with the longest figures on its cards, and one with a written brief above them.
for (const day of ["2024-07-16", "2024-12-03"]) {
  test(`${day} in large text on a 320px phone: nothing runs past the edge`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`/days/${day}`);
    await settled(page);
    const name = page.locator(".tile__name").first();
    const figures = page.locator(".tile .card__figures").first();
    const beside = async () => (await figures.boundingBox())!.x > (await name.boundingBox())!.x;
    expect(await beside(), "at the usual size the figures stand beside the name").toBe(true);

    for (const percent of [150, 200]) {
      await largeText(page, percent);
      expect(await past(page), `${percent}%`).toEqual(NOTHING);
      expect(await beside(), `${percent}%: the figures stand under the name`).toBe(false);
    }
  });
}

test("industries, principles and the morning page in large text on a 320px phone: nothing runs past the edge", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  for (const path of ["/industries", "/principles", "/morning"]) {
    await page.goto(path);
    await settled(page);
    for (const percent of [150, 200]) {
      await largeText(page, percent);
      expect.soft(await past(page), `${path} at ${percent}%`).toEqual(NOTHING);
    }
  }
});

// The menu at the foot of a phone. "Latest day" stands in for a longer word than the bar has today.
for (const word of ["Today", "Latest day"]) {
  test(`the bottom menu in large text, with "${word}" in it: no word over another, the last in reach`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/days");
    await settled(page);
    const links = page.getByTestId("site-nav").getByRole("link");
    await links.nth(1).evaluate((l, w) => { l.firstChild!.nodeValue = w; }, word);
    await expect(links.nth(1)).toHaveText(word);
    for (const percent of [100, 125, 150, 200]) {
      await largeText(page, percent);
      const bar = await links.evaluateAll((ls) => {
        const word = (l: Element) => { const r = document.createRange(); r.selectNodeContents(l.firstChild!); return r.getBoundingClientRect(); };
        const words = ls.map(word), list = ls[0]!.closest("ul")!;
        list.scrollLeft = list.scrollWidth;
        return {
          words: words.length,
          overlapping: ls.filter((_, i) => i > 0 && words[i]!.left < words[i - 1]!.right).map((l) => l.textContent),
          roomAtTheFoot: parseFloat(getComputedStyle(document.body).paddingBottom) - list.closest("nav")!.getBoundingClientRect().height,
          lastWhole: word(ls.at(-1)!).left >= 0 && word(ls.at(-1)!).right <= innerWidth,
          thumb: ls.every((l) => l.getBoundingClientRect().width >= 44),
        };
      });
      expect(bar, `${percent}%`).toEqual({ words: 5, overlapping: [], roomAtTheFoot: 0, lastWhole: true, thumb: true });
    }
  });
}

/** How far an open card or release holds more than it shows: it scrolls down, so the page behind never grows with it. */
const panelOver = (page: Page) => page.getByTestId("detail-panel").evaluate((d) => d.scrollWidth - d.clientWidth);

test("an open card in large text: the split's bars go under their names, and no figure runs past the edge", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0")); // practice mode keeps the split shut
  await page.goto("/days/2024-10-11?card=size-acn");
  await settled(page);
  const row = page.getByTestId("split-bar").locator(".split__row").first();
  const under = () => row.evaluate((r) => r.querySelector(".track")!.getBoundingClientRect().top >= r.querySelector(".split__value")!.getBoundingClientRect().bottom - 1);
  await expect(row).toBeVisible();
  expect(await under(), "at the usual size the bar stands between the name and the figure").toBe(false);
  for (const percent of [150, 200]) {
    await largeText(page, percent);
    expect.soft(await panelOver(page), `${percent}%`).toBe(0);
    expect.soft(await under(), `${percent}%`).toBe(true);
  }
  await page.goto("/days/2024-12-03?card=volume-xlre");
  await settled(page);
  for (const percent of [150, 200]) {
    await largeText(page, percent);
    expect.soft(await panelOver(page), `"3.2× usual volume" at ${percent}%`).toBe(0);
  }
});

// The build session's day of releases, on its own server (as in practice-answer.spec.ts). The jobs report has the longest
// words in its cells, "178.3 thousand, revised to 180.5 thousand".
const RELEASES = "http://localhost:3109/days/2023-12-19";
/** How a table of named rows stands: as columns or as blocks, how far it runs past its own box, and what names its figures. */
const rowsTable = (page: Page, table: string) => page.locator(table).evaluate((t) => {
  const box = t.parentElement!.getBoundingClientRect(), words = document.createRange();
  // The words on screen: a cell's first text, not the note for a screen reader after it.
  const right = [...t.querySelectorAll("tbody :is(th, td)")].map((c) => { words.selectNodeContents(c.firstChild!); return words.getBoundingClientRect().right; });
  const heads = [...t.querySelectorAll("thead th")].map((h) => h.textContent), row = t.querySelector("tbody tr")!, [name, first] = row.children;
  return {
    blocks: first!.getBoundingClientRect().top >= name!.getBoundingClientRect().bottom - 1,
    over: Math.max(0, Math.round(Math.max(...right) - box.right)),
    // What is printed before each figure: its column's head, word for word.
    named: [...row.querySelectorAll("td")].every((d, i) => getComputedStyle(d, "::before").content.startsWith(JSON.stringify(heads[i + 1]))),
  };
});
const COLUMNS = { blocks: false, over: 0, named: false };
const BLOCKS = { blocks: true, over: 0, named: true };

test("a release's numbers and the day's moves: columns while they fit, a block a row in large text, never past the edge", async ({ page }) => {
  const jobs = '[data-testid="event-rows"]', moves = '[data-testid="day-moves"] table';
  for (const [width, percent, as] of [[320, 100, COLUMNS], [390, 125, COLUMNS], [360, 125, BLOCKS], [320, 150, BLOCKS], [390, 200, BLOCKS], [320, 200, BLOCKS]] as const) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`${RELEASES}?event=jobs-2026-02-25`);
    await settled(page);
    await largeText(page, percent);
    expect.soft(await rowsTable(page, jobs), `the jobs report at ${width}px, ${percent}%`).toEqual(as);
    expect.soft(await panelOver(page), `its panel at ${width}px, ${percent}%`).toBe(0);
    await page.goto(RELEASES);
    await page.getByTestId("releases-summary").click();
    await page.getByTestId("day-moves").locator("summary").click();
    await largeText(page, percent);
    expect.soft(await rowsTable(page, moves), `the day's moves at ${width}px, ${percent}%`).toEqual(as);
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `the day page at ${width}px, ${percent}%`).toBeLessThanOrEqual(0);
  }
  // At 200%, still a table to a screen reader, its columns named once.
  const table = page.locator(moves);
  await expect(table.getByRole("columnheader")).toHaveText(["Instrument", "Move", "Times its usual daily swing"]);
  await expect(table.getByRole("rowheader").first()).toHaveText("S&P 500 (SPY)");
  expect((await new AxeBuilder({ page }).include(moves).withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
});

test("a past case's path in numbers: no place it can be scrolled to shows a figure's digits without its sign", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-intc");
  await settled(page);
  const path = page.getByTestId("case-detail").filter({ visible: true }).locator(".pc-numbers");
  await path.locator("summary").click();
  await expect(path.locator("tbody tr").first()).toBeVisible();
  const across = () => path.locator("tbody tr").first().evaluate((r) => new Set([...r.children].map((c) => Math.round(c.getBoundingClientRect().top))).size === 1);
  for (const [width, percent] of [[320, 100], [320, 125], [320, 200], [390, 200]] as const) {
    await page.setViewportSize({ width, height: 700 });
    await largeText(page, percent);
    const at = `${width}px at ${percent}%`;
    expect.soft(await panelOver(page), at).toBe(0);
    expect.soft(await across(), `${at}: columns side by side`).toBe(percent === 100);
    // Its head is out of sight in a block, and "\u22125" alone says nothing.
    const lead = await path.locator("tbody th").first().evaluate((h) => getComputedStyle(h, "::before").content);
    expect.soft(lead.startsWith('"Session'), `${at}: ${lead}`).toBe(percent > 100);
    const seen = await path.evaluate((p) => {
      const panel = p.closest("dialog")!;
      const left = (n: Node, from: number, to: number) => { const r = document.createRange(); r.setStart(n, from); r.setEnd(n, to); return r.getBoundingClientRect(); };
      const figures = [...p.querySelectorAll("tbody td")].map((c) => c.firstChild!).filter((n) => /^[+\u2212]/.test(n.textContent!));
      // Everything that can move the figures sideways, the panel among them.
      const boxes = [panel, ...p.querySelectorAll<HTMLElement>("*")].filter((e) => getComputedStyle(e).overflowX !== "visible" && e.scrollWidth > e.clientWidth && e.clientWidth > 1);
      let cut = 0, places = 0;
      const look = () => {
        places++;
        for (const n of figures) {
          // What stands left of this has gone out of view: the panel's edge, a box's, or a column pinned over it.
          const row = n.parentElement!.parentElement!, first = row.firstElementChild!;
          const pinned = getComputedStyle(first).position === "sticky" ? first.getBoundingClientRect().right : 0;
          const edge = Math.max(pinned, ...[panel, ...boxes].map((b) => b.getBoundingClientRect().left));
          const sign = left(n, 0, 1), digits = left(n, 1, n.textContent!.length);
          if (digits.right > edge + 1 && sign.left < edge - 1) cut++;
        }
      };
      look();
      for (const b of boxes) { for (let x = 0; x <= b.scrollWidth - b.clientWidth; x += 2) { b.scrollLeft = x; look(); } b.scrollLeft = 0; }
      return { signed: figures.length > 10, cut, places };
    });
    expect.soft(seen, at).toEqual({ signed: true, cut: 0, places: 1 });
  }
  expect((await new AxeBuilder({ page }).include(".pc-numbers[open]").withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
});

// @cdp: the browser's own text size setting, through Chromium's DevTools protocol (Page.setFontSizes, an experimental call).
// It moves the widths in our @media rules with the text, so a wide window draws a narrow one's layout, which largeText never does.
test("with the browser's own text size at 200%, no page or open panel scrolls sideways on a wider window", { tag: "@cdp" }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0")); // practice mode keeps parts of a card shut
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
  for (const [path, opens] of [["/days/2024-10-11", false], ["/industries", false], ["/days/2024-10-11?card=size-acn", true], [`${RELEASES}?event=jobs-2026-02-25`, true]] as const) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(path);
    await settled(page);
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
    for (const width of [1280, 768, 600]) {
      await page.setViewportSize({ width, height: 900 });
      // First that the setting holds, for the text and for the rules: were the call to go, the rest would pass for nothing.
      expect(await page.evaluate(() => [getComputedStyle(document.documentElement).fontSize, matchMedia(`(width: ${innerWidth / 32}rem)`).matches]), `${path} at ${width}px: the setting`).toEqual(["32px", true]);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} at ${width}px`).toBeLessThanOrEqual(0);
      if (opens) expect.soft(await panelOver(page), `the panel of ${path} at ${width}px`).toBe(0);
    }
  }
});

// 250% and 300% of the usual 16px, where the link's words wrap on a phone.
for (const size of [40, 48]) {
  test(`with the browser's own text size at ${size}px, "Skip to content" is out of view until the keyboard reaches it, then whole`, { tag: "@cdp" }, async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: size, fixed: size } });
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/days");
    await settled(page);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "the setting").toBe(`${size}px`);
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).not.toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport({ ratio: 1 });
  });
}

// The panels under "More about the day" and the count by check, on the one served day that has price reactions (3122).
const PANEL_TABLES = [
  ["glance", "The day at a glance"], ["sectors", "Sectors"], ["drivers", "What moved the S&P 500"], ["movers", "Rarest moves in the S&P 500"],
  ["events", /^Prices after /], ["analogs", "This day’s conditions"],
] as const;
/** How a table stands in its box, and its figures that no place it can be scrolled to shows whole, or that some place cuts at an edge. */
const standing = (box: Locator) => box.evaluate((b) => {
  const cells = [...b.querySelectorAll("tbody td")].filter((c) => c.checkVisibility()), words = document.createRange();
  const cut = new Set<string>(), first = b.querySelector("tbody tr")!, most = b.scrollWidth - b.clientWidth;
  for (let x = 0; x <= Math.max(0, most) + 1; x += 2) {
    b.scrollLeft = x;
    const edge = b.getBoundingClientRect();
    for (const c of cells) {
      words.selectNodeContents(c);
      const w = words.getBoundingClientRect();
      if ((w.left < edge.left - 1 && w.right > edge.left + 1) || (w.right > edge.right + 1 && w.left < edge.right - 1)) cut.add(c.textContent!);
    }
  }
  b.scrollLeft = 0;
  return {
    blocks: getComputedStyle(first).display === "block", scrolls: most > 1, figures: cells.length > 3, cut: [...cut],
    // The head is out of sight in a block: nothing in it may still take the focus.
    hidden: getComputedStyle(first).display === "block" ? [...b.querySelectorAll("thead :is(a, button)")].filter((e) => e.checkVisibility()).map((e) => e.textContent) : [],
  };
});
for (const own of [true, false]) {
  test(`no panel's table can cut a figure at ${own ? "the browser's own text size of 32px" : "200%"}, and at the usual size each keeps its columns`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    const cdp = own ? await page.context().newCDPSession(page) : null;
    const size = (px: number) => cdp ? cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } }) : px === 32 ? largeText(page) : null;
    for (const [ref, name] of PANEL_TABLES) {
      await size(16);
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto(`http://localhost:3122/days/2026-11-24?ref=${ref}`);
      await settled(page);
      const panel = page.getByTestId("detail-panel");
      if (ref === "analogs") await panel.locator("details.more summary").click();
      const boxes = panel.getByRole("region", { name });
      await expect(boxes).toHaveCount(ref === "events" ? 2 : 1);
      for (const box of await boxes.all()) expect.soft(await standing(box), `${ref} at the usual size, 320px`).toEqual({ blocks: false, scrolls: false, figures: true, cut: [], hidden: [] });
      await size(32);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 700 });
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "the text size").toBe("32px");
        for (const box of await boxes.all()) expect.soft(await standing(box), `${ref} at ${width}px`).toEqual({ blocks: true, scrolls: false, figures: true, cut: [], hidden: [] });
        expect.soft(await panelOver(page), `the panel of ${ref} at ${width}px`).toBe(0);
      }
      if (ref === "glance") {
        // What was explained from the head opens from the note under the table, by keyboard too.
        const term = panel.getByRole("button", { name: "Days as extreme" });
        await term.focus();
        await page.keyboard.press("Enter");
        await expect(panel.getByTestId("gloss-days-as-extreme")).toBeVisible();
        await page.keyboard.press("Escape");
        expect((await new AxeBuilder({ page }).include("dialog .rows").withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
      }
    }
    await size(16);
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("http://localhost:3122/days/2026-11-24");
    await settled(page);
    await page.getByTestId("chance-detail").locator("summary").click();
    const count = page.getByRole("region", { name: "Tests and flags by check" });
    expect.soft(await standing(count), "the count by check at the usual size, 320px").toEqual({ blocks: false, scrolls: false, figures: true, cut: [], hidden: [] });
    await size(32);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      expect.soft(await standing(count), `the count by check at ${width}px`).toEqual({ blocks: true, scrolls: false, figures: true, cut: [], hidden: [] });
    }
  });
}

// A table can also be cut between its two forms: a little too narrow for its columns, not yet narrow enough for rows.
for (const own of [true, false]) {
  test(`no panel's table can cut a figure between its two forms, ${own ? "the browser's own text size at 24px" : "at 150%"}`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    if (own) await (await page.context().newCDPSession(page)).send("Page.setFontSizes", { fontSizes: { standard: 24, fixed: 24 } });
    const whole = { scrolls: false, cut: [] };
    for (const [ref, name] of PANEL_TABLES) {
      await page.setViewportSize({ width: 412, height: 700 });
      await page.goto(`http://localhost:3122/days/2026-11-24?ref=${ref}`);
      if (!own) await page.addStyleTag({ content: "html { font-size: 150%; }" });
      await settled(page);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "the text size").toBe("24px");
      const panel = page.getByTestId("detail-panel");
      if (ref === "analogs") await panel.locator("details.more summary").click();
      const boxes = panel.getByRole("region", { name });
      for (const box of await boxes.all()) expect.soft(await standing(box), `${ref} at 412px`).toMatchObject(whole);
      if (ref !== "events") continue;
      // Every column with a signed figure, as a day after the release has them: this day's rows leave some without one.
      const filled = await boxes.evaluateAll((all) => all.flatMap((b) => [...b.querySelectorAll("tbody td")]).filter((c) => c.textContent === "n/a").map((c) => { c.textContent = "−0.80%"; }).length);
      expect(filled, "cells without a figure").toBeGreaterThan(0);
      for (let width = 390; width <= 480; width += 5) {
        await page.setViewportSize({ width, height: 700 });
        for (const [i, box] of (await boxes.all()).entries()) expect.soft(await standing(box), `reactions ${i + 1}, every figure in, at ${width}px`).toMatchObject(whole);
      }
    }
  });
}

/** The industries page at 200% from its first drawing on, as a reader's own setting is. */
async function openIndustriesAt200(page: Page) {
  await page.route("**/industries", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace("</head>", "<style>html { font-size: 200%; }</style></head>") });
  });
  await page.goto("/industries");
  await settled(page);
}

test("in large text the bottom menu starts at the page on screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openIndustriesAt200(page);
  const here = page.getByTestId("site-nav").locator('[aria-current="page"]');
  await expect(here).toHaveText("Industries");
  await expect(here).toBeInViewport({ ratio: 0.99 });
});

for (const percent of [150, 200]) {
  test(`at ${percent}% the bottom menu keeps the page's word in view through a tap and Back, and the keyboard's word whole`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/morning");
    await settled(page);
    await largeText(page, percent);
    const nav = page.getByTestId("site-nav"), links = nav.getByRole("link"), here = nav.locator('[aria-current="page"]');
    const row = () => links.evaluateAll((ls) => {
      const at = (l: Element) => { const r = l.getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5; };
      return { here: ls.filter((l) => l.ariaCurrent === "page" && at(l)).map((l) => l.textContent), focus: ls.filter((l) => l === document.activeElement && at(l)).map((l) => l.textContent), whole: ls.filter(at).map((l) => l.textContent), down: scrollY };
    });
    // A tap on the last word where 60px of it show, 40px in: nearer the edge a mouse takes hold of the page's own
    // scrollbar in WebKit on Linux, which a finger on a phone does not.
    await page.evaluate(() => { const ul = document.querySelector(".site-nav__list")!; ul.scrollLeft = 0; const l = [...ul.querySelectorAll("a")].find((a) => a.textContent === "Industries")!; ul.scrollLeft = l.getBoundingClientRect().left - innerWidth + 60; });
    expect((await row()).whole, "the last word is cut before the tap").not.toContain("Industries");
    await page.mouse.click(280, 540);
    await expect(here).toHaveText("Industries");
    await expect.poll(async () => (await row()).here).toEqual(["Industries"]);
    await page.goBack();
    await expect(here).toHaveText("Morning");
    await expect.poll(async () => (await row()).here).toEqual(["Morning"]);
    // The keyboard, there and back; the page itself stays where it is.
    const down = (await row()).down;
    await links.first().focus();
    for (const key of ["Tab", "Shift+Tab"]) {
      for (const word of key === "Tab" ? ["Today", "Days", "Principles", "Industries"] : ["Principles", "Days", "Today", "Morning"]) {
        await page.keyboard.press(key);
        expect(await row(), `${key} to ${word}`).toMatchObject({ focus: [word], down });
      }
    }
  });
}

test("the bottom menu shows the page's word once a card opened from another page is closed", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openIndustriesAt200(page);
  await page.getByTestId("fund-card").first().click();
  const here = page.getByTestId("site-nav").locator('[aria-current="page"]');
  await expect(here).toHaveText("Days");
  await expect(here, "the bar steps aside for an open card").toBeHidden();
  await page.keyboard.press("Escape");
  await expect(here).toBeInViewport({ ratio: 0.99 });
});

test("a bottom menu the reader has moved before the page's code arrives stays where they put it", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await page.route("**/_next/static/**/*.js", async (route) => { await held; await route.continue(); });
  await page.route("**/morning", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace("</head>", "<style>html { font-size: 200%; }</style></head>") });
  });
  await page.goto("/morning", { waitUntil: "commit" });
  const list = page.locator(".site-nav__list");
  await expect(list.getByRole("link", { name: "Industries" })).toBeAttached();
  await list.evaluate((ul) => { ul.scrollLeft = 200; });
  expect(await list.evaluate((ul) => ul.scrollLeft)).toBe(200);
  release();
  // The code has arrived once React holds the row.
  await expect.poll(() => list.evaluate((ul) => Object.keys(ul).some((k) => k.startsWith("__reactFiber")))).toBe(true);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await list.evaluate((ul) => ul.scrollLeft)).toBe(200);
});
