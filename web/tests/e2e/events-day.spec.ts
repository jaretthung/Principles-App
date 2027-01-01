import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { codeHolds, settled } from "./settled";
import { SIDES_RELEASE } from "../../lib/library";
import eventsLib from "../../fixtures/events-day-library-synthetic.json" with { type: "json" };
import { stored } from "../stored";

// The build session's day of releases (web/fixtures/events-day-synthetic.json), served on 3109 with
// MCA_PACK_SAMPLE=events_day (playwright.config.ts): claims beyond 4 typical surprises, job openings with no size,
// PPI not fetched, the unemployment rate with no history, CPI with both series, and core CPI above the proxy but
// below a sourced consensus. Its library board (events-day-library-synthetic.json) says which principles each release
// tested; 3110 serves the same day with the board's twin that could not look, and 3116 with its "links_sides" row:
// CPI's and the jobs report's fired lines each fall on the other side of the threshold from the stored history.

const EVENTS = "http://localhost:3109";
const DAY = "2023-12-19";
const URL = `${EVENTS}/days/${DAY}`;
const row = (id: string) => `[data-testid=event-row][data-event="${id}-2026-02-25"]`;
/** The band is folded into one line above the cards, closed on arrival: open it as a reader would. */
const openReleases = (page: Page) => page.getByTestId("releases-summary").click();

