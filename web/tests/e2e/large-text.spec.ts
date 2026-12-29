import { expect, test } from "@playwright/test";
import { largeText } from "./card-bar";
import { settled } from "./settled";

test.beforeEach(({}, info) => {
  test.skip(!["desktop", "webkit"].includes(info.project.name), "sets its own width, 320");
});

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
      const past = await page.evaluate(() => {
        // A box that scrolls by itself (the section menu, a table) may hold more than the screen shows.
        const scrolls = (e: Element) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") return true; return false; };
        const parts = [...document.body.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > innerWidth + 0.5 && !scrolls(e));
        return { sideways: document.documentElement.scrollWidth - innerWidth, parts: [...new Set(parts.map((e) => `${e.tagName}.${e.getAttribute("class") ?? ""}`))] };
      });
      expect(past, `${percent}%`).toEqual({ sideways: 0, parts: [] });
      expect(await beside(), `${percent}%: the figures stand under the name`).toBe(false);
    }
  });
}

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
        };
      });
      expect(bar, `${percent}%`).toEqual({ words: 5, overlapping: [], roomAtTheFoot: 0, lastWhole: true });
    }
  });
}

test("in large text the bottom menu starts at the page on screen", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium is held to it: elsewhere the bar may start at its first word");
  await page.setViewportSize({ width: 320, height: 568 });
  // From the first drawing on, as a reader's own setting is.
  await page.route("**/industries", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace("</head>", "<style>html { font-size: 200%; }</style></head>") });
  });
  await page.goto("/industries");
  await settled(page);
  const here = page.getByTestId("site-nav").locator('[aria-current="page"]');
  await expect(here).toHaveText("Industries");
  await expect(here).toBeInViewport({ ratio: 0.99 });
});
