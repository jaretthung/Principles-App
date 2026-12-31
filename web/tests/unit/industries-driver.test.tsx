import { withoutPopovers } from "./text";
import { stored } from "../stored";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ind from "@/fixtures/industries.json";
import ind4 from "@/fixtures/industries-v4.json";
import spansFixture from "@/fixtures/industries-spans-synthetic.json";
import {
  DRIVERS, columnHistory, driverAmount, driverGroups, driverTodayText, driverTypicalText, greyRule, hasDriverView, levelsWords, rarityAt, rarityWords, sensState,
  type Fund, type IndustryBoard,
} from "@/lib/industries";
import { mediumDate, num } from "@/lib/format";

// The driver view and the ratios' year (industries/4: driver_moves, per_typical, typical_text, levels_1y, read_as),
// drawn from fixtures/industries-v4.json. Every group and count is worked out from the fixture, never typed in.

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ board: null as unknown }));
vi.mock("@/lib/boards-read", () => ({
  readIndustries: async () => ({ state: "ok", value: { date: "2024-12-03", board: read.board } }),
}));
vi.mock("@/lib/briefs", () => ({ listBriefDates: async () => [], briefCardRefs: async () => [] }));

const v4 = ind4.industry_board[0]!.board as unknown as IndustryBoard;
const v3 = ind.industry_board[0]!.board as unknown as IndustryBoard;

async function page(b: unknown, sp: Record<string, string> = {}) {
  read.board = b;
  const { default: IndustriesPage } = await import("@/app/industries/page");
  return renderToStaticMarkup(await IndustriesPage({ searchParams: Promise.resolve(sp) }));
}
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("which boards get the driver view", () => {
  it("industries/4 with driver_moves only", () => {
    expect(hasDriverView(v4)).toBe(true);
    expect(hasDriverView(v3)).toBe(false);
    expect(hasDriverView({ ...v4, driver_moves: undefined })).toBe(false);
    expect(hasDriverView({ ...v3, driver_moves: v4.driver_moves })).toBe(false);
  });
});