test("the releases are one closed line above the cards that names them; a release's panel closes back into it", async ({ page }) => {
  await page.goto(URL);
  const line = page.getByTestId("releases");
  await expect(line).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("events-band")).toBeHidden();
  // The summary is the band's own names, in its order, each once, parted by semicolons.
  const names = await page.locator(".event-row__name").evaluateAll((as) => [...new Set(as.map((a) => a.textContent))]);
  expect(names.length).toBeGreaterThan(1);
  await expect(page.getByTestId("releases-summary")).toHaveText(`This day’s releases: ${names.join("; ")}`);
  const [lineTop, cardsTop] = await Promise.all([line, page.locator("#cards-title")].map((l) => l.evaluate((e) => e.getBoundingClientRect().top)));
  expect(lineTop).toBeLessThan(cardsTop!);
  // A tap opens it; an event's panel opened from it closes back to the event's link, the line still open.
  const listed = page.locator(".releases__names");
  await expect(listed).toBeVisible();
  await page.getByTestId("releases-summary").click();
  await expect(line).toHaveAttribute("open", "");
  // Open, each name stands right below as a link, so the line itself says only what they are.
  await expect(listed).toBeHidden();
  await expect(page.getByTestId("releases-summary")).toBeVisible();
  for (const n of names) await expect(page.locator(".event-row__name", { hasText: n! }).first()).toBeVisible();
  await page.locator(`${row("cpi")} .event-row__name`).click();
  await expect(page).toHaveURL(/\?event=cpi-2026-02-25$/);
  // Escape closes the panel once it is modal, which its code makes it after it shows (the address changes first):
  // the sign is its heading taking the focus. Escape before then does nothing, so each Escape below waits for it.
  await expect(page.locator("#panel-title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
  await expect(line).toHaveAttribute("open", "");
  await expect(page.locator(`${row("cpi")} .event-row__name`)).toBeFocused();
  // Arrived at by its address with the line closed (a shared link), Close opens the line to give focus back.
  await page.reload();
  await expect(line).not.toHaveAttribute("open", "");
  await page.goto(`${URL}?event=cpi-2026-02-25`);
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  // Drawn by the server, it is a plain open dialog until the page's code runs (a held-scripts run shows Escape lost).
  await expect(page.locator("#panel-title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
  await expect(line).toHaveAttribute("open", "");
  await expect(page.locator(`${row("cpi")} .event-row__name`)).toBeFocused();
});

/** The day's events as its list has them: each one's id and name, in order. */
const listed = (page: Page) => page.locator(".event-row__name").evaluateAll((as) => as.map((a) => ({ id: a.id.replace(/^event-/, ""), name: a.textContent! })));
const panel = (page: Page) => page.locator("dialog.detail:modal");
const shows = async (page: Page, e: { id: string; name: string }, n: number, of: number) => {
  await expect(page).toHaveURL(new RegExp(`\\?event=${e.id}$`));
  await expect(panel(page).locator(".detail__label")).toHaveText(`Event ${n} of ${of}`);
  await expect(panel(page).getByRole("heading", { name: e.name, exact: true })).toBeFocused();
};

test("Next event and Previous event walk the day's list, each from its top; Back finds the one before where it was left; Close leads to the event last read", async ({ page }) => {
  await page.goto(URL);
  const all = await listed(page);
  expect(all.length).toBeGreaterThan(3);
  await openReleases(page);
  await page.locator(`${row("cpi")} .event-row__name`).click();
  const from = all.findIndex((e) => e.id.startsWith("cpi-"));
  await shows(page, all[from]!, from + 1, all.length);
  let left = 0;
  for (const i of [from + 1, from + 2]) {
    await settled(page);
    left = await panel(page).evaluate((d) => { d.scrollTop = d.scrollHeight; return d.scrollTop; });
    // Named as the day's list names it, and nothing more: not how it came out.
    await expect(panel(page).getByRole("navigation", { name: "Events" }).getByTestId("panel-next")).toHaveAccessibleName(`Next event: ${all[i]!.name}`);
    await panel(page).getByTestId("panel-next").click();
    await shows(page, all[i]!, i + 1, all.length);
    await settled(page);
    expect(await panel(page).evaluate((d) => d.scrollTop)).toBe(0);
  }
  await expect(panel(page).getByTestId("panel-prev")).toHaveAccessibleName(`Previous event: ${all[from + 1]!.name}`);
  // Practice mode holds back what it holds back when the event is opened from the day.
  await expect(panel(page).getByTestId("why-bar")).toBeVisible();
  await expect(panel(page).getByTestId("event-chain")).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`\\?event=${all[from + 1]!.id}$`));
  await expect(panel(page).getByTestId("panel-next")).toBeFocused();
  await settled(page);
  expect(left).toBeGreaterThan(0);
  expect(Math.abs(await panel(page).evaluate((d) => d.scrollTop) - left)).toBeLessThanOrEqual(1);
  await panel(page).getByTestId("panel-next").click();
  await shows(page, all[from + 2]!, from + 3, all.length);
  await panel(page).getByTestId("detail-close").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
  await expect(page.locator(`[id="event-${all[from + 2]!.id}"]`)).toBeFocused();
  await page.goBack();
  expect(page.url()).not.toContain("event=");
});

test("an event's own address, Next twice, Close: the day, once, its line open at the event last read; the first has no Previous and the last no Next", async ({ page }) => {
  await page.goto(URL);
  const all = await listed(page), last = all.length - 1;
  await page.goto(`${URL}?event=${all[last - 2]!.id}`);
  await shows(page, all[last - 2]!, last - 1, all.length);
  for (const i of [last - 1, last]) {
    await panel(page).getByTestId("panel-next").click();
    await shows(page, all[i]!, i + 1, all.length);
  }
  await expect(panel(page).getByTestId("panel-next")).toHaveCount(0);
  await panel(page).getByTestId("detail-close").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
  await expect(page.locator(`[id="event-${all[last]!.id}"]`)).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  await page.goto(`${URL}?event=${all[0]!.id}`);
  await shows(page, all[0]!, 1, all.length);
  await expect(panel(page).getByTestId("panel-prev")).toHaveCount(0);
});

test("the markets with a usual direction from more than one release: each release of one opens its panel, and closed, the page has not moved", async ({ page }) => {
  await practiceOff(page);
  await page.goto(URL);
  await openReleases(page);
  const markets = page.getByTestId("shared-markets");
  await markets.locator("summary").click();
  const links = markets.locator("[data-market]").last().locator("a");
  await codeHolds(links.first()); // before it, a link is a plain one and loads its page afresh
  await links.first().evaluate((a) => a.scrollIntoView({ block: "center" }));
  await settled(page);
  const at = () => page.evaluate(() => Math.round(scrollY));
  const was = await at();
  for (const i of [0, 1, 2]) {
    await links.nth(i).press("Enter");
    await expect(panel(page).locator("#panel-title")).toBeFocused();
    await expect(panel(page).getByTestId("event-detail")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog.detail")).toHaveCount(0);
    await expect(links.nth(i)).toBeFocused();
    expect(await at()).toBe(was);
  }
});

test("each release: the consensus lead first, then its series against the proxy, on one shared scale", async ({ page }) => {
  await page.goto(URL);
  await openReleases(page);
  const band = page.getByTestId("events-band");
  await expect(band.getByTestId("surprise-legend")).toHaveText(
    "Surprise is measured against a simple stand-in, not a consensus forecast. Dot: this release, in typical surprises (1 = one typical surprise); blue above the stand-in, orange below, at 1 or more. Ticks: earlier releases.", { useInnerText: true });
  const cpi = page.locator(row("cpi"));
  await expect(cpi.getByTestId("event-label")).toHaveText("Cooler than expected");
  await expect(cpi.getByTestId("event-consensus-lead")).toHaveText(" (consensus 0.6% for Core CPI, m/m)");
  await expect(cpi.getByTestId("event-disagree")).toHaveText("The consensus and the stand-in read this release different ways.");
  await expect(page.getByTestId("event-disagree")).toHaveCount(1);
  await expect(cpi.getByTestId("surprise-row")).toHaveCount(2);
  await expect(cpi.locator("[data-series=CPILFESL] .srow__text")).toHaveText("Core CPI, m/m 0.39%, stand-in 0.2%: 0.19% points above the stand-in");
  await expect(cpi.locator("[data-series=CPILFESL]").getByTestId("surprise-size")).toHaveText("+4.2 typical");
  // The old outcome line is replaced: previous and its revision are in the panel.
  await expect(cpi).not.toContainText("previous");

  // Every series' track is the same width at the same x, so a size reads the same on every row.
  const tracks = await band.locator(".srow__svg").evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)];
  }));
  expect(tracks.length).toBe(5);
  expect(new Set(tracks.map((t) => t.join(","))).size).toBe(1);
});

