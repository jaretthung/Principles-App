import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { MOCK, accessToken, auth, clickReads, readDelay, reads, signIn, track, type Read } from "./live-reads";
import { practiceOff } from "./practice";
import { codeHolds } from "./settled";
import { withCleanup } from "./steps";

// Unit 8b: the day view (Latest day at / and a day at /days/<date>) starts its reads of the board's drivers, the day list
// and the library together once the brief is in, instead of one after another (components/DayView.tsx). The reads
// themselves must not change: the same requests, the same number, under the same conditions; my_access still first.
// Only the number of round trips drops. The lists below are those the page made before the change (recorded on
// 78f1da0 with this spec, READ_ORDER_RECORD set), and the trip counts before are in each case's comment.
// Since then one read of them has changed: the day list, read whole for the dates before and after the day, is now two
// reads side by side, each of one row and its date alone (lib/briefs.ts neighbours): one read more, no trip more.

const DELAY = 100;
// A trip: reads whose starts fall within half the delay of the previous read's start. Reads made one after another
// start at least DELAY apart; reads started together start within a few ms of each other. So a slow runner can only
// stretch a trip's reads further apart within their window, never merge two trips.
const WINDOW = DELAY / 2;

const TODAY = '.site-nav a[href="/"]';
const DAY_TOP = '[data-testid="day-top"]';
const dayLink = (date: string) => `a.day-link[href="/days/${date}"]`;

const key = (r: Read) => `${r.method} ${r.path}${decodeURIComponent(r.query)}`;
function trips(rs: Read[]): string[][] {
  const out: string[][] = [];
  let last = -Infinity;
  for (const r of [...rs].sort((a, b) => a.at - b.at)) {
    if (r.at - last > WINDOW) out.push([]);
    out[out.length - 1]!.push(key(r));
    last = r.at;
  }
  return out;
}

async function scenario(page: Page, token: string, name: "newer-fails" | "older-fails" | "no-strip" | "none") {
  expect((await page.request.post(`${MOCK}/mock/brief-scenario?name=${name}`, auth(token))).status()).toBe(204);
}

/** The reads one click made, from a settled view of `from` (live-reads clickReads: up to the end of its response). */
async function clickReadsFrom(page: Page, token: string, from: string, link: string, content: string): Promise<Read[]> {
  await page.goto(from);
  return clickReads(page, token, link, content);
}

/** With READ_ORDER_RECORD set (a directory), what a case saw, one file per case: how the lists below were taken. */
function note(name: string, seen: unknown) {
  const dir = process.env.READ_ORDER_RECORD;
  if (dir) writeFileSync(`${dir}/${name.replace(/\W+/g, "-")}.json`, JSON.stringify(seen, null, 2));
}

// What each view reads, as method, path and decoded query.
const MY_ACCESS = "POST rpc/my_access";
const NEWEST = "GET briefs?select=date&order=date.desc&limit=1";
const BRIEF = (d: string) => `GET briefs?select=date,status,pack_hash,data_pack,rendered,validator&date=eq.${d}`;
const TEASER = "GET morning_briefs?select=date,status,version:render->>version,opener:render->opener,written_by:render->>written_by&status=eq.ok&order=date.desc&limit=1";
const HASHES = "GET briefs?select=date,pack_hash&order=date.desc&limit=10";
// The boards are read for the last ten days' (date, pack hash) pairs: here every stored brief's, newest first.
const stored = (JSON.parse(readFileSync(new URL("../../fixtures/briefs.json", import.meta.url), "utf8")).briefs as { date: string; pack_hash: string }[])
  .slice().sort((a, b) => b.date.localeCompare(a.date));