describe("a driver's amounts and its head line", () => {
  it("bp to one place, % to two, any other unit after a space", () => {
    expect(driverAmount(1, "bp")).toBe("+1.0 bp");
    expect(driverAmount(0.4, "bp")).toBe("+0.4 bp");
    expect(driverAmount(3.2, "bp", false)).toBe("3.2 bp");
    expect(driverAmount(-0.86, "%")).toBe("−0.86%");
    expect(driverAmount(-0.06, "percentage points")).toBe("−0.06 percentage points");
    expect(driverAmount(1.03, "%", false)).toBe("1.03%");
    expect(driverAmount(null, "%")).toBe("n/a");
    expect(driverAmount(Number.NaN, "bp")).toBe("n/a");
    expect(driverAmount(-0.06, "%")).toBe("−0.06%");
  });

  it("today's change, a stale one with its own date, a missing one with the board's reason", () => {
    for (const d of DRIVERS) {
      const m = v4.driver_moves![d]!;
      const said = driverTodayText(v4, d);
      if (typeof m.change !== "number") {
        const why = v4.missing!.find((x) => "driver" in x && x.driver === d) as { reason: string } | undefined;
        expect(said).toBe(`Its latest daily change: not available${why ? `, ${why.reason.replace(/\.$/, "")}` : ""}.`);
      } else if (m.stale) {
        expect(said).toBe(`Its latest daily change, from ${mediumDate(m.observed!).replace(/, \d{4}$/, "")}: ${driverAmount(m.change, m.unit)}.`);
      } else {
        expect(said).toBe(`Its daily change on ${mediumDate(v4.asof).replace(/, \d{4}$/, "")}: ${driverAmount(m.change, m.unit)}.`);
      }
    }
    // The fixture holds one of each.
    expect(DRIVERS.filter((d) => v4.driver_moves![d]!.stale === true).length).toBeGreaterThan(0);
    expect(DRIVERS.filter((d) => typeof v4.driver_moves![d]!.change !== "number").length).toBeGreaterThan(0);
  });

  it("a stale change from another year keeps its year", () => {
    const b = { ...v4, driver_moves: { ...v4.driver_moves, y10: { ...v4.driver_moves!.y10!, observed: "2023-12-29", stale: true } } };
    expect(driverTodayText(b, "y10")).toBe("Its latest daily change, from Dec 29, 2023: +1.0 bp.");
  });

  it("a stale change with no date says no date, never the board's, and is logged", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const b = { ...v4, driver_moves: { ...v4.driver_moves, y10: { ...v4.driver_moves!.y10!, observed: null, stale: true } } } as IndustryBoard;
    expect(driverTodayText(b, "y10")).toBe("Its latest daily change: +1.0 bp.");
    expect(warn).toHaveBeenCalledWith("[industries] driver y10: stale with no observed date");
    warn.mockRestore();
  });

  it("a change over two sessions says so, in the board's stored words, for that driver only", async () => {
    const b = spansFixture.industry_board[0]!.board as unknown as IndustryBoard;
    const note = (html: string) => /data-testid="driver-spans[a-z-]*">([^<]*)</.exec(html)?.[1];
    const html = await page(b, { driver: "y10" });
    // Each after what it is about: the change, then the typical day's move it is read against.
    expect(html).toContain(
      '+12.2 bp.</p><p class="quiet-line" data-testid="driver-spans">This change covers 2 sessions: no 10-year Treasury yield is stored for Dec 2.</p><p data-testid="driver-typical">');
    expect(html).toMatch(/data-testid="driver-typical">[^<]*<\/p><p class="quiet-line" data-testid="driver-spans-size">The change’s size is measured against a history of mostly one-session changes; this change covers 2 sessions\.</);
    for (const d of DRIVERS.filter((x) => x !== "y10")) expect(note(await page(b, { driver: d })), d).toBeUndefined();
    // A board stored before the analyst recorded it says nothing about it.
    for (const d of DRIVERS) expect(note(await page(v4, { driver: d })), d).toBeUndefined();
  });

  it("the key names the fitted figure in the board's unit, or says the unit is not given", async () => {
    const key = (html: string) => text(html.split('data-testid="driver-key"')[1]!.split("</p>")[0]!);
    expect(key(await page(v4, { driver: "oil", window: "60" }))).toContain(`Under it, the fitted figure in ${v4.units.oil} and its r²`);
    const bare = { ...v4, units: { ...v4.units, oil: undefined } } as unknown as IndustryBoard;
    expect(key(await page(bare, { driver: "oil", window: "60" }))).toContain("Under it, the fitted figure (unit not given) and its r²");
  });

  it("the typical move over the window; too few sessions said with the counts; none said plainly", () => {
    const oil = v4.driver_moves!.oil!;
    const t = oil.typical.w250!;
    expect(driverTypicalText(v4, "oil", "w250")).toBe(`A typical day’s move over the past year (${num(t.n, 0)} sessions): ${driverAmount(t.value, "%", false)}.`);
    const few = { ...v4, driver_moves: { ...v4.driver_moves, oil: { ...oil, typical: { ...oil.typical, w250: { value: null, n: 139, min_n: 150, too_few: true } } } } };
    expect(driverTypicalText(few, "oil", "w250")).toBe("A typical day’s move over the past year: too few sessions (139 sessions, 150 needed).");
    expect(driverTypicalText({ ...v4, driver_moves: {} }, "oil", "w60")).toBe("A typical day’s move over this window: not available.");
  });
});

describe("the funds for one driver, in three groups", () => {
  for (const d of DRIVERS) {
    for (const w of ["w60", "w250"] as const) {
      it(`${d}, ${w}: by the board's flag and the sign of per_typical, every fund once`, () => {
        const rule = greyRule(v4);
        const g = driverGroups(v4, d, w);
        const pt = (f: Fund) => f.sens?.[w]?.[d]?.per_typical as number;
        const clear = v4.funds.filter((f) => sensState(f.sens?.[w]?.[d], rule) === "clear");
        expect(g.rise.map((r) => r.fund.ticker)).toEqual(clear.filter((f) => pt(f) > 0).sort((a, b) => pt(b) - pt(a)).map((f) => f.ticker));
        expect(g.fall.map((r) => r.fund.ticker)).toEqual(clear.filter((f) => pt(f) < 0).sort((a, b) => pt(a) - pt(b)).map((f) => f.ticker));
        expect(g.rise.length + g.fall.length + g.none.length).toBe(v4.funds.length);
        // No link: grey first, then too few, then not available.
        const order = { grey: 0, few: 1, na: 2 } as Record<string, number>;
        const ranks = g.none.map((r) => order[r.state]);
        expect(ranks).toEqual([...ranks].sort((a, b) => a! - b!));
      });
    }
  }

  it("a figure that stands out with no side goes with no link, and is reported", () => {
    const f = v4.funds.find((x) => x.sens?.w250?.oil?.beta_within_2se === false)!;
    const zero = { ...f, sens: { ...f.sens, w250: { ...f.sens!.w250, oil: { ...f.sens!.w250!.oil!, per_typical: 0 } } } } as Fund;
    const odd: string[] = [];
    const g = driverGroups({ ...v4, funds: [zero] }, "oil", "w250", (why) => odd.push(why));
    expect(g.none.map((r) => r.fund.ticker)).toEqual([f.ticker]);
    expect(odd).toEqual([`${f.ticker}: a figure that stands out with per_typical 0`]);
  });

  // "clear" is a stored verdict that a link was detected: the page never files such a fund under "No detectable link"
  // because of how its figure prints. A figure that prints as 0.000% keeps the side of its stored sign (its cell is
  // uncoloured, lib/industries.ts signAttr); the board stores no direction of its own to group by.
  it("a clear fund whose figure prints as 0.000% keeps its stored side, never no link", () => {
    const f = v4.funds.find((x) => x.sens?.w250?.oil?.beta_within_2se === false)!;
    const at = (per_typical: number) => ({ ...f, sens: { ...f.sens, w250: { ...f.sens!.w250, oil: { ...f.sens!.w250!.oil!, per_typical } } } }) as Fund;
    const sides = (x: number) => {
      const odd: string[] = [];
      const g = driverGroups({ ...v4, funds: [at(x)] }, "oil", "w250", (why) => odd.push(why));
      expect(g.rise.concat(g.fall).every((r) => r.state === "clear")).toBe(true);
      expect(odd).toEqual([]);
      return [g.rise.length, g.fall.length, g.none.length];
    };
    expect(sides(0.0004)).toEqual([1, 0, 0]);
    expect(sides(-0.0004)).toEqual([0, 1, 0]);
    expect(sides(0.0005)).toEqual([1, 0, 0]);
    expect(sides(-0.0005)).toEqual([0, 1, 0]);
  });
});

