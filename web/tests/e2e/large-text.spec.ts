import { expect, test, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { largeText } from "./card-bar";
import { codeHolds, settled, wordsHold } from "./settled";
import { openCases } from "./folds";
import { glossaryEntries } from "@/lib/glossary";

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

// The menu at the foot of a phone. Its longest word, and "Today" in its place, as a shorter one.
for (const word of ["Today", "Latest day"]) {
  test(`the bottom menu in large text, with "${word}" in it: no word over another, the last in reach`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/days");
    await settled(page);
    const links = page.getByTestId("site-nav").getByRole("link");
    await codeHolds(links.nth(1));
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
          onOneLine: ls.every((l) => { const r = document.createRange(); r.selectNodeContents(l.firstChild!); return r.getClientRects().length === 1; }),
          overlapping: ls.filter((_, i) => i > 0 && words[i]!.left < words[i - 1]!.right).map((l) => l.textContent),
          roomAtTheFoot: parseFloat(getComputedStyle(document.body).paddingBottom) - list.closest("nav")!.getBoundingClientRect().height,
          lastWhole: word(ls.at(-1)!).left >= 0 && word(ls.at(-1)!).right <= innerWidth,
          thumb: ls.every((l) => l.getBoundingClientRect().width >= 44),
        };
      });
      expect(bar, `${percent}%`).toEqual({ words: 5, onOneLine: true, overlapping: [], roomAtTheFoot: 0, lastWhole: true, thumb: true });
      await wordsHold(links.nth(1), word);
    }
  });
}

/** How far an open card or release holds more than it shows: it scrolls down, so the page behind never grows with it. */
const panelOver = (page: Page) => page.getByTestId("detail-panel").evaluate((d) => d.scrollWidth - d.clientWidth);

test("an open card in large text: the split's bars go under their names, and no figure runs past the edge", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0")); // every part of the card open, the ones practice mode holds back too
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

// "The move" with the widest it can hold: a sector fund's longest name, two digits before the point, the longest size.
for (const own of [true, false]) {
  test(`a card's moves stand whole and on one line at any width, ${own ? "by the browser's own text size" : "with the page's text enlarged"}`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    const cdp = own ? await page.context().newCDPSession(page) : null;
    await page.goto("/days/2024-10-11?card=size-acn");
    await settled(page);
    const row = page.getByTestId("facts-beside");
    await codeHolds(row);
    const said = await row.evaluate((dl) => {
      for (const [i, name] of ["GOOGL", "S&P 500", "Communication Services"].entries()) {
        const [dt, dd] = [...dl.children[i]!.children];
        dt!.firstChild!.textContent = name;
        dd!.innerHTML = '\u221212.34%<span class="facts__usual">under 0.1 times its usual daily swing</span>';
      }
      return dl.textContent;
    });
    for (const px of [16, 18, 20, 24, 32]) {
      if (cdp) await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } });
      else await largeText(page, (px / 16) * 100);
      for (let width = 320; width <= 640; width += 16) {
        await page.setViewportSize({ width, height: 700 });
        // The new width has reached the page before it is read: the browser takes it a moment later.
        await page.waitForFunction((w) => innerWidth === w, width);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "the text size").toBe(`${px}px`);
        // At the usual size the three stand side by side on any phone: a second row would push the cause below it down.
        await expect.soft.poll(() => row.evaluate((dl, px) => {
          const words = document.createRange(), cells = [...dl.children], over: string[] = [];
          const inRow = new Map<number, Set<number>>();
          for (const c of cells) {
            const box = c.getBoundingClientRect(), top = Math.round(box.top), figure = c.querySelector("dd")!;
            inRow.set(top, (inRow.get(top) ?? new Set()).add(Math.round(figure.getBoundingClientRect().top)));
            // A word may lean into the space beside it, never as far as half of it.
            const gap = parseFloat(getComputedStyle(dl).columnGap) / 2;
            for (const n of [c.querySelector("dt")!.firstChild!, figure.firstChild!, figure.querySelector(".facts__usual")!.firstChild!]) {
              words.selectNodeContents(n);
              if ([...words.getClientRects()].some((r) => r.right > box.right + gap)) over.push(n.textContent!);
            }
          }
          return { over, uneven: [...inRow.values()].some((tops) => tops.size > 1), rows: px > 16 ? null : inRow.size };
        }, px), { message: `${px}px text, ${width}px wide` }).toEqual({ over: [], uneven: false, rows: px > 16 ? null : 1 });
      }
      expect.soft(await panelOver(page), `the panel at ${px}px text`).toBe(0);
      await wordsHold(row, said);
    }
  });
}

// "When in the day": the five points of a size card and the four of an own-way one, each with the widest figure it can hold.
for (const own of [true, false]) for (const [card, figure] of [["2024-10-11?card=size-acn", "\u221212.34%"], ["2023-12-19?card=own-way-smh", "about \u221212.3%"]] as const) {
  test(`a card's points in the day stand whole at any width, ${card}, ${own ? "by the browser's own text size" : "with the page's text enlarged"}`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    const cdp = own ? await page.context().newCDPSession(page) : null;
    await page.goto(`/days/${card}`);
    await settled(page);
    const points = page.getByTestId("timing-so-far");
    await expect(points.getByRole("definition")).toHaveCount(card.includes("own-way") ? 4 : 5);
    await codeHolds(points);
    const said = await points.evaluate((e, f) => { e.querySelectorAll("dd").forEach((d) => { d.textContent = f; }); return e.textContent; }, figure);
    for (const px of [16, 18, 20, 24, 32]) {
      if (cdp) await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } });
      else await largeText(page, (px / 16) * 100);
      for (let width = 320; width <= 640; width += 16) {
        await page.setViewportSize({ width, height: 700 });
        await page.waitForFunction((w) => innerWidth === w, width);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "the text size").toBe(`${px}px`);
        await expect.soft.poll(() => points.evaluate((e) => {
          const words = document.createRange();
          return [...e.querySelectorAll("dt, dd")].filter((c) => {
            words.selectNodeContents(c);
            return words.getBoundingClientRect().right > c.getBoundingClientRect().right + 0.5;
          }).map((c) => c.textContent);
        }), { message: `${card}, ${px}px text, ${width}px wide` }).toEqual([]);
      }
      expect.soft(await panelOver(page), `the panel of ${card} at ${px}px text`).toBe(0);
      await wordsHold(points, said);
    }
  });
}

