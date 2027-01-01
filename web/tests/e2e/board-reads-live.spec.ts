import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { largeTextAsSet } from "./card-bar";
import { practiceOff } from "./practice";
import { settled } from "./settled";

// Live mode on 3117, against the second stand-in (MOCK_BOARDS=1 on 3132), which has the boards of migration 1400 and
// counts each sign-in's board reads (tests/e2e/mock-supabase.mjs). The board is read once per table per request,
// whichever page, panel or link asks (lib/boards-read.ts), and only for the newest briefs' (date, pack_hash) pairs:
// the stand-in refuses any other board read.

const MOCK = "http://127.0.0.1:3132";

/**
 * The page each test keeps open after signIn must read nothing during a count window. Its nav links prefetch "/",
 * /days, the newest day and the rest, and a prefetch renders that page on the server with this same session: the
 * nightly of 12-10 counted "/" reading briefs inside a /morning window. A prefetch's render can also outlive its
 * response (its reads were seen after the browser had the response), so waiting for it is not enough: from signIn on,
 * the browser refuses every prefetch, and none reaches the server. These tests count the page's own render
 * (page.request), which no prefetch is part of. A prefetch is known by Next's request headers (Playwright lowercases
 * names): "next-router-prefetch", or "next-router-segment-prefetch" should a segment prefetch come without it. signIn
 * expects at least one refused: if Next renamed them, the refusal would stop silently and the miscounts would return.
 */
const PREFETCH = ["next-router-prefetch", "next-router-segment-prefetch"];
type Tracked = { open: Set<Request>; stopped: Set<Request>; refused: number };
const tracked = new WeakMap<Page, Tracked>();
async function track(page: Page) {
  if (tracked.has(page)) return;
  const t: Tracked = { open: new Set(), stopped: new Set(), refused: 0 };
  tracked.set(page, t);
  page.on("request", (r) => t.open.add(r));
  page.on("requestfinished", (r) => t.open.delete(r));
  page.on("requestfailed", (r) => t.open.delete(r));
  await page.route("**/*", (r) => {
    const headers = r.request().headers();
    if (!PREFETCH.some((h) => h in headers)) return r.fallback();
    t.refused++;
    t.stopped.add(r.request());
    return r.abort();
  });
}

/**
 * Before a count window: start no new request; let every request already sent finish, so its render has done its
 * reads (an aborted fetch may still be rendering); then leave for about:blank. Counting uses page.request only.
 * This holds only while the server does no work after a response ends (no after(), no cache revalidation, no
 * "use cache" on these routes): if that changes, a finished request no longer means its reads are done.
 */
async function quiet(page: Page) {
  const t = tracked.get(page)!;
  // A request stopped here never leaves the browser, and leaving the page can drop its "failed" event.
  const block = (r: Route) => (t.stopped.add(r.request()), r.abort());
  const sent = () => [...t.open].filter((r) => !t.stopped.has(r)).length;
  await page.route("**/*", block);
  await expect.poll(sent, { message: "the page's requests in flight", timeout: 30_000 }).toBe(0);
  await page.goto("about:blank");
  await expect.poll(sent, { message: "the page's requests in flight, on about:blank", timeout: 30_000 }).toBe(0);
  await page.unroute("**/*", block);
}

async function signIn(page: Page, from: string) {
  await track(page);
  await page.goto(from);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`${from.replace(/[?]/g, "\\?")}$`));
  await expect.poll(() => tracked.get(page)!.refused, { message: "prefetches refused (by header) since signIn", timeout: 15_000 }).toBeGreaterThan(0);
}

/** This sign-in's access token, from the session cookie (@supabase/ssr: "base64-" and base64url JSON, maybe chunked). */
async function accessToken(page: Page): Promise<string> {
  const parts = (await page.context().cookies())
    .filter((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name))
    .sort((a, b) => Number(a.name.split(".").pop()) - Number(b.name.split(".").pop()));
  expect(parts.length).toBeGreaterThan(0);
  const raw = parts.map((c) => c.value).join("");
  const json = raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64url").toString("utf8") : decodeURIComponent(raw);
  const token = (JSON.parse(json) as { access_token?: string }).access_token;
  expect(token).toBeTruthy();
  return token!;
}