const PAIRS = `or=(${stored.map((b) => `and(date.eq.${b.date},pack_hash.eq."${b.pack_hash}")`).join(",")})`;
const board = (table: string) => `GET ${table}?select=date,pack_hash,version,board,computed_at&${PAIRS}&order=date.desc&limit=1`;
const INDUSTRY_BOARD = board("industry_board");
const LIBRARY_BOARD = board("library_board");
const BESIDE = (d: string) => [`GET briefs?select=date&date=gt.${d}&order=date.asc&limit=1`, `GET briefs?select=date&date=lt.${d}&order=date.desc&limit=1`];
const VERSIONS = "GET library_versions?select=id,version,kind,theme,target_label,statement,fails_when,chain,display,spec_text,units,regimes,added,note,history,history_error,superseded_by,test_spec&superseded_by=is.null&order=id.asc,version.asc";

type Case = { name: string; from: string; link: string; scenario?: "no-strip"; reads: string[]; tripsBefore: number; tripsAfter: number };
const CASES: Case[] = [
  // Before: my_access | newest | brief | teaser, hashes | industry board | list | versions | library board: 8 trips.
  { name: "Latest day", from: "/morning", link: TODAY, reads: [MY_ACCESS, NEWEST, BRIEF("2024-12-03"), TEASER, HASHES, INDUSTRY_BOARD, ...BESIDE("2024-12-03"), VERSIONS, LIBRARY_BOARD], tripsBefore: 8, tripsAfter: 5 },
  // Before: my_access | brief | hashes | industry board | list | versions | library board: 7 trips.
  { name: "a day with a release", from: "/days", link: dayLink("2024-12-03"), reads: [MY_ACCESS, BRIEF("2024-12-03"), HASHES, INDUSTRY_BOARD, ...BESIDE("2024-12-03"), VERSIONS, LIBRARY_BOARD], tripsBefore: 7, tripsAfter: 4 },
  // No release, so no library read: my_access | brief | hashes | industry board | list: 5 trips.
  { name: "a day with no release", from: "/days", link: dayLink("2024-10-11"), reads: [MY_ACCESS, BRIEF("2024-10-11"), HASHES, INDUSTRY_BOARD, ...BESIDE("2024-10-11")], tripsBefore: 5, tripsAfter: 4 },
  // No strip, so no drivers read; the library reads the hashes itself: my_access | brief | list | versions | hashes |
  // library board: 6 trips.
  { name: "a day with no strip", from: "/days", link: dayLink("2024-12-03"), scenario: "no-strip", reads: [MY_ACCESS, BRIEF("2024-12-03"), ...BESIDE("2024-12-03"), VERSIONS, HASHES, LIBRARY_BOARD], tripsBefore: 6, tripsAfter: 5 },
];