test("past ±4 the dot sits at the end with a break; colour only at one typical surprise or more", async ({ page }) => {
  await page.goto(URL);
  const claims = page.locator(`${row("jobless-claims")} [data-series=ICSA]`);
  await expect(claims.getByTestId("surprise-size")).toHaveText("+8.5 typical");
  await expect(claims.getByTestId("surprise-beyond")).toHaveCount(1);
  await expect(claims).toHaveAttribute("data-tone", "up");
  const fill = await claims.locator(".srow__dot").evaluate((c) => getComputedStyle(c).fill);
  const up = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--up").trim());
  expect(fill).toBe(await page.evaluate((c) => { const d = document.createElement("div"); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; }, up));
  // Today's row is left out of the ticks: 24 releases stored, 23 drawn.
  await expect(claims.getByTestId("surprise-tick")).toHaveCount(23);
});

test("no size, no history, no number: each says why, and nothing is drawn that isn't stored", async ({ page }) => {
  await page.goto(URL);
  const jolts = page.locator(`${row("jolts")} [data-series=JTSJOL]`);
  await expect(jolts.getByTestId("surprise-unsized")).toHaveText("; not sized: 6 earlier releases, 12 needed");
  await expect(jolts.locator("svg")).toHaveCount(0);
  await expect(jolts.getByTestId("surprise-size")).toHaveCount(0);
  const unrate = page.locator(`${row("jobs")} [data-series=UNRATE]`);
  await expect(unrate.getByTestId("surprise-dot")).toHaveCount(1);
  await expect(unrate.getByTestId("surprise-tick")).toHaveCount(0);
  await expect(page.locator(row("ppi")).getByTestId("surprise-missing")).toHaveText("PPI final demand, m/m: not available.");
  await expect(page.getByTestId("events-band")).not.toContainText("ConnectionError");
});

test("every other row is a name, a time and one line; guidance stays on the row", async ({ page }) => {
  await page.goto(URL);
  await expect(page.locator(row("fomc"))).toHaveText("Fed rate decision (FOMC) · 2:00 p.m. ETMore hawkish than expected, as the news read the Fed’s tone");
  await expect(page.locator('[data-event="earnings-adi-2026-02-24"]')).toContainText("Beat Finnhub's estimate: EPS $2.10; guidance raised");
  await expect(page.locator('[data-event="earnings-adi-2026-02-24"]')).not.toContainText("$1.95");
  await expect(page.locator(row("earnings-txn"))).toContainText("after the close, reacts next trading day");
});

