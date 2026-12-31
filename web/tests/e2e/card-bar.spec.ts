import { expect, test, type Page } from "@playwright/test";
import { barOf, belowClose, closeFree, focusClearOfBar, largeText, largeTextAsSet } from "./card-bar";
import { practiceOff } from "./practice";
import { settled } from "./settled";

// On a phone the bar pinned at the foot of an open card lies over the card's own facts, so it is one row of buttons;
// the sentence that asks the reader to decide stands in its place in the card. In both engines, at its own widths.
const PHONES = [[320, 568], [390, 844]] as const;
const WIDE = [1280, 900] as const;
const CARD = "/days/2024-10-11?card=size-acn";
// Code wrote this day's brief and this card lists nothing else for the day, so it asks no cause: the sentence stands there,
// and the bar holds one button.
const BY_CODE = "/days/2024-12-03?card=volume-ktos";
// A release's panel (3109) and one under "More about the day" (3122, playwright.config.ts): the same sheet, with no bar at the foot.
const OTHERS = ["http://localhost:3109/days/2023-12-19?event=cpi-2026-02-25", "http://localhost:3122/days/2026-11-24?ref=sectors"];
const sheet = (page: Page) => page.getByTestId("detail-panel");
const LEAD = "Decide what you think happens next, then show the rest.";

test.beforeEach(({}, info) => {
  test.skip(!["desktop", "webkit"].includes(info.project.name), "sets its own widths, 320 and 390");
});

async function open(page: Page, [width, height]: readonly [number, number], card = CARD) {
  await page.setViewportSize({ width, height });
  await page.goto(card);
  await settled(page);
}

test("the pinned bar is one row with its buttons whole, and grows only with the reader's text", async ({ page }) => {
  for (const phone of PHONES) for (const [card, names] of [[CARD, ["Name the cause first", "Show the explanation"]], [BY_CODE, ["Show the rest"]]] as const) {
    const at = `${phone}, ${card}`;
    await open(page, phone, card);
    const buttons = names.map((name) => ({ name, whole: true, thumb: true, px: 14 }));
    expect(await barOf(page), at).toEqual({ height: expect.any(Number), rows: 1, buttons, sideways: 0 });
    expect((await barOf(page)).height, at).toBeLessThanOrEqual(64);
    await largeText(page);
    expect(await barOf(page), `${at}, large text`).toEqual({ height: expect.any(Number), rows: names.length, buttons: buttons.map((b) => ({ ...b, px: 28 })), sideways: 0 });
  }
});

// The question (components/NameCause.tsx): the button is the way to it from anywhere in the card.
test("Name the cause first takes the reader to its box, clear of the row with Close and of the bar", async ({ page }) => {
  for (const size of [...PHONES, WIDE]) {
    await open(page, size);
    await sheet(page).getByTestId("why-name").click();
    const box = sheet(page).getByRole("textbox", { name: "Why do you think it moved?" });
    await expect(box).toBeFocused();
    await page.waitForTimeout(100); // Safari's engine scrolls just after the focus
    // The label too, not only the box: it is what the reader is asked.
    await expect.poll(() => belowClose(page, '[data-testid="why-ask"] label')).toBeGreaterThanOrEqual(0);
    const bar = () => sheet(page).getByTestId("why-bar").evaluate((e) => getComputedStyle(e).position);
    expect(await bar(), `${size}, while the reader types`).toBe("static");
    expect(await sheet(page).evaluate((d) => {
      const at = d.querySelector('[data-testid="why-ask"] textarea')!.getBoundingClientRect(), bar = d.querySelector('[data-testid="why-bar"]')!.getBoundingClientRect();
      return at.bottom <= innerHeight && (bar.top >= at.bottom || bar.bottom <= at.top);
    })).toBe(true);
  }
});

// Pressed deep in the card (components/PractiseAgain.tsx): the text above and below it goes, and the sheet with it.
test("Practise this card again leaves the reader at the card's top, its heading clear of the row with Close, the bar pinned", async ({ page }) => {
  for (const size of [...PHONES, WIDE]) {
    await open(page, size);
    await sheet(page).getByTestId("why-show").click();
    const again = sheet(page).getByRole("button", { name: "Practise this card again" });
    await again.click();
    await expect(again).toBeHidden();
    await expect(sheet(page).locator("#panel-title")).toBeFocused();
    await page.waitForTimeout(100); // Safari's engine scrolls just after the focus
    await expect.poll(() => sheet(page).evaluate((d) => d.scrollTop)).toBe(0);
    expect(await belowClose(page, "#panel-title")).toBeGreaterThanOrEqual(0);
    expect(await sheet(page).evaluate((d) => {
      const bar = d.querySelector('[data-testid="why-bar"]')!.getBoundingClientRect();
      return getComputedStyle(d.querySelector('[data-testid="why-bar"]')!).position === "sticky" && bar.bottom <= innerHeight + 1 && bar.top > innerHeight / 2;
    })).toBe(true);
  }
});

