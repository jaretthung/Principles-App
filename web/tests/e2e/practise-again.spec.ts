import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { landsBelowMenu } from "./below-menu";
import { holdScripts } from "./hold-scripts";
import { settled } from "./settled";

// "Practise this card again" (components/PractiseAgain.tsx): a card goes back to before it was opened, in this browser,
// with nothing left of the last try. Where the sheet then stands is card-bar.spec.ts, in both engines.
const DAY = "/days/2023-12-19", ID = "own-way-smh", CARD = `${DAY}?card=${ID}`;
const panel = (page: Page) => page.getByTestId("detail-panel");
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Why do you think it moved?" });
const again = (page: Page) => panel(page).getByRole("button", { name: "Practise this card again" });
const stored = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem("mca.revealed") ?? "{}") as Record<string, string[]>)["2023-12-19"] ?? []);
const cardsOf = (page: Page) => page.locator("[data-day]").evaluate((d) => JSON.parse(d.getAttribute("data-day-cards")!) as string[]);

async function open(page: Page, url = CARD) {
  await page.goto(url);
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await settled(page);
}
async function expectHidden(page: Page) {
  await expect(panel(page).getByTestId("card-why")).toBeHidden();
  await expect(panel(page).getByTestId("card-answer")).toBeHidden();
  await expect(panel(page).getByTestId("what-happened")).toBeHidden(); // the writer's words can name the cause
  await expect(panel(page).getByTestId("why-gate-more").locator(".why-gate__body")).toBeHidden();
  await expect(panel(page).getByTestId("why-bar")).toBeVisible();
  await expect(box(page)).toHaveValue("");
}

test("the card goes back to hidden, with an empty box and the reader at its heading; it can be opened again", async ({ page }) => {
  await open(page);
  await expect(again(page)).toBeHidden();
  await box(page).fill("Chip rules");
  await panel(page).getByTestId("why-show").click();
  await expect(again(page)).toHaveAccessibleDescription("Hides this explanation again and clears what you wrote.");
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
  const sent: string[] = [];
  page.on("request", (r) => sent.push(r.method()));
  await again(page).click();
  await expectHidden(page);
  await expect(panel(page).locator("#panel-title")).toBeFocused();
  expect(await stored(page)).toEqual([]);
  expect(sent.filter((m) => m !== "GET")).toEqual([]);
  await panel(page).getByTestId("why-show").click();
  await expect(panel(page).getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await expect(panel(page).getByTestId("what-you-wrote")).toHaveCount(0);
  await expect(again(page)).toHaveAccessibleDescription("Hides this explanation again.");
});

test("a card opened on an earlier visit closes too, its tile with it, and stays closed on the next", async ({ page }) => {
  await open(page);
  await panel(page).getByTestId("why-show").click();
  await expect(panel(page).getByTestId("card-why")).toBeVisible();
  await page.reload(); // now the head script opens it
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await again(page).click();
  await expectHidden(page);
  await panel(page).getByTestId("detail-close").click();
  await expect(panel(page)).toHaveCount(0);
  const tile = page.locator(`article.tile[data-card-id="${ID}"]`);
  await expect(tile.getByTestId("cause-line")).toBeHidden();
  await expect(tile.getByTestId("card-takeaway-pack")).toBeVisible();
  await open(page);
  await expectHidden(page);
});

test("a day's story open only because every card was closes with the card, on this visit and after a reload", async ({ page }) => {
  await page.goto(DAY);
  const cards = await cardsOf(page);
  await page.evaluate((ids) => localStorage.setItem("mca.revealed", JSON.stringify({ "2023-12-19": ids })), cards);
  await open(page);
  const story = page.getByTestId("day-cause");
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
  await expect(again(page)).toHaveAccessibleDescription("Hides this explanation again.");
  await again(page).click();
  await expectHidden(page);
  await expect(page.locator("[data-day]")).not.toHaveAttribute("data-day-open", "");
  await panel(page).getByTestId("detail-close").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(story).toBeHidden();
  await expect(page.getByTestId("why-left").first()).toContainText(`1 of ${cards.length} cards still`);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await expect(story).toBeHidden();
});

test("a day's story the reader showed stays open, and the button says so before it is pressed", async ({ page }) => {
  await page.goto(DAY);
  await page.evaluate((id) => localStorage.setItem("mca.revealed", JSON.stringify({ "2023-12-19": ["day", id] })), ID);
  await open(page);
  await expect(again(page)).toHaveAccessibleDescription("Hides this explanation again. The day’s story stays open, and it may name the cause.");
  await again(page).click();
  await expectHidden(page);
  expect(await stored(page)).toEqual(["day"]);
  await panel(page).getByTestId("detail-close").click();
  await expect(page.getByTestId("day-cause")).toBeVisible();
});

test("there is no button with practice mode off, nor before the page's code can answer it, and its place is kept", async ({ page }) => {
  await page.goto(DAY);
  await page.evaluate((id) => localStorage.setItem("mca.revealed", JSON.stringify({ "2023-12-19": [id] })), ID);
  const release = await holdScripts(page);
  await page.goto(CARD, { waitUntil: "commit" });
  await expect(panel(page).getByTestId("card-why")).toBeVisible();
  await expect(again(page)).toHaveCount(0); // out of the accessibility tree
  const height = () => panel(page).getByTestId("why-again").evaluate((e) => (e as HTMLElement).offsetHeight);
  const before = await height();
  expect(before).toBeGreaterThan(24);
  await release();
  await expect(again(page)).toBeVisible();
  expect(await height()).toBe(before);
  await panel(page).getByTestId("practice-switch").click();
  await expect(again(page)).toHaveCount(0);
  await expect(panel(page).getByTestId("card-why")).toBeVisible();
});

test("in a browser that keeps nothing it works for as long as the page is open", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } }));
  await open(page);
  await panel(page).getByTestId("why-show").click();
  await again(page).click();
  await expectHidden(page);
});