describe("a ratio's year of levels", () => {
  it("its first and last stored levels on the board's sessions; nothing when they don't line up", () => {
    const r = v4.ratios.find((x) => Array.isArray(x.levels_1y))!;
    const s = v4.sessions_250!;
    const idx = r.levels_1y!.flatMap((v, i) => (typeof v === "number" ? [i] : []));
    expect(levelsWords(r, v4)).toBe(
      `From ${num(r.levels_1y![idx[0]!], 4)} on ${mediumDate(s[idx[0]!]!)} to ${num(r.levels_1y![idx.at(-1)!], 4)} on ${mediumDate(s[idx.at(-1)!]!)}.`,
    );
    expect(levelsWords({ ...r, levels_1y: r.levels_1y!.slice(1) }, v4)).toBeNull();
    expect(levelsWords({ ...r, levels_1y: s.map(() => null) }, v4)).toBeNull();
    expect(levelsWords({ ...r, levels_1y: undefined }, v4)).toBeNull();
  });
});

describe("a shared history counts only funds on the current price basis", () => {
  it("two funds share a length but one is on an old basis: not rankable", () => {
    const base = v3.funds.find((f) => !f.basis_stale && f.score?.d1)!;
    const sc = (n: number) => ({ ...base.score!.d1!, n_history: n, n_as_extreme: 1 });
    const funds = [
      { ...base, ticker: "A", score: { ...base.score, d1: sc(100) } },
      { ...base, ticker: "B", score: { ...base.score, d1: sc(100) }, basis_stale: "old" },
      { ...base, ticker: "C", score: { ...base.score, d1: sc(90) } },
    ] as unknown as Fund[];
    expect(columnHistory(funds, "d1").rankable).toBe(false);
    expect(columnHistory([...funds, { ...funds[0]!, ticker: "D" }], "d1").rankable).toBe(true);
  });
});

