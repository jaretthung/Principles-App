import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { referenceSections } from "@/components/Context";
import fixtures from "@/fixtures/briefs.json";
import { reactionTables, sharedWords } from "@/lib/reactions";
import type { CalendarEvent, DataPack, Reaction } from "@/lib/types";

const DAY = "2024-12-03", BEFORE = "2024-12-02";
type Made = { id?: number; key: string; name?: string; date?: string | null; timing?: string | null; time?: string | null; figures?: [number | null, number | null, number | null]; unit?: string };
const FIGURES: [number | null, number | null, number | null] = [0.001, 0.004, null];

/** Two rows per event, SPY and TLT, all made up. */
const rowsOf = ({ id, key, date = DAY, timing = "pre", figures = FIGURES }: Made): Reaction[] => ["SPY", "TLT"].map((ticker) => ({
  event_id: id, event_key: key, date, ticker, ...(timing === null ? {} : { timing }), r_30m: figures[0], r_close: figures[1], r_next_day: figures[2],
}));
const eventOf = ({ id, key, name, date = DAY, time, unit }: Made): CalendarEvent => ({ id, event_key: key, name, date, time_et: time, unit });
const tablesOf = (made: Made[], held?: ReadonlySet<string>) =>
  reactionTables(made.flatMap(rowsOf), made.map(eventOf), held).map((t) => t.events.map((e) => `${e.key} ${e.date}`));
const keys = (made: Made[], held?: ReadonlySet<string>) => tablesOf(made, held).map((t) => t.map((k) => k.split(" ")[0]));