async function reads(page: Page, token: string): Promise<{ library_board: number; industry_board: number }> {
  const r = await page.request.get(`${MOCK}/mock/board-reads`, { headers: { authorization: `Bearer ${token}` } });
  expect(r.ok()).toBe(true);
  return r.json();
}

test("a day with a release, its market panel open, reads each board once", async ({ page }) => {
  const url = "/days/2024-12-03?ref=glance";
  await signIn(page, url);
  // The panel's fund names link to the board's rows: the industries board was read for this view.
  await expect(page.getByTestId("detail-panel").locator('a[href^="/industries?fund="]').first()).toBeVisible();
  const token = await accessToken(page);
  await quiet(page);

  // One server render, nothing prefetched: the page's own request, with this sign-in's cookies.
  const before = await reads(page, token);
  const res = await page.request.get(url);
  expect(res.ok()).toBe(true);
  expect(await res.text()).toContain('href="/industries?fund=');
  const after = await reads(page, token);
  expect(after.library_board - before.library_board, "library_board reads").toBe(1);
  expect(after.industry_board - before.industry_board, "industry_board reads").toBe(1);
});

test("a plain day page (no panel open) reads the industries board once, for the Markets today links", async ({ page }) => {
  const url = "/days/2024-12-03";
  await signIn(page, url);
  await expect(page.getByTestId("market-strip")).toBeVisible();
  const token = await accessToken(page);
  await quiet(page);

  const before = await reads(page, token);
  const res = await page.request.get(url);
  expect(res.ok()).toBe(true);
  const after = await reads(page, token);
  // Before the strip's links this view read no industries board; now once, the same read the fund links share.
  expect(after.industry_board - before.industry_board, "industry_board reads").toBe(1);
  expect(after.library_board - before.library_board, "library_board reads").toBe(1);
});

test("live, each page shows the board that matches its brief, through the pair filter", async ({ page }) => {
  await practiceOff(page); // the line on how to read the records waits with them in practice mode
  await signIn(page, "/principles");
  await expect(page.getByTestId("library-reading")).toBeVisible();
  await expect(page.getByTestId("library-no-board")).toHaveCount(0);

  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Industries" }).click();
  await expect(page).toHaveURL(/\/industries$/);
  await expect(page.getByTestId("industries-asof")).toContainText("2024");
  await expect(page.getByTestId("industries-unavailable")).toHaveCount(0);
  await expect(page.getByTestId("industries-no-match")).toHaveCount(0);
});

/** The industries page's one read of its day's cards: the date and each card's id and ticker by index, never the pack. */
const CARD_REFS = /^date(,c\d+:data_pack->cards->\d+->>id,t\d+:data_pack->cards->\d+->>ticker){8}$/;

test("the industries page reads its day's card ids and tickers once, light; when that read fails or never answers it is the page without the links", async ({ page }) => {
  await signIn(page, "/industries");
  await expect(page.getByTestId("fund-card")).toHaveCount(1);
  await expect(page.getByTestId("fund-card")).toHaveAttribute("href", "/days/2024-12-03?card=volume-xlre");
  const token = await accessToken(page);
  await quiet(page);

  const before = await morningReads(page, token);
  const res = await page.request.get("/industries");
  expect(res.ok()).toBe(true);
  // In the page's first HTML, not added later: no row can grow after it shows.
  expect(await res.text()).toContain('href="/days/2024-12-03?card=volume-xlre"');
  const selects = (await morningReads(page, token)).briefs_selects.slice(before.briefs_selects.length);
  expect(selects.filter((s) => CARD_REFS.test(s)), selects.join(" | ")).toHaveLength(1);
  expect(selects.filter((s) => s.split(",").includes("data_pack")), "a whole pack read").toEqual([]);

  // cards-hang: without its limit (lib/board-cards.ts) the page would never come.
  for (const name of ["cards-fail", "cards-hang"]) {
    expect((await page.request.post(`${MOCK}/mock/brief-scenario?name=${name}`, { headers: { authorization: `Bearer ${token}` } })).status(), name).toBe(204);
    const res = await page.goto("/industries");
    expect(res?.status(), name).toBe(200);
    await expect(page.getByTestId("returns-table").locator("tr[data-ticker]").first(), name).toBeVisible();
    await expect(page.getByTestId("fund-card"), name).toHaveCount(0);
    await expect(page.getByTestId("industries-unavailable"), name).toHaveCount(0);
  }
});