test("nothing that takes the focus is under the bar, forwards or backwards, in large text too", async ({ page }) => {
  await open(page, PHONES[0]);
  await focusClearOfBar(page, "320");
  await open(page, PHONES[0]);
  await largeTextAsSet(page);
  await focusClearOfBar(page, "320, large text");
});

// Held sideways there is little between the two rows, and in large text less.
test("on a phone held sideways, in large text too, and on a wide window nothing that takes the focus is under either row", async ({ page }) => {
  for (const size of [[844, 390], [1280, 800]] as const) {
    await open(page, size);
    await focusClearOfBar(page, `${size}`);
    await largeTextAsSet(page);
    await focusClearOfBar(page, `${size}, large text`);
  }
});

test("nothing that takes the focus is under the row with Close in the other panels", async ({ page }) => {
  for (const url of OTHERS) for (const [width, height] of [[320, 568], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    await settled(page);
    await focusClearOfBar(page, `${url}, ${width} by ${height}`);
    await largeTextAsSet(page);
    await focusClearOfBar(page, `${url}, ${width} by ${height}, large text`);
  }
});

// The row is pinned from 19em up. There, on a day of ten events or more, an event's place and its two steps are at their
// widest beside Close, in the letters that stand in until the site's own have come. In two rows it would cover more than
// what the reader moves to is kept clear of.
test("where the row with Close is pinned, an event's Previous and Next stay beside Close in larger text", async ({ page }) => {
  await page.route(/\.woff2/, (r) => r.abort());
  for (const [percent, width] of [[125, 382], [150, 458], [200, 610]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(OTHERS[0]!.replace("cpi-", "fomc-"));
    await settled(page);
    await largeTextAsSet(page, percent);
    const at = await sheet(page).evaluate((d) => {
      d.querySelector(".detail__label")!.textContent = "Event 10 of 12";
      const row = d.querySelector(".detail__bar")!;
      return { pinned: getComputedStyle(row).position, steps: row.querySelectorAll(".detail__step").length, height: row.getBoundingClientRect().height,
        room: parseFloat(getComputedStyle(d.querySelector(".detail__body a")!).scrollMarginTop), sideways: d.scrollWidth - d.clientWidth };
    });
    expect(at, `${width}, text at ${percent}%`).toMatchObject({ pinned: "sticky", steps: 2, sideways: 0 });
    expect(at.height, `${width}, text at ${percent}%`).toBeLessThanOrEqual(at.room);
  }
});

test("the row with Close hides nothing the reader is taken to, and the card stays where it is when Close takes the focus", async ({ page }) => {
  for (const size of [...PHONES, [1280, 800]] as const) {
    await open(page, size);
    const at = await sheet(page).evaluate((d) => (d.scrollTop = 300, d.scrollTop));
    await sheet(page).getByTestId("detail-close").focus();
    await page.waitForTimeout(100); // Safari's engine scrolls just after the focus
    expect(await sheet(page).evaluate((d) => d.scrollTop), `${size}, Close`).toBe(at);
    await sheet(page).getByTestId("why-bar").getByRole("button", { name: "Show the explanation" }).click();
    await expect(sheet(page).getByTestId("card-why").getByRole("heading", { name: "Why it moved" })).toBeFocused();
    await expect.poll(() => belowClose(page, '[data-testid="card-why"] h3, [data-testid="card-why"] h2'), { message: `${size}, Why it moved` }).toBeGreaterThanOrEqual(0);
    await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
  }
});

// Close stays at the head of the sheet while the card scrolls, and in large text it stands lower: a bar grown too high
// covered it, and a phone has no Escape key.
test("in large text the bar never covers Close, at the card's top, middle or foot, and a tap on it at the foot closes the card", async ({ page }) => {
  for (const phone of [[320, 568], [375, 667]] as const) {
    await open(page, phone);
    await largeText(page);
    const close = sheet(page).getByTestId("detail-close");
    expect(await closeFree(page), `${phone}`).toEqual([true, true, true]);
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
    await open(page, phone, BY_CODE);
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

test("the question goes with the bar, as the sentence does: shown, shown before, practice mode off", async ({ page }) => {
  const both = async (visible: boolean, when: string, first = "why-ask") => {
    for (const id of [first, "why-bar"]) await expect(sheet(page).getByTestId(id), `${id}, ${when}`).toBeVisible({ visible });
  };
  await open(page, PHONES[0], BY_CODE);
  await both(true, "the sentence", "why-lead");
  await sheet(page).getByTestId("why-show").click();
  await both(false, "the sentence, shown", "why-lead");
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
  test("neither the question, the sentence nor the bar shows, since nothing is hidden", async ({ page }) => {
    for (const [card, first] of [[CARD, "why-ask"], [BY_CODE, "why-lead"]] as const) {
      await page.goto(card);
      await expect(sheet(page).getByTestId("card-why")).toBeVisible();
      await expect(sheet(page).getByTestId(first)).toBeHidden();
      await expect(sheet(page).getByTestId("why-bar")).toBeHidden();
    }
  });
});