// A tile's figure on a phone, at the widths just above those where it goes under the name: there the longest ran past the
// tile. The words are the page's own, in its own letters. Another engine's look: by hand, before a rule here changes.
test("a tile's figure stands inside its tile on a phone in larger text, and a pair's names keep their figures", { tag: "@cdp" }, async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "sets its own widths");
  const cdp = await page.context().newCDPSession(page);
  for (const [day, card] of [["2024-07-16", "broken-pair-spy-tlt"], ["2024-10-11", "own-way-avgo"]] as const) {
    await page.goto(`/days/${day}`);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator(`#card-${card}`).getByTestId("card-move")).toBeVisible();
    for (const [px, widths] of [[18, [325, 335, 345]], [20, [360, 370, 380]], [24, [430, 440, 455]], [32, [570, 590, 605]]] as const) {
      await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } });
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForFunction((w) => innerWidth === w, width);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "the text size").toBe(`${px}px`);
        await expect.soft.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("article.tile")].flatMap((tile) => {
          const css = getComputedStyle(tile), words = document.createRange(), wrong: string[] = [];
          const edge = tile.getBoundingClientRect().right - parseFloat(css.paddingRight) - parseFloat(css.borderRightWidth);
          words.selectNodeContents(tile.querySelector(".tile__link")!);
          const name = words.getBoundingClientRect();
          for (const part of tile.querySelectorAll('[data-testid="card-move"], [data-testid="rarity-badge"]')) {
            const box = part.getBoundingClientRect();
            if (box.right > edge + 0.5) wrong.push(`${tile.dataset.cardId}: "${part.textContent}" ends ${Math.round(box.right - edge)}px past the tile`);
            if (box.top < name.bottom && box.bottom > name.top && box.left < name.right) wrong.push(`${tile.dataset.cardId}: "${part.textContent}" on the name`);
          }
          // "TLT −2.30%": the name and its figure, and the sign and its digits, are on one line.
          const move = tile.querySelector('[data-testid="card-move"]')?.firstChild;
          for (const m of move?.textContent!.matchAll(/[A-Z]+\s[+\u2212][\d.]+%|[+\u2212][\d.]+%/g) ?? []) {
            words.setStart(move!, m.index);
            words.setEnd(move!, m.index + m[0].length);
            if (new Set([...words.getClientRects()].map((r) => Math.round(r.top))).size > 1) wrong.push(`${tile.dataset.cardId}: "${m[0]}" is parted`);
          }
          return wrong;
        })), { message: `${day}, ${px}px text, ${width}px wide`, timeout: 2_000 }).toEqual([]);
      }
    }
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
  await openCases(page);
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

/** The choices of a set that don't stand whole inside it, or whose words don't inside the choice. */
const outside = (sets: Locator) => sets.evaluateAll((all) => all.filter((s) => s.checkVisibility()).flatMap((s) => {
  const box = s.getBoundingClientRect();
  return [...s.querySelectorAll("a")].filter((a) => {
    const c = a.getBoundingClientRect(), words = document.createRange();
    words.selectNodeContents(a);
    const w = words.getBoundingClientRect();
    return c.left < box.left - 1 || c.right > box.right + 1 || c.bottom > box.bottom + 1 || w.left < c.left - 1 || w.right > c.right + 1 || box.right > innerWidth;
  }).map((a) => a.textContent!.trim());
}));
for (const own of [true, false]) {
  const letters = own ? "the site's own letters" : "the stand-in letters";
  test(`on a phone in large text every choice above the list of days stands whole, ${letters}`, async ({ page }) => {
    if (!own) await page.route(/\.woff2/, (route) => route.abort());
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/days");
    await settled(page);
    const filters = page.locator(".filters"), links = filters.getByRole("link");
    await expect(links).toHaveCount(4);
    const rows = () => links.evaluateAll((all) => new Set(all.map((a) => Math.round(a.getBoundingClientRect().top))).size);
    expect(await rows(), "at the usual size, one row").toBe(1);
    for (const px of [16, 20, 24, 28, 32]) {
      await largeText(page, (px / 16) * 100);
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 700 });
        await page.waitForFunction((w) => innerWidth === w, width);
        expect.soft(await outside(filters), `cut or outside at ${width}px, text ${px}px`).toEqual([]);
      }
    }
    await page.setViewportSize({ width: 320, height: 700 });
    await page.waitForFunction(() => innerWidth === 320); // at the width before it they are two rows as well
    expect(await rows(), "at twice the size, two rows of two").toBe(2);
    await links.last().click();
    await expect(page).toHaveURL(/verdict=quiet/);
  });

  // By the browser's own text size: these go by the window, whose rem it is.
  test(`on a phone in large text every choice above an industries table stands whole, ${letters}`, { tag: "@cdp" }, async ({ page }) => {
    if (!own) await page.route(/\.woff2/, (route) => route.abort());
    const cdp = await page.context().newCDPSession(page);
    for (const px of [16, 20, 24, 28, 32]) {
      await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } });
      await page.goto("http://localhost:3115/industries");
      await settled(page);
      expect(await page.locator(".toggle").count()).toBeGreaterThan(1);
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 700 });
        await page.waitForFunction((w) => innerWidth === w, width);
        expect.soft(await outside(page.locator(".toggle")), `cut or outside at ${width}px, text ${px}px`).toEqual([]);
      }
    }
  });

  test(`the tables with the least room to spare have some, ${letters}`, async ({ page }) => {
    if (!own) await page.route(/\.woff2/, (route) => route.abort());
    // The widest each column's figures can be; of the prices after a release, a two-digit move in one column of the three.
    for (const [path, name, widest] of [
      ["?ref=sectors", "Sectors", ["−12.34%", "1,449 of 2,519"]],
      ["?ref=events", /^Prices after /, ["−0.80%", "−12.34%", "−0.80%"]],
      ["", "Tests and flags by check", ["1,234", "123", "123.4"]],
    ] as const) for (const px of [16, 18, 20, 24]) {
      // Text the page enlarges leaves the window's own rem alone: past 480px the sectors have their two wide columns again.
      if (name === "Sectors" && px === 24) continue;
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto(`http://localhost:3122/days/2026-11-24${path}`);
      await settled(page);
      await largeText(page, (px / 16) * 100);
      await page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
      const box = page.getByRole("region", { name }).and(page.locator(".rows")).first();
      const room = (await box.evaluate((b) => parseFloat(getComputedStyle(b).fontSize))) * 10 / px; // a box's own em is a tenth of it
      // The narrowest window that keeps its columns, and what they need there with the gaps as they are.
      let from = 320;
      for (let i = 0; i < 4; i++) {
        await page.setViewportSize({ width: from, height: 700 });
        await page.waitForFunction((w) => innerWidth === w, from);
        from = Math.max(320, from + Math.ceil(room * px + 1 - (await box.evaluate((b) => b.clientWidth))));
      }
      const now = await standing(box);
      expect(now.blocks, `${name} at ${px}px: its columns are looked at`).toBe(false);
      expect.soft(now, `${name} at ${px}px`).toMatchObject({ scrolls: false, cut: [] });
      await codeHolds(box);
      const need = await box.evaluate((b, px) => {
        for (const c of b.querySelectorAll("tbody td")) if (c.textContent === "n/a") c.textContent = "−0.80%";
        const table = b.querySelector("table")!;
        table.style.width = "1px";
        const need = table.getBoundingClientRect().width / px;
        table.style.width = "";
        return need;
      }, px);
      expect.soft(room - need, `${name} at ${px}px: needs ${need.toFixed(2)}rem of ${room.toFixed(2)}rem`).toBeGreaterThanOrEqual(own ? 0.2 : 0);
      const { wide, said } = await box.evaluate((b, widest) => {
        for (const tr of b.querySelectorAll("tbody tr")) {
          const cells = [...tr.querySelectorAll("td")].filter((c) => c.checkVisibility());
          if (cells.length === widest.length) cells.forEach((c, i) => { c.textContent = widest[i]!; });
        }
        return { wide: `${b.scrollWidth}px of ${b.clientWidth}`, said: b.textContent };
      }, widest);
      expect.soft(await standing(box), `${name} at ${px}px with the widest figures: ${wide}`).toMatchObject({ blocks: false, scrolls: false, cut: [] });
      await wordsHold(box, said);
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
      for (const box of await boxes.all()) await codeHolds(box);
      // Every column with a signed figure, as a day after the release has them: this day's rows leave some without one.
      const { filled, said } = await boxes.evaluateAll((all) => ({
        filled: all.flatMap((b) => [...b.querySelectorAll("tbody td")]).filter((c) => c.textContent === "n/a").map((c) => { c.textContent = "−0.80%"; }).length,
        said: all.map((b) => b.textContent),
      }));
      expect(filled, "cells without a figure").toBeGreaterThan(0);
      for (let width = 390; width <= 480; width += 5) {
        await page.setViewportSize({ width, height: 700 });
        for (const [i, box] of (await boxes.all()).entries()) expect.soft(await standing(box), `reactions ${i + 1}, every figure in, at ${width}px`).toMatchObject(whole);
      }
      for (const [i, box] of (await boxes.all()).entries()) await wordsHold(box, said[i]!);
    }
  });
}