// One stock's days (lib/briefs.ts briefCardsOf): each card's id, ticker and check, never a pack.
const STOCK_CARDS = /^date,c0:data_pack->cards->0->>id,.*k7:data_pack->cards->7->>check$/;
// The cards about pairs with one name on either side (briefPairsOf): each card's id and subject.
const PAIR_CARDS = /^date,c0:data_pack->cards->0->>id,.*c7:data_pack->cards->7->>id,s0:data_pack->cards->0->>subject,.*s7:data_pack->cards->7->>subject$/;

test("one stock's days: one light read for the open card, one for a name searched, and a read that fails or never answers is said", async ({ page }) => {
  await signIn(page, "/days");
  const token = await accessToken(page);
  await quiet(page);
  const stockReads = async (path: string) => {
    const n = (await morningReads(page, token)).briefs_selects.length;
    const res = await page.request.get(path);
    expect(res.ok(), path).toBe(true);
    const html = await res.text(), asked = (await morningReads(page, token)).briefs_selects.slice(n);
    return { html, n: asked.filter((s) => STOCK_CARDS.test(s)).length, pairs: asked.filter((s) => PAIR_CARDS.test(s)).length };
  };
  // Eight tiles; a pair's card; one stock's card, its answer hidden or not: the server is not told.
  for (const day of ["2024-07-16", "2024-12-03"]) expect((await stockReads(`/days/${day}`)).n, day).toBe(0);
  expect((await stockReads("/days/2024-07-16?card=broken-pair-spy-tlt")).n).toBe(0);
  const card = await stockReads("/days/2024-07-16?card=volume-jnj");
  expect(card.n).toBe(1);
  expect(card.html).toContain('href="/days/2024-12-03?card=streak-jnj-200d"');
  const found = await stockReads("/search?q=jnj");
  expect([found.n, found.pairs]).toEqual([1, 0]);
  expect(found.html).toContain('href="/days/2024-07-16?card=volume-jnj"');
  // A name that stands in a watched pair: one more read, and the pair's card is found by either side.
  for (const name of ["spy", "tlt"]) {
    const pair = await stockReads(`/search?q=${name}`);
    expect([pair.n, pair.pairs], name).toEqual([1, 1]);
    expect(pair.html, name).toContain('href="/days/2024-07-16?card=broken-pair-spy-tlt"');
  }

  for (const name of ["cards-fail", "cards-hang"]) {
    expect((await page.request.post(`${MOCK}/mock/brief-scenario?name=${name}`, { headers: { authorization: `Bearer ${token}` } })).status(), name).toBe(204);
    const broken = await stockReads("/days/2024-07-16?card=volume-jnj");
    expect(broken.html, name).toContain("Other days: not available right now.");
    expect(broken.html, name).toContain("Why it moved");
    const search = await stockReads("/search?q=jnj");
    expect(search.html, name).toContain("Cards can’t be searched right now.");
    expect(search.html, name).not.toContain("No card on the days stored");
  }
});

test("someone who is not signed in is sent to sign in, and no stock's days are read for them", async ({ request }) => {
  for (const path of ["/search?q=jnj", "/days/2024-07-16?card=volume-jnj", CPI_DAY]) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(307);
    expect(res.headers().location, path).toContain("/sign-in");
    expect(await res.text(), path).not.toContain("streak-jnj");
  }
});