test("the last card of the day says so and leads to what drove it; nothing says causes are hidden once none is", async ({ page }) => {
  await page.goto(DAY);
  const cards = await cardsOf(page);
  await page.evaluate((ids) => localStorage.setItem("mca.revealed", JSON.stringify({ "2023-12-19": ids })), cards.filter((c) => c !== ID));
  await page.reload();
  const line = page.getByTestId("practice-on"), last = panel(page).getByTestId("last-card"), story = page.getByRole("heading", { level: 3, name: "What drove the day" });
  await expect(line).toBeVisible();
  await page.locator(`article.tile[data-card-id="${ID}"] a.tile__link`).click();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(last).toHaveCount(0); // one card is still to open
  await panel(page).getByTestId("why-show").click();
  await expect(last).toHaveText("Every card of this day is open. Next: What drove the day");
  await expect(line).toBeHidden();
  await again(page).click();
  await expect(last).toHaveCount(0);
  await expect(line).toBeVisible();
  await panel(page).getByTestId("why-show").click();
  await settled(page);
  expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations.map((v) => v.id)).toEqual([]);
  await last.getByRole("link", { name: "What drove the day" }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${DAY}$`));
  await expect(story).toBeFocused();
  await landsBelowMenu(story);
  // As after Close: the card is not behind the day, and one more card closes to its own tile again.
  await page.locator(`article.tile[data-card-id="${ID}"] a.tile__link`).click();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await panel(page).getByTestId("detail-close").click();
  await expect(page.locator(`article.tile[data-card-id="${ID}"] a.tile__link`)).toBeFocused();
});

// Beside the day's story: the way on once every card of the day is open. The fixture days, newest first: 2024-12-03,
// 10-11, 07-16, 05-07 and 2023-12-19, the oldest.
const DAYS = [
  { day: "2024-05-07", kind: "a quiet day", cards: "Go to this day’s rarest moves", stays: false, earlier: "Earlier day: Tuesday, December 19, 2023" },
  { day: "2024-10-11", kind: "a day with flagged events", cards: "Go to the flagged events", stays: true, earlier: "Earlier day: Tuesday, July 16, 2024" },
  { day: "2023-12-19", kind: "the oldest day", cards: "Go to the flagged events", stays: true, earlier: null },
] as const;
for (const d of DAYS) {
  test(`${d.kind}: the story leads on to the day before once every card is open, and not until then`, async ({ page }) => {
    await page.goto(`/days/${d.day}`);
    const jump = page.getByTestId("brief-jump"), links = jump.getByRole("link");
    await expect(links).toHaveText([d.cards]);
    const ids = await cardsOf(page);
    expect(ids.length).toBeGreaterThan(1);
    const read = (open: string[]) => page.evaluate(([day, o]) => localStorage.setItem("mca.revealed", JSON.stringify({ [day as string]: o })), [d.day, open] as const);
    await read(ids.slice(1)); // one is still to open
    await page.reload();
    await expect(page.locator(`article.tile[data-card-id="${ids[1]}"]`)).toHaveAttribute("data-revealed", "");
    await expect(links).toHaveText([d.cards]);
    await read(ids);
    await page.reload();
    await expect(page.locator(`article.tile[data-card-id="${ids[0]}"]`)).toHaveAttribute("data-revealed", "");
    await expect(links).toHaveText(d.earlier === null ? [d.cards] : d.stays ? [d.cards, d.earlier] : [d.earlier]);
    // It says where it leads, never how the reader did.
    await expect(jump).not.toContainText(/done|finished|every card|\d+ of \d+/i);
    expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations.map((v) => v.id)).toEqual([]);
    if (d.earlier === null) return;
    await links.last().click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(d.earlier.replace("Earlier day: ", ""));
  });
}
