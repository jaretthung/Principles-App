import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { MOCK, accessToken, auth, readDelay, reads, signIn, track, type Read } from "./live-reads";
import { STEP_MS, withCleanup, within } from "./steps";

// Unit 8b: the day view (Today at / and a day at /days/<date>) starts its reads of the board's drivers, the day list
// and the library together once the brief is in, instead of one after another (components/DayView.tsx). The reads
// themselves must not change: the same requests, the same number, under the same conditions; my_access still first.
// Only the number of round trips drops. The lists below are those the page made before the change (recorded on
// 78f1da0 with this spec, READ_ORDER_RECORD set), and the trip counts before are in each case's comment.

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

async function scenario(page: Page, token: string, name: "list-fails" | "no-strip" | "none") {
  expect((await page.request.post(`${MOCK}/mock/brief-scenario?name=${name}`, auth(token))).status()).toBe(204);
}

/** The reads one click made: from the click until its own (not a prefetch's) server response has finished. */
async function clickReads(page: Page, token: string, from: string, link: string, content: string): Promise<Read[]> {
  const tr = track(page, token);
  await page.goto(from);
  await tr.quiet();
  const n = (await reads(page, token)).length;
  const click = Date.now();
  const rsc = page.waitForRequest((q) => new URL(q.url()).searchParams.has("_rsc") && !("next-router-prefetch" in q.headers()));
  await page.locator(link).click();
  const req = await within(rsc, STEP_MS, `the click on ${link}: its server request`);
  const res = await within(req.response(), STEP_MS, `the click on ${link}: its server response`);
  await within(res!.finished(), STEP_MS, `the click on ${link}: the end of its server response`);
  const end = Date.now(); // the click's render has done its reads; the new page's own prefetches come after
  await expect(page.locator(content).first()).toBeVisible();
  await tr.quiet();
  const r = (await reads(page, token)).slice(n);
  expect(r.length, "no read before the click").toBe(r.filter((x) => x.at >= click).length);
  return r.filter((x) => x.at <= end);
}

/** With READ_ORDER_RECORD set (a directory), what a case saw, one file per case: how the lists below were taken. */
function note(name: string, seen: unknown) {
  const dir = process.env.READ_ORDER_RECORD;
  if (dir) writeFileSync(`${dir}/${name.replace(/\W+/g, "-")}.json`, JSON.stringify(seen, null, 2));
}

// What each view read before unit 8b (78f1da0), as method, path and decoded query.
const MY_ACCESS = "POST rpc/my_access";
const NEWEST = "GET briefs?select=date&order=date.desc&limit=1";
const BRIEF = (d: string) => `GET briefs?select=date,status,pack_hash,data_pack,rendered,validator&date=eq.${d}`;
const TEASER = "GET morning_briefs?select=date,status,version:render->>version,opener:render->opener&status=eq.ok&order=date.desc&limit=1";
const HASHES = "GET briefs?select=date,pack_hash&order=date.desc&limit=10";
// The boards are read for the last ten days' (date, pack hash) pairs: here every stored brief's, newest first.
const stored = (JSON.parse(readFileSync(new URL("../../fixtures/briefs.json", import.meta.url), "utf8")).briefs as { date: string; pack_hash: string }[])
  .slice().sort((a, b) => b.date.localeCompare(a.date));
const PAIRS = `or=(${stored.map((b) => `and(date.eq.${b.date},pack_hash.eq."${b.pack_hash}")`).join(",")})`;
const board = (table: string) => `GET ${table}?select=date,pack_hash,version,board,computed_at&${PAIRS}&order=date.desc&limit=1`;
const INDUSTRY_BOARD = board("industry_board");
const LIBRARY_BOARD = board("library_board");
const LIST = "GET briefs?select=date,status,verdict:data_pack->chance->>verdict,flags:data_pack->chance->flags,expected:data_pack->chance->expected,tests:data_pack->chance->tests,glance:data_pack->glance&order=date.desc&limit=250";
const VERSIONS = "GET library_versions?select=id,version,kind,theme,target_label,statement,fails_when,chain,display,spec_text,units,regimes,added,note,history,history_error,superseded_by,test_spec&superseded_by=is.null&order=id.asc,version.asc";