test("the panel keeps what left the row: previous and its revision, and the estimate's value", async ({ page }) => {
  await page.goto(`${URL}?event=cpi-2026-02-25`);
  await expect(page.getByTestId("event-rows")).toContainText("revised to 0.26%");
  await page.goto(`${URL}?event=earnings-adi-2026-02-24`);
  await expect(page.getByTestId("event-eps")).toContainText("$1.95");
});

// ---------- The principles each release tested (the build session's board for this day) ----------

const ERROR = "http://localhost:3110";
// The lines as stored in events-day-library-synthetic.json: each principle's statement, then the board's own words.
const FIRED = "Fired (may not count as a new case).";
/** The board's stored reason a release did not fire a principle, read from the fixture's "links" row: the page prints it verbatim. */
const reasonFor = (claim: string) => stored(
  (eventsLib.library_board as { case?: string; board: { release_links?: { claim: string; reason?: string | null }[] | null } }[])
    .find((r) => r.case === "links")!.board.release_links!.find((l) => l.claim === claim)!.reason, `release_links ${claim}.reason`);
const CPI_LINES = [
  `Principle tested: A core CPI print well above its recent trend lifts the 2-year Treasury yield on the day. ${FIRED}`,
  `Principle tested: A core CPI print well above its recent trend pushes the S&P 500 down on the day. ${FIRED}`,
  "Principle tested: (Synthetic, this file only.) A core CPI print far above its recent trend lifts the 2-year Treasury yield on the day. "
    + `Not fired: ${reasonFor("cpi_very_hot_2y_up")}.`,
];
const JOBS_LINES = [
  `Principle tested: Payroll growth well above its recent trend lifts the 2-year Treasury yield on the day. ${FIRED}`,
  "Principle tested: Payroll growth well above its recent trend lifts the S&P 500 on the day; the sign depends on what the Fed is "
    + `expected to do. ${FIRED}`,
];
const CLAIMS_LINES = [
  `Principle tested: Initial jobless claims well above their recent level pull the 2-year Treasury yield down on the day. ${FIRED}`,
];
const gate = (id: string) => `${row(id)} [data-testid=tested-gate]`;
const practiceOff = (page: Page) => page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
const BUNDLE = /\/_next\/static\/.*\.js(\?|$)/;

test("practice on: a release shows only how many principles it tested; Show opens them, moves focus, and is remembered", async ({ page }) => {
  await page.goto(URL);
  await openReleases(page);
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  // One gate per release with links: CPI 3, JOBS 2, claims 1. RETAIL_SALES has a link but no event today.
  await expect(page.getByTestId("tested-gate")).toHaveCount(3);
  await expect(page.locator(gate("cpi")).getByTestId("tested-count")).toHaveText("3 principles tested by this release.");
  await expect(page.locator(gate("jobs")).getByTestId("tested-count")).toHaveText("2 principles tested by this release.");
  await expect(page.locator(gate("jobless-claims")).getByTestId("tested-count")).toHaveText("1 principle tested by this release.");
  for (const id of ["jolts", "ppi", "fomc"]) await expect(page.locator(gate(id))).toHaveCount(0);
  // Nothing of the claims is on the page until Show: the statement would hand over the direction for the cards.
  await expect(page.getByTestId("event-tested").first()).toBeHidden();

  const cpi = page.locator(gate("cpi"));
  await cpi.getByTestId("tested-show").click();
  await expect(cpi.getByTestId("event-tested")).toBeVisible();
  await expect(cpi.getByTestId("event-tested")).toBeFocused();
  await expect(cpi.getByTestId("tested-bar")).toBeHidden();
  // Only this release opened; the others still wait.
  await expect(page.locator(gate("jobs")).getByTestId("event-tested")).toBeHidden();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("mca.revealed"))) ?? "{}")[DAY]).toEqual(["release:CPI"]);
  const results = await new AxeBuilder({ page }).include("[data-testid=events-band]").withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);

  await page.reload();
  await openReleases(page);
  await expect(page.locator(gate("cpi")).getByTestId("event-tested")).toBeVisible();
  await expect(page.locator(gate("jobs")).getByTestId("event-tested")).toBeHidden();
});