describe("the page", () => {
  it("industries/4: ratios, returns, by driver, all four drivers; a link to each under the heading", async () => {
    const html = await page(v4);
    const at = (id: string) => html.indexOf(`data-testid="${id}"`);
    expect(at("page-sections")).toBeGreaterThan(-1);
    expect(at("ratios")).toBeGreaterThan(at("page-sections"));
    expect(at("returns")).toBeGreaterThan(at("ratios"));
    expect(at("by-driver")).toBeGreaterThan(at("returns"));
    expect(at("sensitivities")).toBeGreaterThan(at("by-driver"));
    const nav = html.split('data-testid="page-sections"')[1]!.split("</nav>")[0]!;
    expect([...nav.matchAll(/href="([^"]+)">([^<]+)</g)].map((m) => [m[1], m[2]])).toEqual([
      ["#ratios-title", "Signal ratios"], ["#returns-title", "Returns"], ["#driver-title", "By driver"], ["#sens-title", "All four drivers at once"],
    ]);
    for (const id of ["ratios-title", "returns-title", "driver-title", "sens-title"]) expect(html).toContain(`id="${id}"`);
    expect(text(html)).toContain("All four drivers at once");
    expect(text(html)).toContain(stored(v4.typical_text, "typical_text"));
    expect(text(html)).toContain(stored(v4.read_as_note, "read_as_note"));
  });

  it("each fund's figure per typical move at its stored three places, beside its own day", async () => {
    const html = await page(v4, { driver: "oil" });
    const g = driverGroups(v4, "oil", "w250");
    const f = g.rise[0]!;
    const row = html.split('data-testid="by-driver"')[1]!.split(`data-ticker="${f.fund.ticker}"`)[1]!.split("</tr>")[0]!;
    const pt = f.sens!.per_typical!;
    expect(text(row)).toContain(`${pt < 0 ? "−" : "+"}${Math.abs(pt).toFixed(3)}%`);
  });

  it("too few sessions for the window: the head line says so and there are no groups at all", async () => {
    const y10 = v4.driver_moves!.y10!;
    const few = { ...v4, driver_moves: { ...v4.driver_moves, y10: { ...y10, typical: { ...y10.typical, w250: { value: null, n: 139, min_n: 150, too_few: true } } } } };
    const view = (await page(few)).split('data-testid="by-driver"')[1]!.split('data-testid="sensitivities"')[0]!;
    expect(text(view)).toContain("too few sessions (139 sessions, 150 needed)");
    expect(text(view)).toContain("Funds’ figures for this driver need more sessions in this window.");
    expect(text(view)).not.toContain("Every fund has too few sessions");
    for (const id of ["driver-table", "driver-none", "driver-key", "driver-empty"]) expect(view).not.toContain(`data-testid="${id}"`);
    expect(text(view)).not.toMatch(/None over this window|Tended to|No detectable link/);
    // The pickers stay, so the reader can move to the other window.
    expect(view).toContain('aria-label="Window, by driver"');
    expect(view).toContain('aria-label="Driver"');
    // Every fund too few with the typical move fine: on a driver whose typical over the past year is not too few.
    const ok = DRIVERS.find((d) => v4.driver_moves![d]!.typical.w250 && !v4.driver_moves![d]!.typical.w250!.too_few)!;
    const allFew = { ...v4, funds: v4.funds.map((f) => ({ ...f, sens: { ...f.sens, w250: { ...f.sens!.w250, [ok]: { beta: null, r2: null, n: 139, too_few: true } } } })) } as IndustryBoard;
    const allView = (await page(allFew, { driver: ok })).split('data-testid="by-driver"')[1]!.split('data-testid="sensitivities"')[0]!;
    for (const id of ["driver-table", "driver-none", "driver-key"]) expect(allView).not.toContain(`data-testid="${id}"`);
    expect(text(allView)).toContain("Every fund has too few sessions over this window.");
    expect(text(allView)).not.toContain("need more sessions in this window");
    expect(allView).toContain('aria-label="Window, by driver"');
    // The other window still has its groups.
    expect((await page(few, { window: "60" })).split('data-testid="by-driver"')[1]).toContain('data-testid="driver-table"');
    expect((await page(few, { window: "60" })).split('data-testid="by-driver"')[1]).not.toContain('data-testid="driver-too-few"');
  });

  it("no tally on the groups: only the hidden list's bare length on its fold", async () => {
    const view = text((await page(v4, { driver: "oil" })).split('data-testid="by-driver"')[1]!.split('data-testid="sensitivities"')[0]!);
    const g = driverGroups(v4, "oil", "w250");
    expect(view).toContain(`No detectable link over this window: ${g.none.length} funds`);
    expect(view).not.toMatch(/\d+ of \d+|%\s*of|percent/i);
    expect(view).not.toMatch(/Tended to (rise|fall) with it:? *\d/);
  });

  it("the driver asked for is the one shown; anything else is the 10-year yield", async () => {
    expect(await page(v4, { driver: "credit" })).toContain('data-driver="credit"');
    expect(text(await page(v4, { driver: "credit" }))).toContain(v4.driver_moves!.credit!.label);
    expect(await page(v4, { driver: "gold" })).toContain('data-driver="y10"');
  });

  it("industries/3: no driver view, the grid keeps its title, nothing per typical move", async () => {
    const html = await page(v3);
    expect(html).not.toContain('data-testid="by-driver"');
    expect(html).not.toContain('href="#driver-title"');
    expect(html).toContain('href="#sens-title">What each fund has moved with<');
    expect(text(html)).toContain("What each fund has moved with");
    expect(text(html)).not.toMatch(/typical move|per typical/i);
    // Its grid is the only view of these figures: never folded.
    expect(html).not.toContain('data-testid="sens-fold"');
    expect(html).toContain('data-testid="sens-table"');
  });

  it("industries/4: the grid's key, legend and table in one fold, closed in the server's HTML; heading, label and window outside", async () => {
    const html = await page(v4);
    const sens = html.split('data-testid="sensitivities"')[1]!;
    const [before, fold] = [sens.split('<details id="sens-fold"')[0]!, sens.split('<details id="sens-fold"')[1]!];
    // Closed as served: the script after the summary opens it on a wide screen before the first paint.
    expect(fold.split(">")[0]).not.toMatch(/\bopen\b/);
    expect(text(`<summary${fold.split("<summary")[1]!.split("</summary>")[0]!}`).trim()).toBe("Show the table for every fund");
    expect(fold.split("</summary>")[1]!.trimStart().startsWith("<script>")).toBe(true);
    expect(fold).toContain("(min-width: 48rem)");
    for (const id of ["sens-legend", "sens-how", "sens-rule", "sens-table"]) expect(fold).toContain(`data-testid="${id}"`);
    for (const id of ["sens-title", "sens-label"]) expect(before).toMatch(new RegExp(`(id|data-testid)="${id}"`));
    expect(before).toContain('aria-label="Window"');
    // One copy of the table on the page.
    expect(html.split('data-testid="sens-table"').length).toBe(2);
  });
});

