import { expect, test, type Page } from "@playwright/test";
import { barOf, focusClearOfBar, largeText } from "./card-bar";
import { practiceOff } from "./practice";
import { settled } from "./settled";

// On a phone the bar pinned at the foot of an open card lies over the card's own facts, so it is one row of buttons;
// the sentence that asks the reader to decide stands in its place in the card. In both engines, at its own widths.
const PHONES = [[320, 568], [390, 844]] as const;
const CARD = "/days/2024-10-11?card=size-acn";
const sheet = (page: Page) => page.getByTestId("detail-panel");
const LEAD = "Decide what you think happens next, then show the explanation.";

test.beforeEach(({}, info) => {
  test.skip(!["desktop", "webkit"].includes(info.project.name), "sets its own widths, 320 and 390");
});

async function open(page: Page, [width, height]: readonly [number, number]) {
  await page.setViewportSize({ width, height });
  await page.goto(CARD);
  await settled(page);
}

test("the pinned bar is one row with its button whole, and grows only with the reader's text", async ({ page }) => {
  for (const phone of PHONES) {
    await open(page, phone);
    const button = { name: "Show the explanation", whole: true, thumb: true, px: 14 };
    expect(await barOf(page), `${phone}`).toEqual({ height: expect.any(Number), rows: 1, buttons: [button], sideways: 0 });
    expect((await barOf(page)).height, `${phone}`).toBeLessThanOrEqual(64);
    await largeText(page);
    expect(await barOf(page), `${phone}, large text`).toEqual({ height: expect.any(Number), rows: 1, buttons: [{ ...button, px: 28 }], sideways: 0 });
  }
});

test("nothing that takes the focus is under the bar, forwards or backwards, in large text too", async ({ page }) => {
  await open(page, PHONES[0]);
  await focusClearOfBar(page, "320");
  await open(page, PHONES[0]);
  await largeText(page);
  await focusClearOfBar(page, "320, large text");
});

// Close stays at the head of the sheet while the card scrolls, and in large text it stands lower: a bar grown too high
// covered it, and a phone has no Escape key.
test("in large text the bar never covers Close, at the card's top, middle or foot, and a tap on it at the foot closes the card", async ({ page }) => {
  for (const phone of [[320, 568], [375, 667]] as const) {
    await open(page, phone);
    await largeText(page);
    const close = sheet(page).getByTestId("detail-close");
    for (const [where, share] of [["top", 0], ["middle", 0.5], ["foot", 1]] as const) {
      await sheet(page).evaluate((d, part) => { d.scrollTop = (d.scrollHeight - d.clientHeight) * part; }, share);
      const free = () => close.evaluate((c) => {
        const r = c.getBoundingClientRect();
        return [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].every(([x, y]) => c.contains(document.elementFromPoint(r.left + r.width * x!, r.top + r.height * y!)));
      });
      expect(await free(), `${phone}, ${where}`).toBe(true);
    }
    const at = (await close.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(sheet(page), `${phone}`).toBeHidden();
  }
});

// The other end of the sheet: a card in the middle of the day has both Previous and Next beside Close.
test("the sheet's top row holds Previous, Next and Close: one row, and in large text nothing past the edge", async ({ page }) => {
  const top = () => sheet(page).evaluate((d) => {
    const parts = [...d.querySelectorAll(".detail__place, .detail__step, .detail__close")].map((e) => e.getBoundingClientRect());
    return {
      parts: parts.length, sideways: d.scrollWidth - d.clientWidth,
      oneRow: Math.max(...parts.map((r) => r.top)) < Math.min(...parts.map((r) => r.bottom)),
      inside: parts.every((r) => r.left >= 0 && r.right <= innerWidth),
      closeAtTheRight: parts.at(-1)!.right === Math.max(...parts.map((r) => r.right)),
    };
  });
  for (const phone of PHONES) {
    await open(page, phone);
    await sheet(page).getByTestId("panel-next").click();
    await expect(sheet(page).getByTestId("panel-prev")).toBeVisible();
    const row = { parts: 4, sideways: 0, oneRow: true, inside: true, closeAtTheRight: true };
    expect(await top(), `${phone}`).toEqual(row);
    await largeText(page);
    expect(await top(), `${phone}, large text`).toEqual({ ...row, oneRow: false });
  }
});

// A card with nothing to make a call on is drawn in tests/unit/card-bar.test.tsx: no fixture day has one.
test("the sentence stands after Your call and before the bar", async ({ page }) => {
  for (const phone of PHONES) {
    await open(page, phone);
    const lead = sheet(page).getByTestId("why-lead");
    await expect(lead).toHaveText(LEAD);
    await lead.scrollIntoViewIfNeeded();
    await expect(lead).toBeInViewport({ ratio: 1 });
    // One after the other, none over another, once the reader has come down to them.
    await sheet(page).evaluate((d) => { d.scrollTop = d.scrollHeight; });
    const edges = await sheet(page).evaluate((d) => ["your-call", "why-lead", "why-bar"].flatMap((t) => {
      const r = d.querySelector(`[data-testid="${t}"]`)!.getBoundingClientRect();
      return [Math.round(r.top), Math.round(r.bottom)];
    }));
    expect(edges, `${phone}`).toEqual([...edges].sort((a, b) => a - b));
  }
});

test("the sentence goes with the bar: shown, shown before, practice mode off", async ({ page }) => {
  const both = async (visible: boolean, when: string) => {
    for (const id of ["why-lead", "why-bar"]) await expect(sheet(page).getByTestId(id), `${id}, ${when}`).toBeVisible({ visible });
  };
  await open(page, PHONES[0]);
  await both(true, "at first");
  await sheet(page).getByTestId("why-show").click();
  await both(false, "shown");
  // Another card and back again, then a fresh load: this card stays open, the other waits.
  await sheet(page).getByTestId("panel-next").click();
  await expect(page).not.toHaveURL(/size-acn/);
  await settled(page);
  await both(true, "the next card");
  await page.goto(CARD);
  await settled(page);
  await both(false, "loaded again");
  await page.evaluate(() => localStorage.clear());
  await practiceOff(page);
  await page.goto(CARD);
  await settled(page);
  await both(false, "practice mode off");
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("neither the sentence nor the bar shows, since nothing is hidden", async ({ page }) => {
    await page.goto(CARD);
    await expect(sheet(page).getByTestId("card-why")).toBeVisible();
    await expect(sheet(page).getByTestId("why-lead")).toBeHidden();
    await expect(sheet(page).getByTestId("why-bar")).toBeHidden();
  });
});