describe("one reaction table per window", () => {
  it("joins what came out before the same open, and what came out after the same close; the two stay two", () => {
    expect(keys([
      { id: 1, key: "CPI" }, { id: 2, key: "EARNINGS:AAA", date: BEFORE, timing: "post" }, { id: 3, key: "EARNINGS:BBB" },
      { id: 4, key: "EARNINGS:CCC", date: BEFORE, timing: "post" },
    ])).toEqual([["CPI", "EARNINGS:BBB"], ["EARNINGS:AAA", "EARNINGS:CCC"]]);
    // The same evening and the next morning end at one close and can hold the same figures: still two windows.
    expect(keys([{ id: 1, key: "CPI" }, { id: 2, key: "EARNINGS:AAA", timing: "post" }])).toHaveLength(2);
  });
  it("never joins on equal figures: another day, or no timing or date on the row, stands alone", () => {
    expect(keys([{ id: 1, key: "CPI" }, { id: 2, key: "PPI", date: BEFORE }])).toHaveLength(2);
    expect(keys([{ id: 1, key: "CPI", timing: null }, { id: 2, key: "PPI", timing: null }])).toHaveLength(2);
    expect(keys([{ id: 1, key: "CPI", date: null }, { id: 2, key: "PPI", date: null }])).toHaveLength(2);
  });
  it("during the session joins only the same clock time, found by the event's id", () => {
    const at = (id: number, key: string, time: string | null, more: Partial<Made> = {}): Made => ({ id, key, timing: "during", time, ...more });
    expect(keys([at(1, "FOMC", "14:00"), at(2, "JOLTS", "10:00")])).toHaveLength(2);
    expect(keys([at(1, "UMICH_SENTIMENT", "10:00"), at(2, "JOLTS", "10:00")])).toEqual([["UMICH_SENTIMENT", "JOLTS"]]);
    expect(keys([at(1, "UMICH_SENTIMENT", null), at(2, "JOLTS", null)])).toHaveLength(2);
    // Results "during market hours" are stored as 12:00, which is a code and not a time.
    expect(keys([at(1, "EARNINGS:AAA", "12:00", { unit: "EPS" }), at(2, "EARNINGS:BBB", "12:00", { unit: "EPS" })])).toHaveLength(2);
    // No event with the row's id: no time, whatever another event of that name says.
    expect(reactionTables([...rowsOf(at(1, "FOMC", null)), ...rowsOf(at(2, "JOLTS", null))], [{ id: 8, event_key: "FOMC", time_et: "14:00" }, { id: 9, event_key: "JOLTS", time_et: "14:00" }])).toHaveLength(2);
  });
  it("unknown joins only unknown", () => {
    expect(keys([{ id: 1, key: "CPI", timing: "unknown" }, { id: 2, key: "PPI", timing: "unknown" }, { id: 3, key: "GDP" }])).toEqual([["CPI", "PPI"], ["GDP"]]);
  });
  it("one window with a figure that differs stays apart; an empty cell equals an empty cell", () => {
    expect(keys([{ id: 1, key: "CPI" }, { id: 2, key: "PPI", figures: [0.001, 0.0041, null] }])).toHaveLength(2);
    expect(keys([{ id: 1, key: "CPI" }, { id: 2, key: "PPI", figures: [null, 0.004, null] }])).toHaveLength(2);
    const [a, b] = [rowsOf({ id: 1, key: "CPI" }), rowsOf({ id: 2, key: "PPI" }).map(({ r_next_day: _, ...r }) => r as Reaction)];
    expect(reactionTables([...a, ...b], [])).toHaveLength(1);
    expect(reactionTables([...a, ...b.slice(1)], []), "an instrument missing from one").toHaveLength(2);
    expect(reactionTables([...a, ...b.reverse()], []), "the same rows in another order").toHaveLength(1);
  });
  it("a held-back price prints no figure, so it keeps nothing apart", () => {
    const made = [...rowsOf({ id: 1, key: "CPI" }), ...rowsOf({ id: 2, key: "PPI" }).map((r) => (r.ticker === "TLT" ? { ...r, r_close: null } : r))];
    expect(reactionTables(made, [])).toHaveLength(2);
    expect(reactionTables(made, [], new Set(["TLT"]))).toHaveLength(1);
  });
  it("one release on two days is two events", () => {
    expect(tablesOf([{ id: 1, key: "JOBLESS_CLAIMS" }, { id: 2, key: "JOBLESS_CLAIMS", date: BEFORE }])).toEqual([[`JOBLESS_CLAIMS ${DAY}`], [`JOBLESS_CLAIMS ${BEFORE}`]]);
    // The same with no ids on the rows.
    expect(tablesOf([{ key: "JOBLESS_CLAIMS" }, { key: "JOBLESS_CLAIMS", date: BEFORE }])).toHaveLength(2);
  });
  it("an event whose own rows disagree on the timing stands alone", () => {
    const split = rowsOf({ id: 1, key: "CPI" }).map((r, i) => (i === 1 ? { ...r, timing: "post" } : r));
    expect(reactionTables([...split, ...rowsOf({ id: 2, key: "PPI" })], [])).toHaveLength(2);
  });
  it("says what the events share in each kind of window", () => {
    const words = (more: Partial<Made>) => {
      const made = [{ id: 1, key: "CPI", ...more }, { id: 2, key: "PPI", ...more }];
      return sharedWords(reactionTables(made.flatMap(rowsOf), made.map(eventOf))[0]!);
    };
    expect(words({ timing: "during", time: "10:00" })).toEqual({ sentence: "These came out at the same time, so these prices cannot tell them apart.", caption: "Prices after what came out at 10:00 ET on Dec 3" });
    expect(words({ timing: "unknown" })).toEqual({ sentence: "These came out on the same day, with no time given, so these prices cannot tell them apart.", caption: "Prices after what came out on Dec 3, time not given" });
  });
});