// The list of days and the industries page's By driver table (3115: the build session's board with that view), and the
// room each needs for its columns, in rem: a phone of 320px gives them 288px.
const LISTS = [
  { path: "/days", box: "Trading days", room: 17.9, wide: { ".spy__value": "−12.34%", ".spy__count": "1 in 4,200", ".days__chance": "12 by chance", ".day-link": "Wed, May 15" } },
  { path: "http://localhost:3115/industries?driver=oil", box: "By driver", room: 17.9, wide: { ".fund__label": "Semiconductors", ".fund__ticker": "SOXX", ".sens__fig": "−12.345%", ".sens__r2": "−12.34, r² 0.99, n = 120", ".driver__day": "−12.34%" } },
] as const;
// A test for each text size: together they took over a third of a test's time in Safari's engine.
for (const own of [true, false]) for (const { path, box: name, room, wide } of LISTS) for (const px of [16, 18, 20, 24, 32]) {
  test(`no day's and no fund's figure is cut at any width, ${name}, ${own ? "by the browser's own text size" : "with the page's text enlarged"}, ${px}px`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    const cdp = own ? await page.context().newCDPSession(page) : null;
    if (cdp) await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(path);
    await settled(page);
    if (!cdp) await largeText(page, (px / 16) * 100);
    const box = page.getByRole("region", { name, exact: true }).and(page.locator(".rows")); // not the section of that name
    await codeHolds(box);
    // The widest figures the data can hold: signed, two digits before the point.
    const said = await box.evaluate((b, wide) => {
      for (const [at, words] of Object.entries(wide)) for (const e of b.querySelectorAll(at)) e.textContent = words;
      for (const e of b.querySelectorAll("tbody .visually-hidden")) e.remove(); // words no eye sees can't be cut
      for (const e of b.querySelectorAll(".days__flags")) e.firstChild!.textContent = "128";
      return b.textContent;
    }, wide);
    const seen = new Set<boolean>(), wrong: unknown[] = [];
    for (let width = 320; width <= 640; width += 10) {
      await page.setViewportSize({ width, height: 700 });
      const now = await standing(box);
      seen.add(now.blocks);
      if (now.scrolls || now.cut.length || now.hidden.length) {
        // Said in the red line: how much room this browser's letters ask for, against what the list is given.
        wrong.push({ width, needs: `${(await box.evaluate((b) => b.scrollWidth) / px).toFixed(2)}rem, room ${room}rem`, ...now });
      }
      if (width === 320) expect.soft(now.blocks, `${name} on a 320px phone at ${px}px`).toBe(288 / px < room);
    }
    expect.soft(wrong, `${name} at ${px}px`).toEqual([]);
    await wordsHold(box, said);
    if (px === 24) expect.soft([...seen].sort(), "both forms are looked at").toEqual([false, true]);
  });
}

/** The list's own badges: on how many lines they stand, and what the widest wants on one line and has. */
const ownBadges = (box: Locator, sign = "") => box.locator(".spy__badge").evaluateAll((all, sign) => {
  const read = all.map((b) => {
    const mark = b.querySelector<HTMLElement>(".spy__approx"), css = getComputedStyle(b);
    if (sign && mark) { mark.style.display = "inline-block"; mark.style.width = sign; }
    const lines = Math.round((b.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight));
    b.style.whiteSpace = "nowrap";
    const wants = b.getBoundingClientRect().width;
    b.style.whiteSpace = "";
    mark?.removeAttribute("style");
    return { lines, wants, has: b.closest(".spy")!.getBoundingClientRect().width };
  });
  const widest = read.reduce((a, b) => (b.wants > a.wants ? b : a));
  return { count: read.length, lines: [...new Set(read.map((b) => b.lines))].sort(), widest: `the widest wants ${widest.wants.toFixed(1)}px and has ${widest.has.toFixed(1)}px` };
}, sign);
/** The stand-in's bold face (app/globals.css). Not found, bold words are in any font the machine lends, of any width. */
const boldFace = (page: Page) => page.evaluate(() => [...document.fonts].find((f) => f.family.includes("Source Sans Fallback") && f.weight.startsWith("550"))?.status);
// The site's own letters may come too late for a first visit, which is then drawn in the stand-in ones (app/fonts.ts).
// They are a little wider: the narrowest windows that keep the columns are looked at in them too.
test("a first visit drawn in the stand-in letters: no list's columns run out of their box, and a badge keeps its line", async ({ page }) => {
  await page.route(/\.woff2/, (route) => route.abort());
  // The list's own badges on a small phone, a line each.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/days");
  await settled(page);
  const own = await ownBadges(page.getByRole("region", { name: "Trading days", exact: true }));
  const bold = await boldFace(page);
  console.log(`the stand-in's bold face, ${test.info().project.name}: ${bold}; at 320px ${own.widest}, lines ${own.lines.join(" and ")}`);
  expect(own.count).toBeGreaterThan(1);
  expect.soft(bold, "the stand-in's bold face").toBe("loaded");
  expect.soft(own.lines, `the page's own badges in the stand-in letters, a line each, at 320px: ${own.widest}`).toEqual([1]);
  for (const { path, box: name, room, wide } of LISTS) for (const px of [18, 20, 24]) {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(path);
    await settled(page);
    await largeText(page, (px / 16) * 100);
    const box = page.getByRole("region", { name, exact: true }).and(page.locator(".rows"));
    await codeHolds(box);
    const said = await box.evaluate((b, wide) => {
      for (const [at, words] of Object.entries(wide)) for (const e of b.querySelectorAll(at)) e.textContent = words;
      for (const e of b.querySelectorAll("tbody .visually-hidden")) e.remove();
      for (const e of b.querySelectorAll(".days__flags")) e.firstChild!.textContent = "128";
      return b.textContent;
    }, wide);
    expect(await page.evaluate(() => document.fonts.check("16px sourceSans3")), "the site's own letters").toBe(false);
    const beside = 320 - (await box.evaluate((b) => b.clientWidth)); // the page's own margins
    const wrong: unknown[] = [], seen = new Set<boolean>();
    for (let width = Math.ceil(room * px) + beside; width <= room * px + beside + 24; width += 4) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForFunction((w) => innerWidth === w, width);
      const now = await standing(box);
      seen.add(now.blocks);
      if (now.scrolls || now.cut.length) wrong.push({ width, needs: `${(await box.evaluate((b) => b.scrollWidth) / px).toFixed(2)}rem, room ${room}rem`, ...now });
    }
    expect.soft(wrong, `${name} at ${px}px`).toEqual([]);
    await wordsHold(box, said);
    expect.soft([...seen], `${name} at ${px}px: the columns are looked at`).toContain(false);
  }
});

