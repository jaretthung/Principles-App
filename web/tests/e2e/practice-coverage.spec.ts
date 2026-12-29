import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { practiceOff } from "./practice";

// Practice mode holds the day's story back with the cards' causes, because the story can name the cause. The causes
// server (MCA_WRITTEN_SAMPLE=causes, playwright.config.ts) serves briefs whose words do (rendered-briefs-causes.json):
//   2023-12-19  brief-draft/5 by the model: the headline, summary, watch_next and the first card's "The move" name
//               the made-up export rules; the events' "why it mattered" says why each release mattered.
//   2024-12-03  brief-draft/4 by the model over a pack with no `display`: the story beside the key numbers.
//   2024-09-24  written by code (no fallback reason), a day with no cards: nothing to practise on.
// The rule: the story opens on its own Show, or once every card of the day is open; a call opens its own card only.

const CAUSES = "http://localhost:3113";
const DAY = `${CAUSES}/days/2023-12-19`;
const CARDS = ["own-way-smh", "volume-cper", "own-way-xlv", "own-way-xlf"];
const CAUSE = "export rules";
const BUNDLE = /\/_next\/static\/.*\.js(\?|$)/;

/** What a reader sees (innerText leaves out what is hidden), not what the markup holds. */
const seen = (page: Page, sel = "main") => page.locator(sel).first().evaluate((e) => (e as HTMLElement).innerText);
const brief = (page: Page) => page.getByTestId("brief");

test("with practice on, the day's story waits: no cause in view, one bar with the count, the region named plainly", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  expect(await seen(page)).not.toContain(CAUSE);

  const region = page.getByRole("region", { name: "The day’s story" });
  await expect(region).toHaveCount(1);
  const bar = brief(page).getByTestId("why-bar");
  await expect(bar).toHaveAttribute("data-bar", "day");
  // Fixtures mode has no account, so no call: the bar promises only Show.
  await expect(bar).toContainText("Practice mode: the day’s story stays hidden until you have shown every card, or choose to show it.");
  await expect(bar.getByTestId("why-left")).toHaveText("4 of 4 cards still to show.");
  for (const id of ["brief-headline", "day-cause", "watch-next", "brief-sources"]) {
    await expect(page.locator(`#${id}, [data-testid=${id}]`).first()).toBeHidden();
  }
  // One bar for the day: the end of the brief waits quietly.
  await expect(page.getByTestId("why-bar").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole("navigation").getByRole("link", { name: "Story" })).toHaveAttribute("href", "#brief");
});

test("the day's own Show opens the whole story and moves focus to its headline", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await brief(page).getByTestId("why-show").click();
  await expect(page.locator("#brief-headline")).toBeFocused();
  await expect(page.locator("#brief-headline")).toContainText(CAUSE);
  for (const id of ["day-cause", "watch-next", "brief-sources"]) await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
});

