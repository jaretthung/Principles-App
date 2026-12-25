import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";
import invalid from "../../fixtures/rendered-briefs-invalid.json" with { type: "json" };
import packs from "../../fixtures/briefs.json" with { type: "json" };

// The two sample briefs that must be withheld (analyst/fixtures/rendered-briefs-invalid.json),
// each served on its own port by MCA_WRITTEN_SAMPLE (playwright.config.ts). A withheld brief
// shows none of its prose: the day reads as statistics only, with one notice saying why.
const SERVERS = [
  { because: "render_problems", base: "http://localhost:3103" },
  { because: "validator_errors", base: "http://localhost:3104" },
] as const;

async function expectNoA11yViolations(page: Page) {
  // Let a detail panel finish sliding in: mid-fade, text is measured at part opacity.
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const text = (segs: { text: string }[]) => segs.map((s) => s.text).join("");

for (const { because, base } of SERVERS) {
  test(`a brief withheld for ${because} shows the statistics only, with the notice and none of its prose`, async ({ page }) => {
    const b = invalid.briefs.find((x) => x.withheld_because === because)!;
    const pack = packs.briefs.find((x) => x.date === b.date)!.data_pack;
    await page.goto(`${base}/days/${b.date}`);

    await expect(page.getByTestId("brief-status")).toHaveText("Statistics only");
    const notice = page.getByTestId("brief-withheld");
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText("The written brief for this day was withheld.", { useInnerText: true });
    await expect(notice).toContainText("only the statistics are shown");

    // None of the written brief's parts render, and no card shows written words.
    for (const id of ["brief", "brief-jump", "watch-next", "brief-sources", "written-why", "what-happened"]) {
      await expect(page.getByTestId(id), id).toHaveCount(0);
    }
    const main = page.locator("main");
    const headline = text(b.rendered.headline);
    if (headline.trim()) await expect(main).not.toContainText(headline);
    await expect(main).not.toContainText("[?]");
    // The reason is for the owner's log, not the reader.
    await expect(main).not.toContainText(/validator|renderer|pack_hash/i);

    // The statistics are all there: every card of the pack as a tile. Its one-line cause is a
    // same-day candidate under its label when the pack has one, otherwise the explanation held back.
    const cards = page.locator("article.tile");
    await expect(cards).toHaveCount(pack.cards.length);
    for (const [i, c] of pack.cards.entries()) {
      const line = cards.nth(i).getByTestId("cause-line");
      const hasCandidate = ((c as { cause_candidates?: { items?: unknown[] } }).cause_candidates?.items?.length ?? 0) > 0;
      if (hasCandidate) await expect(line).toHaveAttribute("data-kind", "candidate");
      else await expect(line).toHaveText("Explanation held back");
    }
    // The notice comes first, before the chance panel.
    const first = await page.evaluate(() => {
      const n = document.querySelector('[data-testid="brief-withheld"]')!;
      const chance = document.querySelector("section.chance")!;
      return n.compareDocumentPosition(chance) & Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(first).toBeTruthy();
    // No brief, so no "Story" in the section nav.
    const nav = page.getByRole("navigation", { name: "Sections of this day" });
    await expect(nav.getByRole("link", { name: "Flags" })).toHaveCount(1);
    await expect(nav.getByRole("link", { name: "Story" })).toHaveCount(0);
    await expectNoA11yViolations(page);

    // Opened, each card says its explanation was held back, and shows no written words.
    for (const c of pack.cards) {
      await page.goto(`${base}/days/${b.date}?card=${c.id}`);
      const panel = page.getByTestId("detail-panel");
      await expect(panel.locator('[data-state="held_back"]')).toHaveCount(1);
      await expect(panel.getByTestId("written-why")).toHaveCount(0);
    }
  });
}

// The line alone would say, before the reader has decided, that the card has no explanation: it waits like any other.
test("under the move, that the explanation was held back waits for the reader too, and leads nowhere", async ({ page }) => {
  const date = invalid.briefs[0]!.date;
  const card = packs.briefs.find((x) => x.date === date)!.data_pack.cards
    .find((c) => !(c as { cause_candidates?: { items?: unknown[] } }).cause_candidates?.items?.length)!;
  const { base } = SERVERS.find((s) => s.because === invalid.briefs[0]!.withheld_because)!;
  await page.goto(`${base}/days/${date}?card=${card.id}`);
  const panel = page.getByTestId("detail-panel");
  const line = panel.getByTestId("cause-line");
  await expect(line).toHaveAttribute("data-kind", "none");
  await expect(line).toBeHidden();
  await panel.getByTestId("why-show").click();
  await expect(line).toBeVisible();
  await expect(line).toHaveText("Explanation held back");
  await expect(panel.getByTestId("why-jump")).toHaveCount(0);
});

test("only the day with a withheld brief changes: other days have no written brief to withhold", async ({ page }) => {
  const other = packs.briefs.find((x) => !invalid.briefs.some((b) => b.date === x.date))!;
  await page.goto(`${SERVERS[0].base}/days/${other.date}`);
  await expect(page.getByTestId("brief-withheld")).toHaveCount(0);
  await expect(page.getByTestId("brief")).toHaveCount(0);
  await expect(page.getByTestId("brief-status")).toHaveText("Statistics only, no explanation yet");
});