const RELEASE_DAYS = /->event_explainers->items->0->outcome/;
const scenario = async (page: Page, token: string, name: string) =>
  expect((await page.request.post(`${MOCK}/mock/brief-scenario?name=${name}`, { headers: { authorization: `Bearer ${token}` } })).status(), name).toBe(204);
const CPI_DAY = "/days/2024-12-03?event=cpi-2026-02-25";

test("one release's days: one light read for the open event and none elsewhere, and a read that fails or never answers is said", async ({ page }) => {
  await signIn(page, "/days");
  const token = await accessToken(page);
  await quiet(page);
  await scenario(page, token, "release-again");
  const releaseReads = async (path: string) => {
    const n = (await morningReads(page, token)).briefs_selects.length;
    const res = await page.request.get(path);
    expect(res.ok(), path).toBe(true);
    return { html: await res.text(), n: (await morningReads(page, token)).briefs_selects.slice(n).filter((s) => RELEASE_DAYS.test(s)).length };
  };
  const event = await releaseReads(CPI_DAY);
  expect(event.n).toBe(1);
  expect(event.html).toContain('href="/days/2024-10-11?event=cpi-2024-10-11"');
  // No event open, a card open, the practice page before its answer, and an event that did not pass the checks.
  for (const path of ["/days/2024-12-03", "/days/2024-12-03?card=streak-jnj-200d", "/days/2024-12-03/practice/cpi-2026-02-25", "/days/2024-12-03?event=new-survey-2026-02-25"]) {
    expect((await releaseReads(path)).n, path).toBe(0);
  }
  for (const name of ["events-fail", "events-hang"]) {
    await scenario(page, token, name);
    const broken = await releaseReads(CPI_DAY);
    expect(broken.html, name).toContain("Other days: not available right now.");
    expect(broken.html, name).toContain("How it came out");
  }
});

test("the same release again: from the event to its other day, and from an answer to another try, in large text too", async ({ page }) => {
  await signIn(page, "/days");
  const token = await accessToken(page);
  await scenario(page, token, "release-again");
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(CPI_DAY);
  const panel = page.locator("dialog.detail:modal");
  const other = panel.getByTestId("same-release");
  await expect(other.getByRole("heading")).toHaveText("This release on other days");
  await expect(other.getByRole("listitem")).toHaveText("Oct 11, 2024Core CPI, m/m: 7% (previous 5%, revised to 6%)");
  await settled(page);
  expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations.map((v) => v.id)).toEqual([]);
  await largeTextAsSet(page);
  expect(await panel.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
  await other.getByRole("link").click();
  await expect(page).toHaveURL(/\/days\/2024-10-11\?event=cpi-2024-10-11$/);

  await page.goto("/days/2024-12-03/practice/cpi-2026-02-25");
  const markets = page.getByTestId("practise-market");
  await expect(markets.first()).toBeVisible();
  for (let i = 0; i < await markets.count(); i++) await markets.nth(i).getByLabel("Up", { exact: true }).check();
  await page.getByRole("button", { name: "Show how it went" }).click();
  const answer = page.getByTestId("practise-answer");
  await expect(answer.getByRole("heading", { name: "Your answer beside the day" })).toBeFocused();
  const again = answer.getByTestId("same-release");
  await expect(again.getByRole("heading")).toHaveText("Try it on another day");
  // The answer ends with the other days and then, last, the way back to the event.
  expect(await answer.evaluate((a) => a.lastElementChild!.previousElementSibling!.getAttribute("data-testid"))).toBe("same-release");
  await expect(answer.locator(":scope > :last-child").getByTestId("practise-back")).toHaveText("Back to the event");
  await expect(answer.locator("input, textarea, button, select")).toHaveCount(0);
  expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations.map((v) => v.id)).toEqual([]);
  await largeTextAsSet(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await again.getByRole("link").click();
  await expect(page).toHaveURL(/\/days\/2024-10-11\/practice\/cpi-2024-10-11$/);
  await expect(page.getByTestId("practise-form")).toBeVisible();

  // Back finds the answer, and the list it was left by; the next reader on this tab finds neither.
  await page.goBack();
  await expect(again.getByRole("link")).toBeVisible();
  await page.evaluate(() => { (window as unknown as { samePage?: boolean }).samePage = true; });
  await page.getByRole("button", { name: "Sign out" }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/days\/2024-12-03\/practice\/cpi-2026-02-25$/);
  await expect(page.getByTestId("practise-form")).toBeVisible();
  await expect(answer).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBe(true);
});