test("each card opens on its own; the day opens when the last card is opened by Show", async ({ page }) => {
  for (const [i, id] of CARDS.entries()) {
    await page.goto(`${DAY}?card=${id}`);
    await expect(page.locator("html")).toHaveAttribute("data-live", "");
    const panel = page.getByTestId("detail-panel");
    // The panel's "The move": the pack's sentence stands in for the writer's, which can name the cause.
    await expect(panel.getByTestId("what-happened")).toBeHidden();
    await expect(panel.getByTestId("what-happened-pack")).toBeVisible();
    await expect(panel.getByTestId("rarity-pack")).toBeVisible();
    expect(await seen(page, "[data-testid=detail-panel]")).not.toContain(CAUSE);
    await expect(page.getByTestId("why-left").first()).toHaveText(`${CARDS.length - i} of ${CARDS.length} cards still to show.`);

    await panel.getByTestId("why-show").click();
    await expect(panel.getByTestId("what-happened")).toBeVisible();
    await expect(panel.getByTestId("what-happened-pack")).toBeHidden();
    if (id === "own-way-smh") await expect(panel.getByTestId("what-happened")).toContainText(CAUSE);

    const left = CARDS.length - i - 1;
    if (left > 0) {
      await expect(page.locator("[data-day]")).not.toHaveAttribute("data-day-open", "");
      await expect(page.getByTestId("why-left").first()).toHaveText(`${left} of ${CARDS.length} cards still to show.`);
      await expect(page.locator("#brief-headline")).toBeHidden();
    }
  }
  // The last card's Show opened the day, on this page and on the next; focus stays on the card's answer.
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
  await expect(page.locator("#brief-headline")).toBeVisible();
  await expect(page.getByTestId("detail-panel").getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await page.goto(DAY);
  await expect(page.locator("#brief-headline")).toContainText(CAUSE);
  await expect(page.getByTestId("brief-sources")).toBeVisible();
  await expect(brief(page).getByTestId("why-bar")).toBeHidden();
});

// Every reveal is also checked on the client-side path: opened, left, and come back to by a click, not a page load.
// A node that mounts after the page loaded (here the panel's card) is marked when it mounts (RevealMarks).
test("a card shown, left and opened again by its tile shows its own words from its first frame", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await page.locator("#card-own-way-smh a.tile__link").click();
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("what-happened-pack")).toBeVisible();
  await panel.getByTestId("why-show").click();
  await expect(panel.getByTestId("what-happened")).toContainText(CAUSE);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  // The tile is marked as it was.
  await expect(page.locator("#card-own-way-smh")).toHaveAttribute("data-revealed", "");

  // Every frame the browser draws while the panel opens: was its card ever on screen unmarked (the pack's sentence)?
  await page.evaluate(() => {
    const w = window as unknown as { unmarked: number; frames: number };
    w.unmarked = 0;
    w.frames = 0;
    const tick = () => {
      const a = document.querySelector("[data-testid=detail-panel] article[data-card-id]");
      if (a) { w.frames++; if (!a.hasAttribute("data-revealed")) w.unmarked++; }
      if (w.frames < 30) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.locator("#card-own-way-smh a.tile__link").click();
  await expect(page).toHaveURL(/\?card=own-way-smh$/);
  await expect(panel.locator("article[data-card-id]")).toHaveAttribute("data-revealed", "");
  await expect.poll(() => page.evaluate(() => (window as unknown as { frames: number }).frames)).toBe(30);
  expect(await page.evaluate(() => (window as unknown as { unmarked: number }).unmarked)).toBe(0);
  await expect(panel.getByTestId("what-happened")).toBeVisible();
  await expect(panel.getByTestId("what-happened")).toContainText(CAUSE);
  await expect(panel.getByTestId("what-happened-pack")).toBeHidden();
  await expect(panel.getByTestId("rarity-pack")).toBeHidden();
  await expect(panel.getByTestId("why-bar")).toBeHidden();
  // A card not shown, opened by its tile on the same visit, still holds back.
  await page.keyboard.press("Escape");
  await page.locator("#card-volume-cper a.tile__link").click();
  await expect(panel.getByTestId("what-happened-pack")).toBeVisible();
  await expect(panel.getByTestId("what-happened")).toBeHidden();
  await expect(panel.locator("article[data-card-id]")).not.toHaveAttribute("data-revealed", "");
});

test("the day's story shown, then come back to from another day by a click, is still open", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await brief(page).getByTestId("why-show").click();
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
  // Away to the list of days and back, by links: no page load, so only the page's code can mark the day.
  // The list has no gate, so nothing marks the page's code as running: wait for the page to settle.
  await page.goto(`${CAUSES}/days`, { waitUntil: "networkidle" });
  await page.locator('a[href="/days/2024-12-03"]').first().click();
  await expect(page).toHaveURL(/\/days\/2024-12-03$/);
  await expect(page.locator("[data-day]")).not.toHaveAttribute("data-day-open", "");
  await expect(page.locator("#brief-headline")).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
  await page.locator('a[href="/days/2023-12-19"]').first().click();
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
  await expect(page.locator("#brief-headline")).toContainText(CAUSE);
  await expect(page.getByTestId("brief-sources")).toBeVisible();
});

test("the event panel holds why it mattered and the chain back with the day, its own facts in view", async ({ page }) => {
  await page.goto(`${DAY}?event=cpi-2026-02-25`);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  const panel = page.getByTestId("event-detail");
  await expect(panel.getByTestId("event-what-happened")).toBeVisible();
  await expect(panel.getByTestId("event-why")).toBeHidden();
  await expect(panel.getByTestId("event-chain")).toBeHidden();
  const bar = panel.getByTestId("why-bar");
  await expect(bar).toHaveAttribute("data-bar", "event");
  await expect(bar).toContainText("Practice mode: why it mattered, and how this day’s moves fit its usual chain, stay hidden with the day’s story until you have shown every card, or choose to show it.");
  await expect(bar.getByTestId("why-left")).toHaveText("4 of 4 cards still to show.");

  await bar.getByTestId("why-show").click();
  await expect(panel.getByTestId("event-why")).toBeVisible();
  await expect(panel.getByTestId("event-chain")).toBeVisible();
  await expect(page.locator("#event-news")).toBeFocused();
  // It is the day's key: the story under the panel opened with it.
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
});

test("with practice off, everything shows as before", async ({ page }) => {
  await practiceOff(page);
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await expect(page.locator("#brief-headline")).toContainText(CAUSE);
  for (const id of ["day-cause", "watch-next", "brief-sources"]) await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId("why-bar").filter({ visible: true })).toHaveCount(0);
  await page.goto(`${DAY}?card=own-way-smh`);
  await expect(page.getByTestId("detail-panel").getByTestId("what-happened")).toContainText(CAUSE);
  await expect(page.getByTestId("detail-panel").getByTestId("what-happened-pack")).toBeHidden();
});

