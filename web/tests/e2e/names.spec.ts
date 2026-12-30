import { expect, test } from "@playwright/test";
import { largeText } from "./card-bar";
import { codeHolds, wordsHold } from "./settled";

// The names beside the tickers (lib/names.ts), on the real day (3122, playwright.config.ts). In the default projects, so
// at 1280 and at 320.

const DAY = "http://localhost:3122/days/2026-11-24";

test("the names file stays on the server: the page and its scripts hold the names they print and no others", async ({ page }) => {
  const sent: Promise<string>[] = [];
  page.on("response", (r) => {
    if (["document", "script", "fetch"].includes(r.request().resourceType())) sent.push(r.text().catch(() => ""));
  });
  await page.goto(`${DAY}?card=size-txn`, { waitUntil: "networkidle" });
  const all = (await Promise.all(sent)).join("\n");
  expect(sent.length).toBeGreaterThan(3);
  expect(all).toContain("Texas Instruments");
  // Two rows of the file that this day has no word on, and the file's own note.
  for (const never of ["Zoetis", "Genuine Parts Company", "mca.names_file"]) expect(all).not.toContain(never);
});

test("a name wraps where it is long, and pushes nothing wider than the screen; a card tells an event whole", async ({ page }) => {
  for (const url of [DAY, `${DAY}?card=size-txn`, `${DAY}?card=own-way-xlv`, `${DAY}?ref=drivers`, `${DAY}?ref=movers`]) {
    await page.goto(url);
    await expect(page.locator("html")).toHaveAttribute("data-live", "");
    const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("dialog.detail, .tile")]
      .filter((e) => e.scrollWidth > e.clientWidth).map((e) => `${e.tagName}.${e.className}`));
    expect(wide, url).toEqual([]);
  }

  // What the line must not lose at the smallest: an event's time of day. It is whole on a tile and under the move. No served
  // day has a move there, so the same line without its mark stands for one (which items have it: happened-and-moved.test.tsx).
  await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0")); // the line is part of the why, which practice mode holds back
  await page.setViewportSize({ width: 320, height: 720 });
  for (const [where, url] of [[".tile", DAY], ["dialog.detail:modal", `${DAY}?card=size-txn`]] as const) {
    await page.goto(url);
    const line = page.locator(`${where} [data-testid="cause-line"][data-kind="candidate"]`);
    // As drawn, not as written: a box can drop the space after the label.
    await expect(line).toHaveText("Same-day candidate, not confirmed: ADI earnings (Q4 2026), before the open on Nov 24", { useInnerText: true });
    await codeHolds(line);
    const cut = () => line.evaluate((e) => {
      const over = () => e.scrollHeight > e.clientHeight + 1, event = over();
      e.removeAttribute("data-event");
      const move = over();
      e.setAttribute("data-event", "");
      return { event, move };
    });
    // A tile has two lines for a move, an open card three: at the ordinary size the card holds both of these in its three.
    const tile = where === ".tile";
    expect((await cut()).event, `${where}: a company's results`).toBe(false);
    if (tile) expect((await cut()).move, `${where}: a move that long`).toBe(true);
    // The longest a stored day has: a release, in the page's own words for it.
    const words = "Industrial Production and Capacity Utilization, 09:15 New York time on Dec 3";
    const said = await line.evaluate((e, w) => { (e.lastChild as Text).data = w; return e.textContent; }, words);
    expect(said).toContain(words);
    expect((await cut()).event, `${where}: a release`).toBe(false);
    const small = await line.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    await largeText(page, 200);
    await expect.poll(() => line.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeCloseTo(2 * small, 1);
    expect(await cut(), `${where}: a release at 200%`).toEqual({ event: false, move: true });
    await wordsHold(line, said);
  }
});