test("search reads nothing for an empty query, and each board once for a query (once per settled query)", async ({ page }) => {
  await signIn(page, "/search");
  await expect(page.getByTestId("search-input")).toBeVisible();
  const token = await accessToken(page);
  await quiet(page);

  let before = await reads(page, token);
  let res = await page.request.get("/search");
  expect(res.ok()).toBe(true);
  let after = await reads(page, token);
  expect(after.industry_board - before.industry_board, "industry_board reads, empty query").toBe(0);
  expect(after.library_board - before.library_board, "library_board reads, empty query").toBe(0);

  before = await reads(page, token);
  res = await page.request.get("/search?q=dec");
  expect(res.ok()).toBe(true);
  expect(await res.text()).toContain('data-testid="search-results"');
  after = await reads(page, token);
  expect(after.industry_board - before.industry_board, "industry_board reads, a query").toBe(1);
  expect(after.library_board - before.library_board, "library_board reads, a query").toBe(1);
});

// The morning briefing's reads (lib/morning-read.ts), counted by the stand-in per sign-in. Every morning_briefs read
// filters status=eq.ok (the stand-in refuses any other), so its withheld row for 2024-12-05 is never read.
/** The calendar's one read of its day's brief: the date and each event explainer's id by index, never the pack. */
const EVENT_IDS = /^date,e0:data_pack->event_explainers->items->0->>id(,e\d+:data_pack->event_explainers->items->\d+->>id)+$/;

async function morningReads(page: Page, token: string): Promise<{ morning_briefs: number; briefs: number; briefs_selects: string[] }> {
  const r = await page.request.get(`${MOCK}/mock/morning-reads`, { headers: { authorization: `Bearer ${token}` } });
  expect(r.ok()).toBe(true);
  return r.json();
}

test("the morning briefing's reads: /morning 2, a dated one 3, each with one light read of the calendar day's event ids; the home teaser 1", async ({ page }) => {
  await signIn(page, "/morning");
  await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
  const token = await accessToken(page);
  await quiet(page);

  const count = async (url: string, check: (html: string) => void) => {
    const before = await morningReads(page, token);
    const res = await page.request.get(url);
    expect(res.ok(), url).toBe(true);
    check(await res.text());
    const after = await morningReads(page, token);
    // The calendar's check reads that day's date and event ids only (answered, not refused), never its pack.
    for (const sel of after.briefs_selects.slice(before.briefs_selects.length)) {
      if (!url.startsWith("/morning")) continue;
      expect(sel, url).toMatch(EVENT_IDS);
    }
    if (url.startsWith("/morning")) expect(after.briefs_selects.length - before.briefs_selects.length, `${url}: the briefs read was answered`).toBe(1);
    return { morning: after.morning_briefs - before.morning_briefs, briefs: after.briefs - before.briefs };
  };

  // The newest row (title and page share it), the date before it; and whether the calendar's day has a brief.
  expect(await count("/morning", (h) => expect(h).toContain('data-date="2024-12-04"'))).toEqual({ morning: 2, briefs: 1 });
  // The date's row, the dates either side; and the calendar's day.
  expect(await count("/morning/2024-10-15", (h) => expect(h).toContain('data-written-by="code"'))).toEqual({ morning: 3, briefs: 1 });
  // The front door: the teaser's one read (date, status, version, opener, written_by), beside the day's own briefs reads.
  const home = await count("/", (h) => expect(h).toContain('data-testid="morning-teaser"'));
  expect(home.morning, "home morning_briefs reads").toBe(1);
});

