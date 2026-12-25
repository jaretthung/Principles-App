import { expect, test } from "@playwright/test";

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

test("a name wraps where it is long, and pushes nothing wider than the screen", async ({ page }) => {
  for (const url of [DAY, `${DAY}?card=size-txn`, `${DAY}?card=own-way-xlv`, `${DAY}?ref=drivers`, `${DAY}?ref=movers`]) {
    await page.goto(url);
    await expect(page.locator("html")).toHaveAttribute("data-live", "");
    const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("dialog.detail, .tile")]
      .filter((e) => e.scrollWidth > e.clientWidth).map((e) => `${e.tagName}.${e.className}`));
    expect(wide, url).toEqual([]);
  }
});
