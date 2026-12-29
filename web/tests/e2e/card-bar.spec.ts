import { expect, test, type Page } from "@playwright/test";
import { largeText } from "./card-bar";
import { settled } from "./settled";

const PHONES = [[320, 568], [390, 844]] as const;
const CARD = "/days/2024-10-11?card=size-acn";
const sheet = (page: Page) => page.getByTestId("detail-panel");

test.beforeEach(({}, info) => {
  test.skip(!["desktop", "webkit"].includes(info.project.name), "sets its own widths, 320 and 390");
});

async function open(page: Page, [width, height]: readonly [number, number]) {
  await page.setViewportSize({ width, height });
  await page.goto(CARD);
  await settled(page);
}

// The row at the top of an open panel, in both engines, at its own widths: a card in the middle of the day has both
// Previous and Next beside Close.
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