describe("the reaction tables on the page", () => {
  const show = (made: Made[], more: Partial<DataPack> = {}) => {
    const pack = { ...fixtures.briefs.find((b) => b.data_pack.date === DAY)!.data_pack, reactions: made.flatMap(rowsOf), events_today: made.filter((m) => m.date !== BEFORE).map(eventOf), events_prior: made.filter((m) => m.date === BEFORE).map(eventOf), ...more } as unknown as DataPack;
    const html = renderToStaticMarkup(<>{referenceSections(pack, DAY).find((s) => s.id === "events")!.body}</>);
    return { html, captions: [...html.matchAll(/<caption[^>]*>(Prices[^<]*)<\/caption>/g)].map((m) => m[1]) };
  };
  it("a table of one keeps its caption, with its day only when that is not the page's, and no word on sharing", () => {
    const { html, captions } = show([{ id: 1, key: "JOBLESS_CLAIMS", name: "Weekly claims", time: "08:30" }, { id: 2, key: "JOBLESS_CLAIMS", name: "Weekly claims", time: "08:30", date: BEFORE }]);
    expect(captions).toEqual(["Prices after the Weekly claims release", "Prices after the Weekly claims release, Dec 2"]);
    expect(html).not.toContain("reaction-shared");
  });
  it("captions stay unique when a fault in the data splits one window", () => {
    const other: Partial<Made> = { figures: [0.002, 0.003, null] };
    const { captions } = show([{ id: 1, key: "CPI" }, { id: 2, key: "PPI" }, { id: 3, key: "GDP", ...other }, { id: 4, key: "PCE", ...other }]);
    expect(captions).toEqual(["Prices after what came out before the open on Dec 3 (1 of 2)", "Prices after what came out before the open on Dec 3 (2 of 2)"]);
  });
  it("names an event the pack does not list by what it is, never by its raw key", () => {
    const made: Made[] = [{ id: 1, key: "EARNINGS:AAA", date: BEFORE, timing: "post" }, { id: 2, key: "CPI", date: BEFORE, timing: "post" }, { id: 3, key: "ODD_ONE", date: BEFORE, timing: "post" }];
    const { html } = show(made, { events_prior: undefined });
    for (const s of ["AAA’s quarterly results: Dec 2, after the close", "Consumer prices (CPI): Dec 2, after the close", "A release: Dec 2, after the close"]) expect(html).toContain(`<li>${s}</li>`);
    expect(html).not.toMatch(/ODD_ONE|EARNINGS:/);
  });
  it("a joined table keeps the row of a held-back price, saying so", () => {
    const { html, captions } = show([{ id: 1, key: "CPI" }, { id: 2, key: "PPI" }], { data_quality: [{ ticker: "TLT", return: null, reason: "no close today" }] } as unknown as Partial<DataPack>);
    expect(captions).toHaveLength(1);
    expect(html.split('data-testid="reaction-held"')).toHaveLength(2);
  });
  it("the evening before and this morning share their close, said under the second table where the figures agree", () => {
    const SAME = "At the close these are the same prices as in the table above: both run from the last close to this one, so they cannot tell the two groups apart either.";
    const session = { prior_date: BEFORE };
    const pre: Made = { id: 1, key: "CPI", figures: [0.001, 0.004, null] }, post: Made = { id: 2, key: "GDP", date: BEFORE, timing: "post", figures: [null, 0.004, null] };
    const has = (made: Made[], more: Partial<DataPack> = { session }) => {
      const { html } = show(made, more), i = html.indexOf(SAME);
      return i < 0 ? 0 : html.slice(0, i).split("<table").length - 1;
    };
    expect(has([pre, post]), "under the second table").toBe(2);
    expect(has([post, pre]), "in either order").toBe(2);
    expect(has([pre])).toBe(0);
    expect(has([pre, { ...post, figures: [null, 0.0041, null] }]), "a figure that differs").toBe(0);
    expect(has([{ ...pre, figures: [null, null, null] }, { ...post, figures: [null, null, null] }]), "no figure at all").toBe(0);
    expect(has([pre, { ...post, date: DAY }]), "after this close, not the last one").toBe(0);
    expect(has([pre, post], { session: { prior_date: "2024-11-29" } }), "not the last close").toBe(0);
    expect(has([pre, post], { session: null })).toBe(0);
    expect(has([pre, { id: 3, key: "JOLTS", timing: "during", time: "10:00" }, post]), "not right above").toBe(0);
  });
});