// The rarity badge is the widest thing in the list. A rate is only given when two days or more were as extreme, so its N
// is at most half the days on record: four figures.
test("at the usual text size the longest badge takes a second line on a small phone, and nothing else gives way", async ({ page }) => {
  for (const width of [320, 360]) for (const [part, words] of [[".spy__badge", "Rarest on record"], [".spy__count", "1 in 4,200"]] as const) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/days");
    await settled(page);
    const box = page.getByRole("region", { name: "Trading days", exact: true });
    const at = `${words} at ${width}px`;
    // As the page is, a short one stays on its one line. So it does where "≈", which the site's font lacks, comes from a
    // font that draws it wide: DejaVu Sans, one of the widest, gives it and its space 1.19em.
    for (const sign of ["", "1.2em"]) {
      const own = await ownBadges(box, sign);
      expect(own.count).toBeGreaterThan(1);
      expect(own.lines, `the page's own badges, a line each${sign && ', the "≈" wide'}, at ${width}px: ${own.widest}`).toEqual([1]);
    }
    await codeHolds(box);
    const said = await box.evaluate((b, [part, words]) => {
      for (const e of b.querySelectorAll(part)) e.textContent = words;
      for (const e of b.querySelectorAll(".spy__value")) e.textContent = "−12.34%";
      for (const e of b.querySelectorAll(".days__chance")) e.textContent = "12 by chance";
      for (const e of b.querySelectorAll(".days__flags")) e.firstChild!.textContent = "128";
      return b.textContent;
    }, [part, words] as const);
    const now = await standing(box);
    expect.soft({ blocks: now.blocks, scrolls: now.scrolls, cut: now.cut }, at).toEqual({ blocks: false, scrolls: false, cut: [] });
    const rows = await box.evaluate((b) => {
      const rects = (e: Element) => { const w = document.createRange(); w.selectNodeContents(e); return [...w.getClientRects()]; };
      const span = (rs: DOMRect[]) => ({ left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)) });
      return [...b.querySelectorAll("tr.day")].map((r) => {
        const row = r.getBoundingClientRect(), one = (s: string) => span(rects(r.querySelector(s)!));
        const day = one(".day-link"), value = one(".spy__value"), chance = one(".days__chance"), mark = r.querySelector(".spy__badge");
        const badge = mark && mark.getBoundingClientRect(), count = r.querySelector(".spy__count");
        return {
          figure: rects(r.querySelector(".spy__value")!).length, // one line, its sign with it
          count: count ? rects(count).length : 1, // broken between words only, never inside "1 in 4,200"
          clear: day.right < value.left && value.right < chance.left
            && (!badge || (badge.left > day.right && badge.right < chance.left && badge.top >= value.bottom - 1 && badge.bottom <= row.bottom)),
        };
      });
    });
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect.soft(r, at).toEqual({ figure: 1, count: 1, clear: true });
    await wordsHold(box, said);
  }
});

