import { expect, test, type Page } from "@playwright/test";
import { openCases } from "./folds";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import { movedBy, num, pctSign } from "../../lib/format";

// A past case's verb follows its move as printed (lib/past-cases.ts moveLine, through the shared movedBy): "fell",
// "rose", or "was unchanged" for a move that prints as 0.00%. The case is the reader's choice, so its line is checked
// after choosing it, on a day page reached by a click (client navigation) as well as by a direct load.
// No stored case prints as zero, so this pins the wiring; the zero wording itself is pinned in the unit tests.

type Item = { ticker: string; date: string; market_day?: boolean; swing_note?: string | null; move: { return: number; z: number } };
type Card = { id: string; past_cases?: { items?: Item[] } };
const brief = (packs.briefs as unknown as { date: string; data_pack: { cards: Card[] } }[]).find((b) => b.date === "2024-05-07")!;
const items = brief.data_pack.cards.find((c) => c.id === "size-cper")!.past_cases!.items!;
const pick = items.find((i) => i.date === "2024-04-26")!;

const chosen = (page: Page) => page.getByTestId("past-cases").getByTestId("case-detail").filter({ visible: true });

async function chooseAndRead(page: Page) {
  await openCases(page);
  const cases = page.getByTestId("past-cases");
  await cases.getByRole("radio", { name: /CPER Apr 26, 2024/ }).check();
  await expect(page).toHaveURL(/[?&]case=CPER-2024-04-26/);
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2024-04-26");
  const line = `${movedBy(pick.move.return)}, ${num(Math.abs(pick.move.z), 1)} times its usual daily swing`;
  await expect(chosen(page).locator("p").nth(1)).toHaveText(`${line[0]!.toUpperCase()}${line.slice(1)}.`);
}

test("the chosen case's move is worded from the move as printed", async ({ page }) => {
  // The stored values first: a plain own case, no swing note, its move printing as a fall.
  expect(pick.move.return).toBeCloseTo(-0.0503, 4);
  expect(pctSign(pick.move.return)).toBe(-1);
  expect([pick.market_day ?? false, pick.swing_note ?? null]).toEqual([false, null]);

  await page.goto("/days/2024-05-07?card=size-cper");
  await chooseAndRead(page);
  await expect(chosen(page).locator("p").nth(1)).toHaveText("Fell 5.03%, 6.7 times its usual daily swing.");
});

test("the same, with the card opened by a click from the day page (client navigation)", async ({ page }) => {
  await page.goto("/days/2024-05-07");
  await page.locator("#card-size-cper a.tile__link").click();
  await expect(page).toHaveURL(/[?&]card=size-cper/);
  await chooseAndRead(page);
});