test("a withheld briefing is never shown: its date is not found, and the newest is the newest ok one", async ({ page }) => {
  await signIn(page, "/morning");
  await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
  const res = await page.goto("/morning/2024-12-05");
  expect(res?.status()).toBe(404);
  await page.goto("/morning/2024-12-04");
  await expect(page.getByRole("navigation", { name: "Other briefings" }).getByRole("link")).toHaveText(["Earlier: Tuesday, October 15, 2024"]);
});

/** For this sign-in only, the stand-in serves other morning_briefs rows (tests/e2e/mock-supabase.mjs). */
async function morningScenario(page: Page, token: string, name: "calendar-has-brief" | "newest-doubted" | "newest-by-code" | "table-missing" | "undefined-table" | "denied") {
  const r = await page.request.post(`${MOCK}/mock/morning-scenario?name=${name}`, { headers: { authorization: `Bearer ${token}` } });
  expect(r.status()).toBe(204);
}

test("the newest briefing written by code: the home page says what its page has, in the teaser's one read", async ({ page }) => {
  await signIn(page, "/morning");
  const token = await accessToken(page);
  await morningScenario(page, token, "newest-by-code");
  await quiet(page);
  const before = await morningReads(page, token);
  expect((await page.request.get("/")).ok()).toBe(true);
  expect((await morningReads(page, token)).morning_briefs - before.morning_briefs).toBe(1);
  await page.goto("/");
  // It is not today's in New York, so by its date (each line's words: tests/unit/morning-teaser.test.tsx).
  await expect(page.getByTestId("morning-teaser-ready")).toHaveText("The newest page is from Friday, December 6, 2024, with markets and the calendar only.");
  await expect(page.getByTestId("morning-teaser-opener")).toHaveCount(0);
});

test("a calendar day whose brief has event explainers: a key it has links to its panel, open on arrival; any other key is plain", async ({ page }) => {
  await signIn(page, "/morning");
  const token = await accessToken(page);
  await morningScenario(page, token, "calendar-has-brief");
  await quiet(page);

  // The same reads as any /morning: the newest row and the one before it, and one light read of the day's event ids.
  const before = await morningReads(page, token);
  const res = await page.request.get("/morning");
  expect(res.ok()).toBe(true);
  const after = await morningReads(page, token);
  expect({ morning: after.morning_briefs - before.morning_briefs, briefs: after.briefs - before.briefs }).toEqual({ morning: 2, briefs: 1 });
  const selects = after.briefs_selects.slice(before.briefs_selects.length);
  expect(selects).toHaveLength(1);
  expect(selects[0]).toMatch(EVENT_IDS);

  await page.goto("/morning");
  const CPI = "cpi-2026-02-25";
  const items = page.getByTestId("morning-agenda-item");
  const keys = await items.evaluateAll((els) => els.map((el) => el.getAttribute("data-key")!));
  expect(keys).toContain(CPI);
  expect(keys.length).toBeGreaterThan(1);
  for (const k of keys) {
    const link = page.locator(`[data-testid="morning-agenda-item"][data-key="${k}"]`).getByRole("link", { name: "How it came out", exact: true });
    if (k === CPI) await expect(link).toHaveAttribute("href", `/days/2024-12-03?event=${CPI}`);
    else await expect(link, k).toHaveCount(0);
  }
  // The story that watches an event that day's brief has no explainer for (the Fed speaker) links nowhere.
  await expect(page.getByRole("link", { name: "how it came out", exact: true })).toHaveCount(0);

  await page.locator(`[data-testid="morning-agenda-item"][data-key="${CPI}"]`).getByRole("link", { name: "How it came out", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/days/2024-12-03\\?event=${CPI}$`));
  await expect(page.getByTestId("detail-panel")).toBeVisible();
});

// The panel depth is kept for the page that counts it (lib/panel-history.ts). A reader who left a day by a link in a
// panel (the glance's fund link, depth 1) and came back to a panel by another page's link has walked no panels on this
// page: Close lands on the day, and Back after it goes to the page they came from.
test("an event panel opened from the briefing closes to its day, even after leaving a day by a panel's link", async ({ page }) => {
  await signIn(page, "/morning");
  const token = await accessToken(page);
  await morningScenario(page, token, "calendar-has-brief");
  const CPI = "cpi-2026-02-25";
  await page.goto("/days/2024-12-03");
  await page.locator('a.ref-tile[href*="ref=glance"]').click();
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await page.getByTestId("detail-panel").locator('a[href^="/industries"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/industries\?/);
  await page.getByRole("banner").getByRole("link", { name: /morning/i }).first().click();
  await expect(page).toHaveURL(/\/morning$/);
  await page.locator(`[data-testid="morning-agenda-item"][data-key="${CPI}"]`).getByRole("link", { name: "How it came out", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/days/2024-12-03\\?event=${CPI}$`));
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/days\/2024-12-03$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/morning$/);
  // Back past the industries page into the glance panel's own entry: the day's page starts its count afresh from that
  // entry's stamp (one panel deep), so Close goes back to the day itself, and Back from there leaves the day.
  await page.goBack();
  await expect(page).toHaveURL(/\/industries\?/);
  await page.goBack();
  await expect(page).toHaveURL(/\/days\/2024-12-03\?ref=glance$/);
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/days\/2024-12-03$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/morning$/);
});