test("an event can always be practised: beside Show while its chain waits, on a line of its own once it is open", async ({ page }) => {
  const link = page.getByRole("link", { name: /^Name the usual moves/ }); // only the one in view: a hidden link has no role
  const chain = page.getByTestId("event-chain");
  /** The line in the open panel: one link, right above the chain, to this event's own page. */
  const ownLine = async () => {
    await expect(link).toHaveText(["Name the usual moves"]);
    await expect(link).toHaveAttribute("href", `/days/${DAY}/practice/cpi-2026-02-25`);
    // Both places in one look: the panel may still be moving to the chain.
    const gap = await chain.evaluate((c) => c.getBoundingClientRect().top - c.parentElement!.querySelector("[data-testid=practise-line]")!.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(32);
  };
  await page.goto(`${URL}?event=cpi-2026-02-25`);
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(link).toHaveText(["Name the usual moves first"]);
  await expect(chain).toBeHidden();
  await page.getByTestId("detail-panel").getByTestId("why-show").click();
  await expect(chain).toBeVisible();
  await ownLine();

  // Every card of the day shown, and not its story by its own button: the day is open, and the event still asks.
  await page.evaluate((day) => {
    const cards = JSON.parse(document.querySelector("[data-day]")!.getAttribute("data-day-cards")!) as string[];
    localStorage.setItem("mca.revealed", JSON.stringify({ [day]: cards }));
  }, DAY);
  await page.reload();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(chain).toBeVisible();
  await ownLine();
  await link.click();
  await expect(page.getByRole("heading", { level: 2, name: "Name the usual moves" })).toBeVisible();

  await practiceOff(page);
  await page.goto(`${URL}?event=cpi-2026-02-25`);
  await expect(chain).toBeVisible();
  await ownLine();
});

test("a practice answer is kept for the visit: the draft and the reply on Back, emptied by its own link or a reload, never stored", async ({ page }) => {
  const words = page.getByLabel(/^Say why/), markets = page.getByTestId("practise-market"), answer = page.getByTestId("practise-answer");
  const PICKED = ["Up", "Down", "Little change", "Could go either way", "Down", "Up"];
  const picked = () => page.locator('[data-testid="practise-form"] input[type=radio]:checked').evaluateAll((all) => all.map((r) => r.closest("label")!.textContent!.trim()));
  await practiceOff(page);
  const toEvent = async (id: string) => {
    await page.goBack();
    await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
    await page.getByTestId("detail-close").click();
    await expect(page.locator("dialog.detail")).toHaveCount(0);
    await page.locator(`${row(id)} .event-row__name`).click();
    await page.getByTestId("practise-line").click();
    await expect(page).toHaveURL(new RegExp(`/practice/${id}-2026-02-25$`));
  };
  await page.goto(`${URL}?event=cpi-2026-02-25`);
  await page.getByTestId("practise-line").click();
  await words.fill("Cooler prices");
  await markets.nth(0).getByLabel("Up", { exact: true }).check();
  await markets.nth(1).getByLabel("Down", { exact: true }).check();
  // Before it is sent: Back and Forward find it as it stood.
  await page.goBack();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await page.goForward();
  await expect(words).toHaveValue("Cooler prices");
  expect(await picked()).toEqual(["Up", "Down"]);
  // Another event has its own, empty; and it keeps nothing of this one.
  await toEvent("jobless-claims");
  await expect(words).toHaveValue("");
  expect(await picked()).toEqual([]);
  await words.fill("Fewer claims");

  await toEvent("cpi");
  for (const [i, p] of PICKED.entries()) await markets.nth(i).getByLabel(p, { exact: true }).check();
  await page.getByRole("button", { name: "Show how it went" }).click();
  await expect(answer.getByRole("heading", { name: "Your answer beside the day" })).toBeFocused();
  const said = await answer.innerText();
  expect(said).toContain("Your answer is not saved: reloading or closing this page empties it.");
  await toEvent("cpi");
  await expect(answer).toBeVisible();
  expect(await answer.innerText()).toBe(said);
  // Not one that just arrived: the reader's place is their own.
  await expect(answer.getByRole("heading", { name: "Your answer beside the day" })).not.toBeFocused();
  expect(await page.evaluate(() => [Object.keys(localStorage).filter((k) => k !== "mca.hideWhy"), Object.keys(sessionStorage)].flat().filter((k) => (localStorage.getItem(k) ?? sessionStorage.getItem(k) ?? "").includes("Cooler")))).toEqual([]);

  await answer.getByRole("link", { name: "Answer again, from empty" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Name the usual moves" })).toBeFocused();
  await expect(answer).toHaveCount(0);
  await expect(words).toHaveValue("");
  expect(await picked()).toEqual([]);
  // This event's only.
  await toEvent("jobless-claims");
  await expect(words).toHaveValue("Fewer claims");
  await page.reload();
  await expect(words).toHaveValue("");
});

test("the lines: the library's words, fired as the board says it, not fired with the analyst's reason", async ({ page }) => {
  await practiceOff(page);
  await page.goto(URL);
  await openReleases(page);
  const lines = (id: string) => page.locator(`${gate(id)} [data-testid=event-tested] > li`);
  await expect(lines("cpi")).toHaveText(CPI_LINES);
  await expect(lines("jobs")).toHaveText(JOBS_LINES);
  await expect(lines("jobless-claims")).toHaveText(CLAIMS_LINES);
  await expect(lines("cpi").first().getByRole("link")).toHaveAttribute("href", "/principles?claim=cpi_hot_2y_up");
  // A link to a release with no event today draws nothing, and no claim is ever shown by its id.
  await expect(page.getByTestId("events-band")).not.toContainText("retail_weak_xly_under");
  await expect(page.getByTestId("events-band")).not.toContainText("no first print stored");
  await expect(page.getByTestId("events-band")).not.toContainText("cpi_very_hot_2y_up");
});

test("practice off: the lines show outright, with no count and no Show", async ({ page }) => {
  await practiceOff(page);
  await page.goto(URL);
  await openReleases(page);
  await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
  for (const id of ["cpi", "jobs", "jobless-claims"]) {
    await expect(page.locator(gate(id)).getByTestId("event-tested")).toBeVisible();
    await expect(page.locator(gate(id)).getByTestId("tested-bar")).toBeHidden();
  }
});

test("with only the head script, Show still opens a release's lines", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(BUNDLE, (r) => r.abort());
  await page.goto(URL);
  // The line opens natively: no script needed.
  await openReleases(page);
  const claims = page.locator(gate("jobless-claims"));
  await expect(claims.getByTestId("event-tested")).toBeHidden();
  await claims.getByTestId("tested-show").click();
  await expect(claims.getByTestId("event-tested")).toBeVisible();
  await expect(claims.getByTestId("tested-bar")).toBeHidden();
  expect(errors).toEqual([]);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("nothing is held back: every release's lines show, with no Show", async ({ page }) => {
    await page.goto(URL);
    await openReleases(page);
    for (const id of ["cpi", "jobs", "jobless-claims"]) {
      await expect(page.locator(gate(id)).getByTestId("event-tested")).toBeVisible();
      await expect(page.locator(gate(id)).getByTestId("tested-bar")).toBeHidden();
    }
    await expect(page.locator(`${gate("cpi")} [data-testid=event-tested] > li`)).toHaveCount(3);
  });
});

test("the board that could not look: one quiet line, never the error, and no release draws a gate", async ({ page }) => {
  await page.goto(`${ERROR}/days/${DAY}`);
  await expect(page.getByTestId("links-error")).toHaveText("Principles tested: not available.");
  await expect(page.getByTestId("links-error")).toHaveCount(1);
  await expect(page.getByTestId("tested-gate")).toHaveCount(0);
  await expect(page.getByTestId("events-band")).not.toContainText("KeyError");
  // The rest of the band is the same day's.
  await expect(page.locator(row("cpi")).getByTestId("surprise-row")).toHaveCount(2);
});

test("the band fits: no sideways scroll, and the screen reader hears each series once", async ({ page }) => {
  await page.goto(URL);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // The track and the visible text are hidden from assistive tech; the one sentence carries the row.
  await expect(page.locator(".srow__svg[aria-hidden=true]")).toHaveCount(5);
  await expect(page.locator(".srow__text[aria-hidden=true]")).toHaveCount(6);
  await expect(page.locator(`${row("jobless-claims")} [data-series=ICSA] .visually-hidden`)).toHaveText(
    "Initial jobless claims: 246,000 claims against a stand-in of 203,510 claims, 42,490 claims above the stand-in. 8.5 typical surprises, past the drawn scale.");
  const results = await new AxeBuilder({ page }).include("[data-testid=events-band]").withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);
});

// The board's deliberate degenerate case: claims_up_2y_down's since-added base rate is exactly 0, so p is not given
// and the board says why. Read from the fixture's "links" row.
const P_REASON = (() => {
  const board = (eventsLib.library_board as { case?: string; board: { entries: { id: string; since_added?: { p_value_reason?: string | null } }[] } }[])
    .find((r) => r.case === "links")!.board;
  return stored(board.entries.find((e) => e.id === "claims_up_2y_down")!.since_added!.p_value_reason, "since_added.p_value_reason");
})();

test("where a p-value would be and none is given, the board's reason, once; arrived at by a click from the index", async ({ page }) => {
  await page.goto(`${EVENTS}/principles`);
  await page.locator("[data-testid=claim-row][data-claim=claims_up_2y_down]").getByRole("link", { name: /^Principle: / }).click();
  await expect(page).toHaveURL(/\/principles\?claim=claims_up_2y_down$/);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("p-reason")).toHaveText(`Since added, no p-value: ${P_REASON}.`);
  await expect(panel.getByTestId("p-reason")).toHaveCount(1);
  // No p is printed for since added.
  await expect(panel.getByText(/Since added: p = /)).toHaveCount(0);
});