test.describe("with only the head script (the page's code never arrives)", () => {
  test.beforeEach(async ({ page }) => { await page.route(BUNDLE, (r) => r.abort()); });

  test("a day whose cards were all opened before opens its story", async ({ page }) => {
    await page.addInitScript((ids) => localStorage.setItem("mca.revealed", JSON.stringify({ "2023-12-19": ids })), CARDS);
    await page.goto(DAY);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day-open", "");
    await expect(page.locator("#brief-headline")).toBeVisible();
    await expect(page.getByTestId("brief-sources")).toBeVisible();
  });

  test("one card short, the story waits and the count says so; the day's Show still opens it", async ({ page }) => {
    await page.addInitScript((ids) => localStorage.setItem("mca.revealed", JSON.stringify({ "2023-12-19": ids })), CARDS.slice(1));
    await page.goto(DAY);
    await expect(page.locator("#brief-headline")).toBeHidden();
    await expect(brief(page).getByTestId("why-left")).toHaveText("1 of 4 cards still to show.");
    await brief(page).getByTestId("why-show").click();
    await expect(page.locator("#brief-headline")).toBeVisible();
    await expect(page.locator("#brief-headline")).toBeFocused();
    await expect(page.getByTestId("brief-sources")).toBeVisible();
  });
});

test.describe("the story beside the key numbers (a pack with no display)", () => {
  const ND = `${CAUSES}/days/2024-12-03`;
  const display = (page: Page) => page.getByTestId("day-top").evaluate((e) => getComputedStyle(e).display);

  test("practice off: the shown brief, with the key numbers beside it on a wide screen", async ({ page }, info) => {
    await practiceOff(page);
    await page.goto(ND);
    await expect(page.locator("html")).toHaveAttribute("data-live", "");
    await expect(page.getByTestId("market-strip")).toHaveCount(0);
    await expect(page.getByTestId("brief-withheld")).toHaveCount(0);
    await expect(page.locator("#brief-headline")).toContainText(CAUSE);
    await expect(page.getByTestId("key-numbers")).toBeVisible();
    const wide = (info.project.use.viewport?.width ?? 0) >= 992;
    expect(await display(page)).toBe(wide ? "grid" : "block");
    if (wide) {
      const [b, k] = await Promise.all([page.getByTestId("brief").boundingBox(), page.getByTestId("key-numbers").boundingBox()]);
      expect(k!.x).toBeGreaterThan(b!.x + b!.width - 1);
    }
  });

  test("practice on: while the story waits the numbers go back to their strip, and return beside it once shown", async ({ page }, info) => {
    await page.goto(ND);
    await expect(page.locator("html")).toHaveAttribute("data-live", "");
    expect(await seen(page)).not.toContain(CAUSE);
    expect(await display(page)).toBe("block");
    const [b, k] = await Promise.all([page.getByTestId("brief").boundingBox(), page.getByTestId("key-numbers").boundingBox()]);
    expect(k!.y).toBeGreaterThanOrEqual(b!.y + b!.height);
    await brief(page).getByTestId("why-show").click();
    await expect(page.locator("#brief-headline")).toBeVisible();
    expect(await display(page)).toBe((info.project.use.viewport?.width ?? 0) >= 992 ? "grid" : "block");
  });
});

test("a code-written day with no cards holds nothing back, and says nothing about who wrote it", async ({ page }) => {
  // No gate and no card, so nothing marks the page's code as running (data-live): wait for the page to settle.
  await page.goto(`${CAUSES}/days/2024-09-24`, { waitUntil: "networkidle" });
  await expect(page.locator("#brief-headline")).toBeVisible();
  await expect(page.locator("#brief-headline")).toContainText("0 checks flagged");
  await expect(page.locator(".why-gate")).toHaveCount(0);
  await expect(page.locator("[data-day]")).not.toHaveAttribute("data-day-cards");
  await expect(page.getByTestId("written-by-code")).toHaveCount(0);
  await expect(page.getByTestId("practice-on")).toHaveCount(0);
  await expect(page.getByTestId("watch-next")).toBeVisible();
});

for (const [name, path] of [
  ["the gated day", "/days/2023-12-19"],
  ["the gated event panel", "/days/2023-12-19?event=cpi-2026-02-25"],
  ["the gated card panel", "/days/2023-12-19?card=own-way-smh"],
  ["the story beside the key numbers, gated", "/days/2024-12-03"],
  ["the code-written day with no cards", "/days/2024-09-24"],
] as const) {
  test(`axe: ${name}, practice on`, async ({ page }) => {
    await page.goto(`${CAUSES}${path}`, { waitUntil: "networkidle" });
    // A day with no cards has no gate, so nothing marks the page's code as running.
    if (!path.endsWith("2024-09-24")) await expect(page.locator("html")).toHaveAttribute("data-live", "");
    const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });
}