// The Industries tables with a column for each figure (3115: the build session's board with every view). With no room for all
// of them a table shows one beside the names, and links above it pick which.
const FIGURE_TABLES = [
  { query: "", id: "returns-table", columns: 4 },
  { query: "?view=rel", id: "returns-table", columns: 4 },
  { query: "?view=unusual", id: "returns-table", columns: 3 },
  { query: "", id: "sens-table", columns: 4 },
] as const;
// The room all of them need, in px, as .onecol in globals.css has it and says why.
const columnsRoom = (px: number) => Math.min(18.4 * px, 24 * px - 96.2);
const figureTable = async (page: Page, id: string) => {
  const box = page.locator(".onecol").filter({ has: page.getByTestId(id) });
  if (!(await box.isVisible())) await page.getByTestId("sens-fold").locator("> summary").click(); // folded on a phone
  await expect(box).toBeVisible();
  return box;
};
// The widest figures the data can hold: signed, two digits before the point, a count over ten years of days.
const widest = async (table: Locator) => {
  await codeHolds(table);
  return table.evaluate((b) => {
    const say = (at: string, words: string) => { for (const e of b.querySelectorAll(at)) (e.firstChild!.nodeType === 3 ? e.firstChild! : e).textContent = words; };
    for (const c of b.querySelectorAll("[data-testid=returns-table] td.n:not(.unusual)")) c.firstChild!.textContent = "−12.34";
    for (const c of b.querySelectorAll(".unusual > [aria-hidden]")) c.firstChild!.textContent = "1,449 of 2,519";
    say(".unusual__ret", "−12.34%");
    for (const c of b.querySelectorAll(".sens > [aria-hidden]")) if (c.querySelector(".sens__r2")) c.firstChild!.textContent = "−12.34";
    for (const e of b.querySelectorAll(".sens__r2")) e.innerHTML = "<span>r² 0.99,</span> <span>n = 120</span>";
    // Words no eye sees can't be cut: here the unit stands in the head, and beside a figure for a screen reader only.
    for (const e of b.querySelectorAll("tbody :is(.visually-hidden, .funds__u)")) e.remove();
    return b.textContent;
  });
};
const heads = (box: Locator) => box.locator("thead th.n").evaluateAll((all) => all.filter((h) => h.checkVisibility()).length);
for (const own of [true, false]) for (const { query, id, columns } of FIGURE_TABLES) {
  test(`no fund's figure is cut at any width where a table shows all its columns or one, ${id} ${query || "as it opens"}, ${own ? "by the browser's own text size" : "with the page's text enlarged"}`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    test.slow();
    const cdp = own ? await page.context().newCDPSession(page) : null;
    for (const px of [16, 18, 20, 24, 32]) {
      if (cdp) await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: px } });
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto(`http://localhost:3115/industries${query}`);
      await settled(page);
      if (!cdp) await largeText(page, (px / 16) * 100);
      const table = await figureTable(page, id), switches = table.getByTestId("column-switch");
      const said = await widest(table);
      const seen = new Set<number>(), wrong: unknown[] = [];
      // Every 20px; the first windows that give the table room for all its columns, the page's own margins taken in; and where
      // a fund's own n goes back to one line.
      let edge = 320;
      for (let i = 0; i < 3; i++) {
        await page.setViewportSize({ width: edge, height: 700 });
        edge = Math.max(320, edge + Math.ceil(columnsRoom(px) - (await table.evaluate((b) => b.clientWidth))));
      }
      const widths = [...Array.from({ length: 17 }, (_, i) => 320 + 20 * i), edge, edge + 1, edge + 4, edge + 8, 584, 588];
      for (const width of widths) {
        await page.setViewportSize({ width, height: 700 });
        const now = await standing(table.locator(".table-scroll")), shown = await heads(table), links = await switches.isVisible();
        const over = own ? await page.locator(".toggle").evaluateAll((all) => all.filter((t) => t.checkVisibility() && t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent)) : [];
        const fits = (await table.evaluate((b) => b.clientWidth)) > columnsRoom(px);
        seen.add(shown);
        if (now.scrolls || now.cut.length || over.length || shown !== (fits ? columns : 1) || links === fits) wrong.push({ width, fits, shown, links, over, ...now });
      }
      expect.soft(wrong, `${id} ${query} at ${px}px`).toEqual([]);
      await wordsHold(table, said);
      // At the usual size no phone has the switch; in larger text both forms are looked at.
      expect.soft([...seen].sort(), `${id} ${query} at ${px}px`).toEqual(px === 16 ? [columns] : [1, columns]);
    }
  });
}

/** Each head's width, in rem. */
const headWidths = (box: Locator, px: number) => box.locator("thead th").evaluateAll((all, px) => all.filter((h) => h.checkVisibility()).map((h) => (h.getBoundingClientRect().width / px).toFixed(2)).join(" "), px);
/** What sets the four drivers' table its width, as this browser has it: read first, and only then is the table squeezed for its need. */
const sensReading = (box: Locator, px: number) => box.evaluate((b, px) => {
  const rem = (n: number) => (n / px).toFixed(2), of = (e: Element) => getComputedStyle(e);
  const words = (at: string, node = (e: Element): Node => e) => {
    const e = [...b.querySelectorAll(at)].find((e) => e.checkVisibility());
    if (!e) return `${at} none`;
    const r = document.createRange();
    r.selectNodeContents(node(e));
    return `${at} ${rem(r.getBoundingClientRect().width)} ${of(e).whiteSpace} ${of(e).fontSize}`;
  };
  const scroll = b.querySelector(".table-scroll")!, table = b.querySelector("table")!, name = of(b.querySelector("tbody th.fund")!);
  const said = [
    `box ${scroll.clientWidth}px, scrolls to ${scroll.scrollWidth}px`,
    `heads ${[...b.querySelectorAll("thead th")].filter((h) => h.checkVisibility()).map((h) => rem(h.getBoundingClientRect().width)).join(" ")}`,
    `name min-width ${name.minWidth}, font ${name.fontSize}, padding-left ${name.paddingLeft}`,
    words(".sens:has(.sens__r2) > [aria-hidden]", (e) => e.firstChild!), words(".sens[data-state=clear] > [aria-hidden]", (e) => e.firstChild!), words(".sens__r2"), words(".sens__few"),
    `faces ${[...document.fonts].map((f) => `${f.family} ${f.style} ${f.weight} ${f.status}`).join(", ")}`,
  ];
  table.style.width = "1px";
  const need = table.getBoundingClientRect().width;
  table.style.width = "";
  return `needs ${rem(need)}rem; ${said.join("; ")}`;
}, px);
for (const { query, id, columns } of FIGURE_TABLES) {
  test(`a first visit drawn in the stand-in letters: no fund's figure runs out of a table showing all its columns, ${id} ${query || "as it opens"}`, async ({ page }) => {
    await page.route(/\.woff2/, (route) => route.abort());
    for (const px of [16, 18, 20, 24]) {
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto(`http://localhost:3115/industries${query}`);
      await settled(page);
      await largeText(page, (px / 16) * 100);
      expect(await page.evaluate(() => document.fonts.check("16px sourceSans3")), "the site's own letters").toBe(false);
      expect.soft(await boldFace(page), "the stand-in's bold face").toBe("loaded");
      const table = await figureTable(page, id), scroll = table.locator(".table-scroll");
      const said = await widest(table);
      // The narrowest windows with room for all its columns: at the usual size a 320px phone is one.
      let from = 320;
      for (let i = 0; i < 3; i++) {
        await page.setViewportSize({ width: from, height: 700 });
        await page.waitForFunction((w) => innerWidth === w, from);
        from = Math.max(320, from + Math.floor(columnsRoom(px) - (await table.evaluate((b) => b.clientWidth))) + 1);
      }
      if (px === 16) expect(from, "the usual size").toBe(320);
      const wrong: unknown[] = [];
      for (let width = from; width <= from + 24; width += 4) {
        await page.setViewportSize({ width, height: 700 });
        await page.waitForFunction((w) => innerWidth === w, width);
        const now = await standing(scroll), shown = await heads(table);
        if (now.scrolls || now.cut.length || shown !== columns) wrong.push({ width, shown, needs: `${(await scroll.evaluate((b) => b.scrollWidth) / px).toFixed(2)}rem, room ${(columnsRoom(px) / px).toFixed(2)}rem`, heads: await headWidths(table, px), ...now });
      }
      expect.soft(wrong, `${id} ${query} at ${px}px`).toEqual([]);
      await wordsHold(table, said);
      if (id !== "sens-table" || px !== 16) continue;
      // Only told, after all that is judged.
      console.log(`the four drivers in the stand-in letters, ${test.info().project.name}: ${await sensReading(table, px)}`);
    }
  });
}

