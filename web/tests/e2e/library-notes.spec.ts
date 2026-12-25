import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";
import notes from "../../fixtures/library-notes-synthetic.json" with { type: "json" };
import { stored } from "../stored";
import { practiceOff } from "./practice";

// The principles page with the build session's notes case (fixtures/library-notes-synthetic.json, served on 3119 by
// MCA_LIBRARY_SAMPLE=notes): cpi_hot_2y_up's stored row keeps the wording frozen before its note was reworded, and the
// board carries library.toml's current one; claims_up_2y_down's board entry carries no note, so its stored one stands.
const NOTES = "http://localhost:3119";
type Note = { id: string; note?: string | null; history?: { note?: string | null } | null };
const entries = notes.library_board[0]!.board.entries as Note[];
const versions = notes.library_versions as Note[];
const entry = (id: string) => entries.find((e) => e.id === id)!;
const version = (id: string) => versions.find((v) => v.id === id)!;

const BOARD_NOTE = stored(entry("cpi_hot_2y_up").note, "library_board cpi_hot_2y_up.note");
const FROZEN_NOTE = stored(version("cpi_hot_2y_up").note, "library_versions cpi_hot_2y_up.note");
const CLAIMS_NOTE = stored(version("claims_up_2y_down").note, "library_versions claims_up_2y_down.note");

async function noA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

// The note is part of the record, which practice mode holds back (principles-practice.spec.ts).
test.beforeEach(async ({ page }) => { await practiceOff(page); });

test("the fixture is the case: two wordings for cpi_hot_2y_up, and no note on claims_up_2y_down's board entry", () => {
  expect(BOARD_NOTE).not.toBe(FROZEN_NOTE);
  expect(stored(version("cpi_hot_2y_up").history?.note, "cpi_hot_2y_up history.note")).toBe(FROZEN_NOTE);
  expect(entry("claims_up_2y_down")).not.toHaveProperty("note");
});

test("direct load: the board's note, never the frozen wording; an entry with none keeps the stored note", async ({ page }) => {
  await page.goto(`${NOTES}/principles?claim=cpi_hot_2y_up`);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("version-note")).toHaveText(BOARD_NOTE);
  await expect(page.locator("body")).not.toContainText(FROZEN_NOTE);
  await expect(panel.getByTestId("surprise-caveat")).toHaveCount(0);
  await noA11yViolations(page);

  await page.goto(`${NOTES}/principles?claim=claims_up_2y_down`);
  await expect(page.getByTestId("detail-panel").getByTestId("version-note")).toHaveText(CLAIMS_NOTE);
});

test("opened by a click on its row (client navigation): the same note", async ({ page }) => {
  await page.goto(`${NOTES}/principles`);
  await page.locator("[data-testid=claim-row][data-claim=cpi_hot_2y_up]").getByRole("link", { name: /^Principle: / }).click();
  await expect(page).toHaveURL(/\/principles\?claim=cpi_hot_2y_up$/);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("version-note")).toHaveText(BOARD_NOTE);
  await expect(page.locator("body")).not.toContainText(FROZEN_NOTE);

  await page.goto(`${NOTES}/principles`);
  await page.locator("[data-testid=claim-row][data-claim=claims_up_2y_down]").getByRole("link", { name: /^Principle: / }).click();
  await expect(page).toHaveURL(/\/principles\?claim=claims_up_2y_down$/);
  await expect(page.getByTestId("detail-panel").getByTestId("version-note")).toHaveText(CLAIMS_NOTE);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