// The links_sides row: CPI and the jobs report each have two fired lines whose sizes differ from the stored history.
const SIDES = "http://localhost:3116";
const SIDES_SIZE_TEXT = stored((eventsLib.library_board as { case?: string; board: { today_size_text?: string } }[])
  .find((r) => r.case === "links_sides")!.board.today_size_text, "links_sides today_size_text");

for (const arrival of ["a full load", "a click from the days list"] as const) {
  test(`each release with a sides line carries the size text in its own gate, opened in either order; by ${arrival}`, async ({ page }) => {
    if (arrival === "a full load") await page.goto(`${SIDES}/days/${DAY}`);
    else {
      await page.goto(`${SIDES}/days`);
      await page.locator(`a.day-link[href="/days/${DAY}"]`).click();
      await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
    }
    await openReleases(page);
    const cpi = page.locator(gate("cpi"));
    const jobs = page.locator(gate("jobs"));
    const claims = page.locator(gate("jobless-claims"));
    // Practice on: nothing of it shows until its release is opened.
    await expect(page.getByTestId("today-size-text")).toHaveCount(2);
    for (const g of [cpi, jobs, claims]) await expect(g.getByTestId("event-tested")).toBeHidden();

    // The later release first: its own gate holds the rule, so it never shows the line without it.
    await jobs.getByTestId("tested-show").click();
    await expect(jobs.getByTestId("sides-differ")).toHaveText([SIDES_RELEASE, SIDES_RELEASE]);
    await expect(jobs.getByTestId("today-size-text")).toBeVisible();
    await expect(jobs.getByTestId("today-size-text")).toHaveText(SIDES_SIZE_TEXT);
    await expect(cpi.getByTestId("event-tested")).toBeHidden();

    await cpi.getByTestId("tested-show").click();
    await expect(cpi.getByTestId("sides-differ")).toHaveText([SIDES_RELEASE, SIDES_RELEASE]);
    await expect(cpi.getByTestId("today-size-text")).toBeVisible();
    await expect(cpi.getByTestId("today-size-text")).toHaveText(SIDES_SIZE_TEXT);
    // The not-fired CPI line has no sides line: two of its three lines carry one.
    await expect(cpi.locator("[data-testid=event-tested] > li")).toHaveCount(3);

    // A release with no sides line shows neither.
    await claims.getByTestId("tested-show").click();
    await expect(claims.getByTestId("event-tested")).toBeVisible();
    await expect(claims.getByTestId("sides-differ")).toHaveCount(0);
    await expect(claims.getByTestId("today-size-text")).toHaveCount(0);
  });
}