type Case = { name: string; from: string; link: string; scenario?: "no-strip"; before: string[]; tripsBefore: number; tripsAfter: number };
const CASES: Case[] = [
  // Before: my_access | newest | brief | teaser, hashes | industry board | list | versions | library board: 8 trips.
  { name: "Today", from: "/morning", link: TODAY, before: [MY_ACCESS, NEWEST, BRIEF("2024-12-03"), TEASER, HASHES, INDUSTRY_BOARD, LIST, VERSIONS, LIBRARY_BOARD], tripsBefore: 8, tripsAfter: 5 },
  // Before: my_access | brief | hashes | industry board | list | versions | library board: 7 trips.
  { name: "a day with a release", from: "/days", link: dayLink("2024-12-03"), before: [MY_ACCESS, BRIEF("2024-12-03"), HASHES, INDUSTRY_BOARD, LIST, VERSIONS, LIBRARY_BOARD], tripsBefore: 7, tripsAfter: 4 },
  // No release, so no library read: my_access | brief | hashes | industry board | list: 5 trips.
  { name: "a day with no release", from: "/days", link: dayLink("2024-10-11"), before: [MY_ACCESS, BRIEF("2024-10-11"), HASHES, INDUSTRY_BOARD, LIST], tripsBefore: 5, tripsAfter: 4 },
  // No strip, so no drivers read; the library reads the hashes itself: my_access | brief | list | versions | hashes |
  // library board: 6 trips.
  { name: "a day with no strip", from: "/days", link: dayLink("2024-12-03"), scenario: "no-strip", before: [MY_ACCESS, BRIEF("2024-12-03"), LIST, VERSIONS, HASHES, LIBRARY_BOARD], tripsBefore: 6, tripsAfter: 5 },
];

test.describe("the day view's reads (unit 8b)", () => {
  test.describe.configure({ timeout: 90_000 });

  for (const c of CASES) {
    test(`${c.name}: the same reads as before, my_access first, in ${c.tripsAfter} trips`, async ({ page }) => {
      await signIn(page, "/morning");
      const token = await accessToken(page);
      if (c.scenario) await scenario(page, token, c.scenario);
      await readDelay(page, token, DELAY);
      await withCleanup(async () => {
        const r = await clickReads(page, token, c.from, c.link, DAY_TOP);
        const t = trips(r);
        note(c.name, { reads: r.map(key), trips: t });
        expect(r.map(key).sort(), "the same reads as before").toEqual(c.before.sort());
        expect(t[0], "my_access alone in the first trip, before any data read").toEqual([MY_ACCESS]);
        expect(t.length, `trips: ${JSON.stringify(t)}`).toBe(c.tripsAfter);
      }, async () => {
        await readDelay(page, token, 0);
        if (c.scenario) await scenario(page, token, "none");
      });
    });
  }

  test("a failing day list: the same error page as before, and the two library reads more", async ({ page }) => {
    await signIn(page, "/morning");
    const token = await accessToken(page);
    const tr = track(page, token);
    await scenario(page, token, "list-fails");
    await readDelay(page, token, DELAY);
    await withCleanup(async () => {
      await tr.quiet();
      const n = (await reads(page, token)).length;
      const doc = await page.goto("/");
      const status = doc!.status();
      const text = (await page.locator("body").innerText()).trim();
      await tr.quiet();
      const r = (await reads(page, token)).slice(n);
      note("failure", { status, text, reads: r.map(key), trips: trips(r) });
      // Next's own error page, as before; only its error digest differs from one failure to the next.
      expect(status).toBe(500);
      expect(text).toMatch(/^This page couldn.t load\n\nA server error occurred\. Reload to try again\.\n\nReload\n\nERROR \d+$/);
      // Before: the reads up to the failing list, then the error page's own render of the layout and the title.
      const before = [MY_ACCESS, NEWEST, BRIEF("2024-12-03"), TEASER, HASHES, INDUSTRY_BOARD, LIST, MY_ACCESS, NEWEST, BRIEF("2024-12-03")];
      const extra = [...r.map(key)];
      for (const k of before) {
        const i = extra.indexOf(k);
        expect(i, `${k} was read, as before`).toBeGreaterThanOrEqual(0);
        extra.splice(i, 1);
      }
      // The library's two reads, started beside the list, run to the end whether or not the page has failed: the stand-in
      // fails only the list, so on this day (it has a release) they are always both there, once the page has settled.
      expect(extra.sort(), "the library's two reads, and nothing else").toEqual([VERSIONS, LIBRARY_BOARD].sort());
    }, async () => {
      await readDelay(page, token, 0);
      await scenario(page, token, "none");
    });
  });
});