test("a newest briefing the reader won't show: said so, with the way to the one before; never 'no briefing yet'", async ({ page }) => {
  await signIn(page, "/morning");
  const token = await accessToken(page);
  await morningScenario(page, token, "newest-doubted");
  await quiet(page);

  // The newest row and the one before it; no calendar, so no briefs read.
  const before = await morningReads(page, token);
  const res = await page.request.get("/morning");
  expect(res.ok()).toBe(true);
  const after = await morningReads(page, token);
  expect({ morning: after.morning_briefs - before.morning_briefs, briefs: after.briefs - before.briefs }).toEqual({ morning: 2, briefs: 0 });

  await page.goto("/morning");
  const unshown = page.getByTestId("morning-unshown");
  await expect(unshown).toContainText("The newest briefing can’t be shown.");
  await expect(page.getByTestId("morning-none")).toHaveCount(0);
  await expect(page.getByText("There’s no morning briefing yet.")).toHaveCount(0);
  const earlier = page.getByRole("navigation", { name: "Other briefings" }).getByRole("link");
  await expect(earlier).toHaveText(["Earlier: Wednesday, December 4, 2024"]);
  await earlier.click();
  await expect(page).toHaveURL(/\/morning\/2024-12-04$/);
  await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
});

for (const scenario of ["table-missing", "undefined-table"] as const) test(`before the morning_briefs table exists (${scenario}), /morning and a dated briefing say it isn't set up yet, with a 200`, async ({ page }) => {
  await signIn(page, "/morning");
  await morningScenario(page, await accessToken(page), scenario);
  for (const url of ["/morning", "/morning/2024-12-04"]) {
    const res = await page.goto(url);
    expect(res?.status(), url).toBe(200);
    await expect(page.getByTestId("morning-not-set-up")).toHaveText(/The morning briefing isn’t set up yet\./);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Morning briefing");
    await expect(page.getByTestId("morning")).toHaveCount(0);
  }
  // The home page still opens, without the teaser.
  const home = await page.goto("/");
  expect(home?.status()).toBe(200);
  await expect(page.getByTestId("morning-teaser")).toHaveCount(0);
});

test("any other morning_briefs read error still fails loudly", async ({ page }) => {
  await signIn(page, "/morning");
  await morningScenario(page, await accessToken(page), "denied");
  for (const url of ["/morning", "/morning/2024-12-04"]) {
    const res = await page.request.get(url);
    expect(res.status(), url).toBe(500);
    expect(await res.text(), url).not.toContain("isn’t set up yet");
  }
});