describe("the rarity mark (How unusual, industries/4)", () => {
  it("sits at the stored percentile alone; none without one; out of range is logged, not drawn", () => {
    const odd: string[] = [];
    expect(rarityAt({ percentile: 0.425, n_history: 2520, n_as_extreme: 1449 })).toBe(0.425);
    // Never the count over its history, even where the two disagree.
    expect(rarityAt({ percentile: 0.9, n_history: 100, n_as_extreme: 50 })).toBe(0.9);
    expect(rarityAt({ percentile: null, n_history: 2520, n_as_extreme: 1449 })).toBeNull();
    expect(rarityAt(undefined)).toBeNull();
    expect(rarityAt({ percentile: 76.3, n_history: 2520 }, (w) => odd.push(w))).toBeNull();
    expect(odd).toEqual(["percentile 76.3 outside 0 to 1"]);
    expect([0, 0.425, 0.7631, 0.995, 1].map(rarityWords)).toEqual(["0th percentile", "42nd percentile", "76th percentile", "99th percentile", "100th percentile"]);
    // Stored values a bare floor of p × 100 gets wrong in floating point.
    expect([0.29, 0.57, 0.58].map(rarityWords)).toEqual(["29th percentile", "57th percentile", "58th percentile"]);
  });

  it("each scored cell carries its mark at the stored percentile, with score_text verbatim as the legend; the hidden words say it", async () => {
    const html = await page(v4, { view: "unusual" });
    const returns = html.split('data-testid="returns"')[1]!.split('data-testid="by-driver"')[0]!;
    const f = v4.funds.find((x) => typeof x.score?.d20?.percentile === "number")!;
    const row = returns.split(`data-ticker="${f.ticker}"`)[1]!.split("</tr>")[0]!;
    const at = f.score!.d20!.percentile!;
    expect(row).toContain(`data-at="${at}"`);
    expect(row).toContain(`left:${at * 100}%`);
    expect(text(row)).toContain(rarityWords(at));
    const key = returns.split('data-testid="rarity-key"')[1]!;
    expect(text(key)).toContain("Under each count, a line from 0 to 100 with a mark at its percentile");
    expect(text(key.split('data-testid="score-text"')[1]!.split("</p>")[0]!).replace(/^>/, "").trim()).toBe(v4.score_text);
    // No tally and no share worked out from a count.
    expect(text(key)).not.toMatch(/\d+ of \d+/);
  });

  it("the overlap note only where score_text is not shown: it would say the same thing twice", async () => {
    const returnsOf = (html: string) => html.split('data-testid="returns"')[1]!.split('data-testid="by-driver"')[0]!;
    expect(returnsOf(await page(v4, { view: "unusual" }))).not.toContain('data-testid="overlap-note"');
    expect(returnsOf(await page({ ...v4, score_text: null }, { view: "unusual" }))).toContain('data-testid="overlap-note"');
  });

  it("only in the How unusual view, and only on a board that says what a percentile is", async () => {
    expect(await page(v4)).not.toContain('data-testid="rarity"');
    expect(await page({ ...v4, score_text: null }, { view: "unusual" })).not.toContain('data-testid="rarity');
    expect(await page(v3, { view: "unusual" })).not.toContain('data-testid="rarity');
  });
});