test.describe("the day view's reads (unit 8b)", () => {
  test.describe.configure({ timeout: 90_000 });

  for (const c of CASES) {
    test(`${c.name}: its reads and no other, my_access first, in ${c.tripsAfter} trips`, async ({ page }) => {
      await signIn(page, "/morning");
      const token = await accessToken(page);
      if (c.scenario) await scenario(page, token, c.scenario);
      await readDelay(page, token, DELAY);
      await withCleanup(async () => {
        const r = await clickReadsFrom(page, token, c.from, c.link, DAY_TOP);
        const t = trips(r);
        note(c.name, { reads: r.map(key), trips: t });
        expect(r.map(key).sort(), "its reads and no other").toEqual([...c.reads].sort());
        expect(t[0], "my_access alone in the first trip, before any data read").toEqual([MY_ACCESS]);
        expect(t.length, `trips: ${JSON.stringify(t)}`).toBe(c.tripsAfter);
      }, async () => {
        await readDelay(page, token, 0);
        if (c.scenario) await scenario(page, token, "none");
      });
    });
  }

  test("a card pressed on a page scrolled through: no panel was fetched ahead, and its own reads run beside the day's, in 4 trips", async ({ page }) => {
    // Practice mode holds some of these links back, and held back they have no place on the page: so it is off here. No
    // second look with it on: it is a style over the same page, so the links drawn then are some of these.
    await practiceOff(page);
    await signIn(page, "/morning");
    const token = await accessToken(page);
    const day = "/days/2024-12-03";
    const ahead: string[] = [], menu: string[] = [];
    page.on("request", (q) => {
      const u = new URL(q.url());
      if (u.pathname === day && /[?&](card|event|ref)=/.test(u.search)) ahead.push(u.search);
      if (u.pathname === "/industries") menu.push(u.search);
    });
    await page.goto(day);
    // Links are fetched ahead by the page's code, as they come into view: so not before it is there, and then all.
    const panels = page.locator("a[data-panel-link]");
    await codeHolds(panels.first());
    // A link inside a closed fold can't come into view: every fold is opened first, and each link is seen on the screen.
    await page.evaluate(() => { for (const fold of document.querySelectorAll("details")) fold.open = true; });
    for (const link of await panels.all()) {
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport();
    }
    await track(page, token).quiet();
    expect(menu.length, "the site's menu is fetched ahead, so links in view are").toBeGreaterThan(0);
    expect(ahead, "asked for before any press").toEqual([]);

    await readDelay(page, token, DELAY);
    await withCleanup(async () => {
      const r = await clickReads(page, token, 'a.tile__link[href$="?card=own-way-hd"]', "dialog.detail:modal");
      const t = trips(r);
      note("card", { reads: r.map(key), trips: t });
      const ofDay = [MY_ACCESS, BRIEF("2024-12-03"), HASHES, INDUSTRY_BOARD, ...BESIDE("2024-12-03"), VERSIONS, LIBRARY_BOARD];
      expect(r.map(key).filter((k) => ofDay.includes(k)).sort(), "the day's own reads").toEqual([...ofDay].sort());
      // The stock's other days, the research on its past cases, and its later timing: once each.
      const own = r.filter((x) => !ofDay.includes(key(x)));
      expect(own.map((x) => x.path).sort(), "the card's own reads").toEqual(["brief_retimes", "briefs", "case_studies"]);
      expect(t[2], "all three with the days either side").toEqual(expect.arrayContaining([...own.map(key), ...BESIDE("2024-12-03")]));
      // Before unit R: my_access | brief | hashes, list, versions, other days | boards | past cases | later timing.
      expect(t.length, `trips: ${JSON.stringify(t)}`).toBe(4);
    }, () => readDelay(page, token, 0));
  });

  test("the day before or the day after can't be read: the same error page for either, and the two library reads more", async ({ page }) => {
    await signIn(page, "/morning");
    const token = await accessToken(page);
    const tr = track(page, token);
    await readDelay(page, token, DELAY);
    await withCleanup(async () => {
      for (const fails of ["newer-fails", "older-fails"] as const) {
        await scenario(page, token, fails);
        await tr.quiet();
        const n = (await reads(page, token)).length;
        const doc = await page.goto("/");
        const status = doc!.status();
        const text = (await page.locator("body").innerText()).trim();
        await tr.quiet();
        const r = (await reads(page, token)).slice(n);
        note(fails, { status, text, reads: r.map(key), trips: trips(r) });
        // Next's own error page, as before; only its error digest differs from one failure to the next.
        expect(status, fails).toBe(500);
        expect(text, fails).toMatch(/^This page couldn.t load\n\nA server error occurred\. Reload to try again\.\n\nReload\n\nERROR \d+$/);
        // The reads up to the failing one, then the error page's own render of the layout and the title. The library's
        // two reads, started beside it, run to the end whether or not the page has failed: the stand-in fails one read
        // only, so on this day (it has a release) they are always both there, once the page has settled.
        expect(r.map(key).sort(), fails).toEqual([
          MY_ACCESS, NEWEST, BRIEF("2024-12-03"), TEASER, HASHES, INDUSTRY_BOARD, ...BESIDE("2024-12-03"),
          MY_ACCESS, NEWEST, BRIEF("2024-12-03"), VERSIONS, LIBRARY_BOARD].sort());
      }
    }, async () => {
      await readDelay(page, token, 0);
      await scenario(page, token, "none");
    });
  });
});
