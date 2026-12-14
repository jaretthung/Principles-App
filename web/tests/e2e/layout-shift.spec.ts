import { expect, test, type Page } from "@playwright/test";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// Nothing on a day page moves once it has drawn: no layout shift (CLS) while the page loads, on a fast laptop or on
// a slow phone, with practice mode on or off, with Markets today at the top.
//
// Guard first: an error page draws nothing and so never shifts, and once passed for a day page (a server started
// without MCA_DATA_SOURCE=fixtures returns 200 with an h1). So each test asserts the page is a real day page before it
// reads a number.

const SETTINGS = [
  { name: "laptop on fast 4G", viewport: { width: 1440, height: 900 }, latency: 40, down: 9e6, up: 1.5e6, cpu: 1 },
  { name: "phone on slow 4G, 4x slower CPU", viewport: { width: 390, height: 844 }, latency: 150, down: 1.6e6, up: 750e3, cpu: 4 },
  // The narrowest phone: the tiles are rows one under another, the account is at the page's foot.
  { name: "320 phone on slow 4G, 4x slower CPU", viewport: { width: 320, height: 640 }, latency: 150, down: 1.6e6, up: 750e3, cpu: 4 },
] as const;

const withStrip = (date: string) => !!(packs.briefs.find((b) => b.date === date)!.data_pack as { display?: unknown }).display;
/** The no-display sample (MCA_PACK_SAMPLE=no_display, playwright.config.ts): the latest day as every day stored
 * before 2026-12-02 looks: no Markets today, and the key numbers as the compact row under the withheld notice. */
const NO_DISPLAY = "http://localhost:3108";
/** Briefs that name causes (MCA_WRITTEN_SAMPLE=causes, playwright.config.ts), each on its own pack. */
const CAUSES = "http://localhost:3113";
const PAGES = [
  { path: "/", date: packs.briefs[0]!.date, card: false, strip: withStrip(packs.briefs[0]!.date) },
  { path: "/days/2023-12-19", date: "2023-12-19", card: false, strip: withStrip("2023-12-19") },
  { path: "/days/2023-12-19?card=own-way-smh", date: "2023-12-19", card: true, strip: withStrip("2023-12-19") },
  // Badges and marks past the drawn scale.
  { path: "/days/2024-07-16", date: "2024-07-16", card: false, strip: withStrip("2024-07-16") },
  // An older pack: key numbers, no strip.
  { path: `${NO_DISPLAY}/days/2024-12-03`, date: "2024-12-03", card: false, strip: false },
  // Briefs whose story names a cause (MCA_WRITTEN_SAMPLE=causes): with practice on the whole story waits behind one
  // bar, and the older pack's story, shown beside the key numbers, falls back to stacked while it waits.
  { path: `${CAUSES}/days/2023-12-19`, date: "2023-12-19", card: false, strip: true },
  { path: `${CAUSES}/days/2024-12-03`, date: "2024-12-03", card: false, strip: false },
];

async function expectDayPage(page: Page, status: number | undefined, p: (typeof PAGES)[number]) {
  expect(status).toBe(200);
  await expect(page.locator("[data-day]")).toHaveCount(1);
  await expect(page.locator("[data-day]")).toHaveAttribute("data-day", p.date);
  expect(await page.locator("[data-testid=cards] article.tile").count()).toBeGreaterThan(0);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByTestId("detail-panel")).toHaveCount(p.card ? 1 : 0);
  await expect(page.getByTestId("market-strip")).toHaveCount(p.strip ? 1 : 0);
  await expect(page.getByTestId("key-numbers")).toHaveCount(p.strip ? 0 : 1);
}

for (const s of SETTINGS) {
  for (const practice of ["on", "off"] as const) {
    for (const p of PAGES) {
      test(`${p.path}, ${s.name}, practice mode ${practice}: nothing shifts while it loads`, async ({ browser }, info) => {
        test.skip(info.project.name !== "desktop", "one run is enough: the settings here set their own screen and network");
        const context = await browser.newContext({ viewport: s.viewport });
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: s.latency, downloadThroughput: s.down / 8, uploadThroughput: s.up / 8 });
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: s.cpu });
        if (practice === "off") await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
        await page.addInitScript(() => {
          (window as unknown as { cls: number }).cls = 0;
          new PerformanceObserver((list) => {
            for (const e of list.getEntries() as unknown as { hadRecentInput: boolean; value: number }[]) {
              if (!e.hadRecentInput) (window as unknown as { cls: number }).cls += e.value;
            }
          }).observe({ type: "layout-shift", buffered: true });
        });

        const res = await page.goto(p.path, { waitUntil: "networkidle", timeout: 60_000 });
        await expectDayPage(page, res?.status(), p);
        await expect(page.locator("html")).toHaveAttribute("data-live", ""); // the page's code has run, too
        // The run measured the mode it names: on hides the explanations, off does not.
        if (practice === "on") await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
        else await expect(page.locator("html")).not.toHaveAttribute("data-hide-why");
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => (window as unknown as { cls: number }).cls)).toBe(0);
        await context.close();
      });
    }
  }
}

// Without JavaScript, at 320: what the server sends must not move either. The page's own code can't watch for shifts
// here, so the browser's timeline reports them over CDP (PerformanceTimeline), which needs no script in the page.
for (const p of PAGES) {
  test(`${p.path}, 320 phone with JavaScript off: nothing shifts while it loads`, async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop", "one run is enough: the test sets its own screen and network");
    const s = SETTINGS[2];
    const context = await browser.newContext({ viewport: s.viewport, javaScriptEnabled: false });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: s.latency, downloadThroughput: s.down / 8, uploadThroughput: s.up / 8 });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: s.cpu });
    let cls = 0;
    let seen = 0;
    cdp.on("PerformanceTimeline.timelineEventAdded", ({ event }) => {
      const d = event.layoutShiftDetails;
      if (!d) return;
      seen++;
      if (!d.hadRecentInput) cls += d.value;
    });
    await cdp.send("PerformanceTimeline.enable", { eventTypes: ["layout-shift"] });
    const res = await page.goto(p.path, { waitUntil: "networkidle", timeout: 60_000 });
    await expectDayPage(page, res?.status(), p);
    // The page's code did not run: no head script, so practice mode's attribute is not set either.
    await expect(page.locator("html")).not.toHaveAttribute("data-live", "");
    await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
    await page.waitForTimeout(500);
    expect({ cls, seen }).toEqual({ cls: 0, seen: 0 });
    await context.close();
  });
}
