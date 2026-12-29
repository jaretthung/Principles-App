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