test("where a table shows one column, its links pick which: the reader stays where they are, and each table keeps its own", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://localhost:3115/industries?sort=d20&fund=XLK");
  await settled(page);
  // In the page's own styles, so that it stays through a change of address.
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const table = await figureTable(page, "returns-table"), links = table.getByRole("navigation", { name: "Column of Returns shown" });
  const fund = table.locator("tr[data-ticker=XLK]");
  const figures = () => fund.locator("td.n").evaluateAll((all) => all.filter((c) => c.checkVisibility()).length);
  // The column it is sorted by, to begin with; the order and the marked row are said and shown.
  await expect(links.getByText("Showing 20 days, column 3 of 4.")).toBeVisible();
  await expect(links.locator("[aria-current]")).toHaveText("20 days");
  await expect(page.getByTestId("returns").getByText("Sorted by 20 days, largest first, within each group.")).toBeVisible();
  expect(await heads(table)).toBe(1);
  await expect(fund.getByTestId("fund-target")).toBeVisible();
  expect(await figures()).toBe(1);

  const order = () => table.locator("tbody tr[data-ticker]").evaluateAll((all) => all.map((r) => r.getAttribute("data-ticker")));
  const before = await order(), five = links.getByRole("link", { name: "5 days" });
  await five.focus();
  // Safari's engine scrolls to what has the focus a moment later: the place is read once the link stands on the screen.
  await expect(five).toBeInViewport({ ratio: 0.99 });
  const top = await five.evaluate((a) => a.getBoundingClientRect().top);
  await page.keyboard.press("Enter");
  await expect(links.getByText("Showing 5 days, column 2 of 4.")).toBeVisible();
  await expect(page).toHaveURL(/\?sort=d20&fund=XLK&column=d5#returns-title$/);
  await expect(five).toBeFocused();
  await expect(five).toHaveAttribute("aria-current", "true");
  const moved = async () => Math.abs((await five.evaluate((a) => a.getBoundingClientRect().top)) - top);
  await expect.poll(moved).toBeLessThanOrEqual(1);
  // And once more two frames on: a scroll that comes after the focus could still have been on its way.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await moved()).toBeLessThanOrEqual(1);
  // Another column in the same order, which is still said.
  expect(await order()).toEqual(before);
  await expect(page.getByTestId("returns").getByText("Sorted by 20 days, largest first, within each group.")).toBeVisible();
  await expect(table.locator("th.n:visible")).toHaveText(/^5\s?days/);

  // The table of drivers has links of its own, and neither moves the other.
  const drivers = await figureTable(page, "sens-table"), its = drivers.getByRole("navigation", { name: "Column of the table shown" });
  await its.getByRole("link").nth(2).click();
  await expect(page).toHaveURL(/column=d5&against=\w+#sens-title$/);
  await expect(its.getByText(/^Showing .+, column 3 of 4\.$/)).toBeVisible();
  await expect(links.getByText("Showing 5 days, column 2 of 4.")).toBeVisible();
  expect(await heads(drivers)).toBe(1);
  expect((await new AxeBuilder({ page }).include(".onecol").withTags(A11Y_TAGS).analyze()).violations).toEqual([]);

  // Sorting by the column on screen, and undoing it, leaves that column there.
  await table.locator("th.n:visible a.sort").click();
  await expect(page).toHaveURL(/\?sort=d5&fund=XLK&against=\w+#returns-title$/);
  await expect(links.locator("[aria-current]")).toHaveText("5 days");
  await table.locator("th.n:visible a.sort").click();
  await expect(page).toHaveURL(/\/industries\?fund=XLK&column=d5&against=\w+#returns-title$/);
  await expect(links.locator("[aria-current]")).toHaveText("5 days");
});

/** What a reader sees at a width: the menu, and every word with how it stands. */
const turnedTo = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 700 });
  await settled(page);
  return page.evaluate(() => {
    const nav = document.querySelector("[data-testid=site-nav]")!, header = [...document.querySelectorAll(".site-header a")];
    return {
      // Said first and by name, so a red one says at once whether it is the whole page or one table.
      menu: { position: getComputedStyle(nav).position, atTheFoot: nav.getBoundingClientRect().top > innerHeight / 2, links: header.filter((a) => a.checkVisibility()).map((a) => a.textContent!.trim()) },
      words: [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((e) => e.checkVisibility() && !e.closest(".wide-fold") /* open or folded once, as the page loads */ && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
        .map((e) => { const css = getComputedStyle(e); return `${e.textContent!.trim().slice(0, 40)} [${css.display}, ${css.position}, ${css.fontSize}]`; }),
    };
  });
};

// Inside a box that asks for its own width, Safari can keep the rules of the window it had before (GTK WebKit 2.52: a list of
// days loaded at 844px kept all six columns at 390px). So a page that was turned has to show what the same page loaded that
// way shows: the menu, the strip, the tiles, the list and the tables each stand in such a box or hold one. The page is given a
// moment for it: its rules are applied again once the turn has come to rest (lib/turned.ts).
for (const { path, heads } of [
  { path: "/days", heads: { 390: 3, 844: 3, 1024: 6 } },
  { path: "http://localhost:3115/industries?driver=oil", heads: null },
  { path: "http://localhost:3115/industries?driver=credit", heads: null },
  { path: "http://localhost:3115/industries?view=unusual", heads: null },
  { path: "/days/2024-10-11", heads: null },
  ...["card=size-intc", "ref=sectors", "ref=drivers", "ref=movers"].map((open) => ({ path: `/days/2024-10-11?${open}`, heads: null })),
] as const) test(`${path.replace(/^http.*?\d\//, "/")}: a phone or a tablet that is turned shows what it shows loaded that way`, async ({ page }) => {
  const at = (width: number) => turnedTo(page, width);
  const loaded: Record<number, Awaited<ReturnType<typeof at>>> = {};
  for (const width of [390, 844, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(path);
    loaded[width] = await at(width);
    expect(loaded[width]!.words.length).toBeGreaterThan(20);
  }
  expect(loaded[390]!.words, "a phone does not show what a wider screen does").not.toEqual(loaded[844]!.words);
  // The page stands as it was loaded at 1024px; then it is loaded on a phone.
  for (const from of [1024, 390]) {
    if (from === 390) { await page.setViewportSize({ width: from, height: 700 }); await page.goto(path); await settled(page); }
    for (const width of [390, 844, 390, 1024, 844, 390]) {
      const way = `loaded at ${from}px, then turned to ${width}px`;
      await expect.soft.poll(() => at(width), { message: way, timeout: 2000 }).toEqual(loaded[width]);
      if (heads) expect.soft(await page.locator("table.days thead th").evaluateAll((all) => all.filter((h) => h.checkVisibility()).length), way).toBe(heads[width as 390]);
    }
  }
});

// A look and no more: it never fails. The same turns with the cure switched off (no CSSStyleSheet, and lib/turned.ts does
// nothing). Its one line in the job's log says whether this build of Safari's engine has the fault at all, so whether the test
// above guards the cure or would be green without it.
test("a look, without the cure: how many views of a turned page differ from the same page loaded that way", async ({ page }) => {
  test.setTimeout(120_000); // a slow runner must not turn a look red
  let differ = 0, looks = 0, note = "";
  try {
    await page.addInitScript(() => { Object.defineProperty(window, "CSSStyleSheet", { value: undefined }); });
    for (const path of ["/days", "http://localhost:3115/industries?driver=oil"]) {
      const loaded: Record<number, string> = {};
      for (const width of [390, 844, 1024]) {
        await page.setViewportSize({ width, height: 700 });
        await page.goto(path);
        loaded[width] = JSON.stringify(await turnedTo(page, width));
      }
      for (const from of [1024, 390]) {
        if (from === 390) { await page.setViewportSize({ width: from, height: 700 }); await page.goto(path); await settled(page); }
        for (const width of [390, 844, 390, 1024, 844, 390]) {
          await turnedTo(page, width);
          await page.waitForTimeout(300);
          looks += 1;
          if (JSON.stringify(await turnedTo(page, width)) !== loaded[width]) differ += 1;
        }
      }
    }
    if (await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--turned").trim())) note = " (the cure was still on: this says nothing)";
  } catch (e) {
    note = ` (it stopped early: ${String(e).split("\n")[0]})`;
  }
  console.log(`turned without the cure, ${test.info().project.name}: ${differ} of ${looks} looks differ${note}`);
});

// Between a phone and a desktop: a tablet held upright, or half a window.
test("on a tablet no column of the list of days is out of sight", async ({ page }) => {
  await page.setViewportSize({ width: 641, height: 700 });
  await page.goto("/days");
  await settled(page);
  const box = page.getByRole("region", { name: "Trading days", exact: true });
  await codeHolds(box);
  const said = await box.evaluate((b, wide) => {
    for (const [at, words] of Object.entries(wide)) for (const e of b.querySelectorAll(at)) e.textContent = words;
    return b.textContent;
  }, { ".spy__value": "−12.34%", ".day-link": "Wed, May 15", ".days__chance": "12 by chance", "td:last-child": "about the same" });
  const wrong: unknown[] = [], columns: Record<number, number> = {};
  for (let width = 641; width <= 961; width += 5) {
    await page.setViewportSize({ width, height: 700 });
    const now = await standing(box);
    columns[width] = await box.locator("thead th").evaluateAll((all) => all.filter((h) => h.checkVisibility()).length);
    if (now.blocks || now.scrolls || now.cut.length) wrong.push({ width, ...now });
  }
  expect(wrong).toEqual([]);
  await wordsHold(box, said);
  expect([columns[641], columns[961]], "a phone's three columns, then all six").toEqual([3, 6]);
});

test("a day as a block: every bar on one zero and one scale, every figure at one edge, the scale said once", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/days");
  await settled(page);
  const key = page.getByTestId("days-key"), scale = page.locator(".days__scale");
  await expect(key).toBeHidden();
  await expect(scale).toBeVisible();
  await largeText(page, 200);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(key).toHaveText("S&P 500: each bar runs to ±3%");
    await expect(key).toBeVisible();
    await expect(scale, "not in the hidden head as well, where a screen reader would read it").toBeHidden();
    const rows = await page.getByTestId("day-row").evaluateAll((all) => all.map((r) => {
      const box = (at: string) => { const b = r.querySelector(at)?.getBoundingClientRect(); return b && { left: Math.round(b.left), right: Math.round(b.right), top: b.top, bottom: b.bottom }; };
      const row = r.getBoundingClientRect(), bar = box(".spy__bar")!, value = box(".spy__value")!, badge = box(".spy__badge"), flags = box(".days__flags")!;
      return {
        bar: [bar.left - Math.round(row.left), Math.round(row.right) - bar.right], under: bar.top >= value.bottom - 1,
        ends: [value.right, flags.right].map((x) => Math.round(row.right) - x), badge: badge ? [badge.left - Math.round(row.left), badge.top >= bar.bottom - 1] : null,
      };
    }));
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect.soft(r, `${width}px`).toEqual({ bar: [0, 0], under: true, ends: [0, 0], badge: r.badge && [0, true] });
    expect(rows.some((r) => r.badge), "a rare day is among them").toBe(true);
  }
  const first = page.getByTestId("day-row").first();
  await expect(first.locator(".days__flags")).toHaveText(/^\d+, \d+ by chance$/, { useInnerText: true });
  // Still a table, and still one link to the day.
  await expect(first).toHaveRole("row");
  await expect(first.getByRole("rowheader")).toHaveCount(1);
  await expect(first.getByRole("link")).toHaveCount(1);
  expect((await new AxeBuilder({ page }).include(".rows").withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
});

test("By driver as a block: every figure ends at one edge, the row's own", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("http://localhost:3115/industries?driver=oil");
  await settled(page);
  await largeText(page, 200);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    const ends = await page.locator(".funds--driver tr[data-ticker]").evaluateAll((all) => all.flatMap((r) => {
      const words = document.createRange(), edge = r.getBoundingClientRect().right;
      const day = r.querySelector(".driver__day")!;
      words.selectNodeContents(day);
      return [...r.querySelectorAll(".sens__fig, .sens__r2")].map((e) => { const w = document.createRange(); w.selectNodeContents(e); return w; }).concat(words)
        .map((w) => Math.round(edge - w.getBoundingClientRect().right));
    }));
    expect(ends.length).toBeGreaterThan(5);
    expect(new Set(ends), `${width}px`).toEqual(new Set([0]));
  }
});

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
      for (const word of key === "Tab" ? ["Latest day", "Days", "Principles", "Industries"] : ["Principles", "Days", "Latest day", "Morning"]) {
        await page.keyboard.press(key);
        // Safari's engine moves the focus first and scrolls the menu a moment later.
        await expect.poll(row, `${key} to ${word}`).toMatchObject({ focus: [word], down });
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
  await codeHolds(list);
  expect(await list.evaluate((ul) => ul.scrollLeft)).toBe(200);
});

// A term's pop-up may need more room than the screen has. What it is about, all it says and its Close stay in reach.
const PAIR = "/days/2024-07-16?card=broken-pair-spy-tlt";
/** Opens a term standing at a share of the screen's height, with other words in its pop-up if given: they are there before it opens, as a reader has it. */
const openTermAt = async (page: Page, id: string, share: number, words?: readonly string[]) => {
  const panel = page.getByTestId("detail-panel");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1); // the page's code opens the card anew, and a pop-up open by then closes
  const term = panel.locator(`[data-term-id="${id}"]`).first();
  const own = page.locator(`[id="${await term.getAttribute("popovertarget")}"]`);
  if (words) await codeHolds(own);
  if (words) await own.evaluate((p, [short, read]) => {
    p.querySelector(".gloss-pop__short")!.textContent = short!;
    p.querySelector(".gloss-pop__read")!.textContent = read!;
  }, words);
  await term.evaluate((b, y) => {
    let s = b.parentElement!;
    while (!(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement!;
    s.scrollTop += b.getBoundingClientRect().top - y * innerHeight;
  }, share);
  await term.click();
  const pop = panel.getByTestId(`gloss-${id}`).filter({ visible: true });
  await expect(pop).toHaveCount(1);
  return { term, pop };
};
/** What of an open pop-up is on screen, and what can be reached. */
const inPop = (pop: Locator) => pop.evaluate((p) => {
  const inside = (e: Element) => { const r = e.getBoundingClientRect(); return r.top >= -0.5 && r.bottom <= innerHeight + 0.5; };
  const name = inside(p.querySelector(".gloss-pop__name")!), close = inside(p.querySelector(".gloss-pop__links button")!);
  p.scrollTop = p.scrollHeight;
  // At its end the last words stand clear of the row with Close.
  const read = p.querySelector(".gloss-pop__read")!.getBoundingClientRect().bottom <= p.querySelector(".gloss-pop__links")!.getBoundingClientRect().top + 0.5;
  // Nothing of the words shows under that row either: it reaches the pop-up's own foot.
  const foot = p.getBoundingClientRect().bottom - p.querySelector(".gloss-pop__links")!.getBoundingClientRect().bottom <= 1.5;
  const closeAtEnd = inside(p.querySelector(".gloss-pop__links button")!);
  p.scrollTop = 0;
  return { name, close, read, foot, closeAtEnd, tall: p.getBoundingClientRect().height <= innerHeight };
});
const IN_REACH = { name: true, close: true, read: true, foot: true, closeAtEnd: true, tall: true };
const TERMS = ["robust-z", "correlation", "usual-daily-swing"];
const LONGEST = glossaryEntries().map((e) => [e.short, e.read ?? ""]).sort((a, b) => b.join("").length - a.join("").length)[0]!;

for (const own of [true, false]) {
  test(`in large text a term's pop-up starts at its name, scrolls, and keeps Close on screen, ${own ? "by the browser's own text size" : "with the page's text enlarged"}`, own ? { tag: "@cdp" } : {}, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    if (own) await (await page.context().newCDPSession(page)).send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 32 } });
    await page.goto(PAIR);
    await settled(page);
    if (!own) await largeText(page, 200);
    for (const id of TERMS) {
      const { term, pop } = await openTermAt(page, id, 0.4);
      expect.soft(await inPop(pop), id).toEqual(IN_REACH);
      await pop.getByRole("button", { name: "Close" }).click();
      await expect(pop).toHaveCount(0);
      await expect(term).toBeFocused();
    }
    // What is behind it stays where it was, also when the pop-up is scrolled past its end.
    const { pop } = await openTermAt(page, "robust-z", 0.4);
    const behind = () => page.getByTestId("detail-panel").locator('[data-term-id="robust-z"]').first().evaluate((b) => b.getBoundingClientRect().top);
    const before = await behind();
    await page.mouse.move(100, 200);
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400);
    await expect.poll(() => pop.evaluate((p) => p.scrollHeight - p.clientHeight - p.scrollTop)).toBeLessThanOrEqual(1);
    expect(await pop.evaluate((p) => p.scrollTop), "it scrolls").toBeGreaterThan(0);
    expect(await behind()).toBe(before);
  });
}

// Wide enough for a pop-up beside its term, too low for one above it or below it: a large phone on its side, a small window.
for (const [width, height] of [[667, 375], [844, 390], [932, 430], [1280, 600]] as const) {
  test(`at ${width} by ${height} a term's pop-up stands whole on the screen wherever its term is`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(PAIR);
    await settled(page);
    for (const id of TERMS) for (const share of [0.3, 0.5, 0.7]) {
      // The longest entry there is, whichever term is opened.
      const { term, pop } = await openTermAt(page, id, share, LONGEST);
      expect.soft(await inPop(pop), `${id} at ${share}`).toEqual(IN_REACH);
      await wordsHold(pop.locator(".gloss-pop__short"), LONGEST[0]!);
      await wordsHold(pop.locator(".gloss-pop__read"), LONGEST[1]!);
      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
      await expect(term).toBeFocused();
    }
  });
}

/** The spaces down an open pop-up, in px: between its name, its words and its row of controls, and below that row. The words themselves are measured: a stretched row's box would hide them. */
const spaces = (pop: Locator) => pop.evaluate((p) => {
  const words = document.createRange();
  const parts = [...p.querySelectorAll(".gloss-pop__name, .gloss-pop__short, .gloss-pop__read")].map((e) => { words.selectNodeContents(e); return words.getBoundingClientRect(); });
  const all = [...parts, p.querySelector(".gloss-pop__links button")!.getBoundingClientRect(), { top: p.getBoundingClientRect().bottom }];
  return { between: all.slice(1).map((r, i) => Math.round(r.top - (all[i] as DOMRect).bottom)), tall: Math.round(p.getBoundingClientRect().height) };
});
for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test(`at ${width} by ${height} an open pop-up is as tall as its words, with no wide gap between them`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(PAIR);
    await settled(page);
    const said: string[] = [];
    for (const id of TERMS) {
      const { pop } = await openTermAt(page, id, 0.4);
      const now = await spaces(pop);
      expect(now.between.length, "name, two texts, controls, foot").toBe(4);
      expect.soft(now.between.slice(0, -1).filter((gap) => gap > 16), `${id}: gaps over 1rem among ${now.between.join(", ")}`).toEqual([]);
      expect.soft(now.between.at(-1), `${id}: below its controls`).toBeLessThanOrEqual(20); // its own padding and border
      // Only told, after all that is judged: how tall this browser makes it when its rows are left to stretch.
      await pop.evaluate((p) => { p.style.alignContent = "normal"; });
      said.push(`${id} ${now.tall}px, left to stretch ${(await spaces(pop)).tall}px`);
      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
    }
    console.log(`a pop-up's height at ${width} by ${height}, ${test.info().project.name}: ${said.join("; ")}`);
  });
}

// By keyboard a pop-up is the next stop after its term, not something down the page; a tap beside it closes it.
test("Tab goes from a term into its open pop-up, and a tap outside closes it", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(PAIR);
  await settled(page);
  for (const id of TERMS) {
    const { term, pop } = await openTermAt(page, id, 0.5);
    await term.focus();
    // Safari leaves links out of Tab's way unless its reader asks for them: there the first stop is Close.
    await page.keyboard.press("Tab");
    expect(await pop.evaluate((p) => p.contains(document.activeElement)), id).toBe(true);
    // On the card's own head, clear of the pop-up: the card stays open.
    await page.getByTestId("panel-day").click();
    await expect(pop).toHaveCount(0);
    await expect(page.getByTestId("detail-panel")).toBeVisible();
  }
});
