import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
import { getBrief } from "@/lib/briefs";
import { readRow } from "@/lib/morning";
import type { Brief } from "@/lib/types";
import { BriefTop } from "@/components/WrittenBrief";
import { noCause, writtenByCode, type Rendered } from "@/lib/written";
import { textOf } from "./text";
import { agendaExpected, dayOut, fitDay, morningOut, segText, type DayOut } from "@/lib/tutor/day-tools";
import { dataResult, makeRunTool, type ToolReaders } from "@/lib/tutor/tools";
import { TOOL_RESULT_MAX_CHARS } from "@/lib/tutor/turn";

const brief = async (date: string) => structuredClone((await getBrief(date))!) as Brief;
const editions = (JSON.parse(readFileSync("fixtures/morning-briefs.json", "utf8")) as { editions: Record<string, unknown>[] }).editions;
const MODEL = () => structuredClone(editions.find((e) => e.date === "2024-12-04")!) as Record<string, unknown> & { agenda: { items: Record<string, unknown>[] }; stories: unknown[] };
const okRead = (render: unknown) => readRow({ date: "2024-12-04", status: "ok", render });

/** A shown day with two stored card causes (one with its timing not confirmed), two none_found, and a stored day cause. */
const SHOWN = "2023-12-19";

describe("segText: the renderer's words, citations left out", () => {
  it("joins segments, drops citations and the space a dropped citation leaves before punctuation", () => {
    expect(segText([{ text: "Yields rose " }, { text: "[1]", format: "source", value: 1 }, { text: "." }])).toBe("Yields rose.");
    expect(segText([{ text: "Up " }, { text: "0.8%", format: "pct", path: "x" }, { text: " on the day" }])).toBe("Up 0.8% on the day");
    expect(segText([])).toBeNull();
    expect(segText([{ text: "[2]", format: "source", value: 2 }])).toBeNull();
  });
});

describe("get_day G1: absence is explicit, never omission", () => {
  it("a shown brief: stored causes as the page shows them; a none_found cause is {state:'none'}; every card has its cause key", async () => {
    const d = dayOut(await brief(SHOWN));
    expect(d.written).toBe("shown");
    expect(d.headline).toEqual(expect.any(String));
    expect(d.day_cause).toMatchObject({ state: "stored", label: "What drove the day", cause_type: "government_policy", basis: "reported" });
    const byId = new Map(d.cards.map((c) => [c.id, c]));
    expect(byId.get("own-way-smh")!.cause).toMatchObject({ state: "stored", basis: "reported", reported: expect.any(String) });
    expect(byId.get("own-way-xlv")!.cause).toEqual({ state: "none" });
    expect(byId.get("own-way-xlf")!.cause).toEqual({ state: "none" });
    for (const c of d.cards) expect(Object.keys(c).sort()).toEqual(["cause", "id", "name", "return", "ticker", "what_happened", "z"]);
  });

  it("a shown brief whose day cause is none_found: day_cause {state:'none'}", async () => {
    expect(dayOut(await brief("2024-12-03")).day_cause).toEqual({ state: "none" });
  });

  it("a brief written by code says so in the page's own words, so that no stored cause is not read as none found", async () => {
    const day = await brief("2024-12-03");
    const as = (fallback_reason: string | null): Brief => {
      const b = structuredClone(day);
      Object.assign(b.written!.rendered as object, { fallback_reason });
      return b;
    };
    expect(day.written!.rendered).toMatchObject({ written_by: "code", fallback_reason: "guard" });
    expect(dayOut(day).written_by_code).toBe(
      "Written by code, without the model, because a spending or safety limit stopped the model. No cause is given: this brief was written by code.");
    expect(dayOut(as("incomplete")).written_by_code).toBe(
      "Written by code, without the model, because the day’s data was incomplete. No cause was looked for: this brief was written by code.");
    // By design, on a day with nothing for the model to write about: the page gives no reason, and nobody looked.
    expect(dayOut(as(null)).written_by_code).toBe("No cause was looked for: this brief was written by code.");
    // Word for word what the page prints.
    for (const reason of ["guard", "incomplete", null]) {
      const b = as(reason), r = b.written!.rendered as Rendered;
      const page = textOf(renderToStaticMarkup(createElement(BriefTop, { brief: r, date: b.date })));
      const said = [writtenByCode(r), noCause(r)].filter((x) => x !== null);
      expect(said).toHaveLength(reason === null ? 1 : 2);
      for (const words of said) expect(page).toContain(words);
      expect(dayOut(b).written_by_code).toBe(said.join(" "));
    }
    // And it reaches the model through the tool's own output check.
    const run = makeRunTool({ brief: async () => day } as unknown as ToolReaders, { ownerRows: [], saves: 0 });
    const got = await run({ id: "1", name: "get_day", input: { date: day.date } } as never);
    expect(got.isError).toBeFalsy();
    expect((JSON.parse(got.content) as DayOut).written_by_code).toBe(dayOut(day).written_by_code);
  });

  it("written_by_code is null for the model's brief, for one the page withholds, and where there is none", async () => {
    expect(dayOut(await brief(SHOWN)).written_by_code).toBeNull();
    const held = await brief("2024-12-03");
    held.pack_hash = `sha256:${"0".repeat(64)}`;
    expect(dayOut(held)).toMatchObject({ written: "withheld", written_by_code: null });
    expect(dayOut({ ...held, written: null })).toMatchObject({ written: "none", written_by_code: null });
  });

  it("a brief the page withholds: 'withheld' everywhere it would have spoken, and none of its words", async () => {
    const shown = JSON.stringify(dayOut(await brief(SHOWN)));
    const b = await brief(SHOWN);
    b.pack_hash = `sha256:${"0".repeat(64)}`;
    const d = dayOut(b);
    expect(d.written).toBe("withheld");
    expect(d.headline).toBeNull();
    expect(d.summary).toBeNull();
    expect(d.day_cause).toEqual({ state: "withheld" });
    for (const c of d.cards) {
      expect(c.cause).toEqual({ state: "withheld" });
      expect(c.what_happened).toBeNull();
    }
    const said = JSON.parse(shown) as DayOut;
    const words = [said.headline, said.summary, ...said.cards.map((c) => (c.cause.state === "stored" ? c.cause.reported : null))].filter((x): x is string => !!x);
    expect(words.length).toBeGreaterThan(2);
    const json = JSON.stringify(d);
    for (const w of words) expect(json).not.toContain(w);
  });

  it("no written brief: 'none', and every cause {state:'none'}", async () => {
    const b = await brief(SHOWN);
    b.written = null;
    const d = dayOut(b);
    expect(d.written).toBe("none");
    expect(d.day_cause).toEqual({ state: "none" });
    expect(d.cards.every((c) => c.cause.state === "none")).toBe(true);
  });

  it("never the page's withheld parts: no check, label, candidates, past cases, split, news, sources or URL", async () => {
    const json = JSON.stringify(dayOut(await brief(SHOWN)));
    for (const k of ['"check"', '"label":"', "cause_candidates", "past_cases", "similar_trigger", '"split"', '"news"', '"sources"', "data_quality", "analogs", "http"]) {
      if (k === '"label":"') {
        // The day cause's label is the one label shown: "What drove the day".
        expect(json.match(/"label":"/g)?.length ?? 0).toBeLessThanOrEqual(1);
        continue;
      }
      expect(json).not.toContain(k);
    }
  });
});

describe("get_day G2: the page's qualifiers travel with their figures", () => {
  it("a cause whose timing the page says was not confirmed carries timing 'not_confirmed'; a fitting one null", async () => {
    const byId = new Map(dayOut(await brief(SHOWN)).cards.map((c) => [c.id, c]));
    expect(byId.get("volume-cper")!.cause).toMatchObject({ state: "stored", timing: "not_confirmed" });
    expect(byId.get("own-way-smh")!.cause).toMatchObject({ state: "stored", timing: null });
  });

  it("a Markets row from an earlier day is 'stale' with its date; one with no value is 'missing', with no figures", async () => {
    const b = await brief(SHOWN);
    const rows = (b.data_pack.display as { glance: { rows: Record<string, unknown>[] } }).glance.rows;
    const ok = dayOut(b).markets as { quality: string; as_of: string | null }[];
    expect(ok.every((r) => r.quality === "ok" && r.as_of === null)).toBe(true);
    const stale = rows.findIndex((r) => r.id === "DGS10");
    rows[stale] = { ...rows[stale]!, stale: true, observed: "2023-12-18" };
    const gone = rows.findIndex((r) => r.id === "RSP");
    rows[gone] = { ...rows[gone]!, missing: "no close for the day" };
    const m = dayOut(b).markets as { id: string; quality: string; as_of: string | null; level: string | null; change: string | null; z: number | null }[];
    expect(m.find((r) => r.id === "DGS10")).toMatchObject({ quality: "stale", as_of: "2023-12-18" });
    expect(m.find((r) => r.id === "RSP")).toEqual({ id: "RSP", name: "Equal weight", level: null, change: null, z: null, quality: "missing", as_of: null });
  });

  // Stored days whose last session but one has no VIX close (vix) or no 10-year yield (yields).
  const twoSessions = (name: string) => (JSON.parse(readFileSync(`fixtures/briefs-${name}-spans-synthetic.json`, "utf8")) as { briefs: Brief[] }).briefs[0]!;
  type Row = { id: string; change: string | null; z: number | null; quality: string; spans?: number; spans_reason?: string | null };

  const CAVEAT = "measured against a history of mostly one-session changes; this change covers 2 sessions";

  it("a change over more than one session carries the pack's count, its stored reason and its stored caveat; every other row is as it was", () => {
    const marked = (b: Brief) => (dayOut(b).markets as Row[]).filter((r) => Object.keys(r).some((k) => k.startsWith("spans")));
    expect(marked(twoSessions("vix"))).toEqual([
      { id: "VIX", name: "VIX", level: "51.4", change: "+11.9 pts", z: 10.799, quality: "ok", as_of: null, spans: 2, spans_reason: "covers 2 sessions: no VIX close is stored for Dec 2", spans_caveat: CAVEAT },
    ]);
    const ten = "covers 2 sessions: no 10-year Treasury yield is stored for Dec 2";
    expect(marked(twoSessions("glance")).map((r) => [r.id, r.spans, r.spans_reason])).toEqual([["DGS10", 2, ten], ["2s10s", 2, ten]]);
    // The unmarked rows hold the seven keys they always had, and a day the pack marks nothing on is the same bytes
    // whether its rows count one session or, as before the mark existed, say nothing of it.
    const rows = dayOut(twoSessions("vix")).markets as Row[];
    for (const r of rows.filter((r) => r.id !== "VIX")) expect(Object.keys(r)).toEqual(["id", "name", "level", "change", "z", "quality", "as_of"]);
    const plain = (over: Record<string, unknown>) => {
      const b = structuredClone(twoSessions("vix"));
      for (const r of (b.data_pack.display as { glance: { rows: Record<string, unknown>[] } }).glance.rows) {
        for (const k of ["spans", "spans_reason", "spans_caveat"]) delete r[k];
        Object.assign(r, over);
      }
      return JSON.stringify(dayOut(b));
    };
    expect(plain({ spans: 1, spans_reason: null, spans_caveat: null })).toBe(plain({}));
  });

  it("the stored reason goes whole, or as null where none is stored; an odd count marks nothing; a stale row keeps its mark, a missing one has no change to mark", () => {
    const vix = (over: Record<string, unknown>) => {
      const b = structuredClone(twoSessions("vix"));
      const row = (b.data_pack.display as { glance: { rows: Record<string, unknown>[] } }).glance.rows.find((r) => r.id === "VIX")!;
      Object.assign(row, over);
      return (dayOut(b).markets as Row[]).find((r) => r.id === "VIX")!;
    };
    // The longest the analyst writes (display.py _what_is_missing), with several days named.
    const long = "covers 4 sessions: the 2-year and 10-year Treasury yields are not both stored for Nov 27, Nov 29 and Dec 2";
    expect(vix({ spans: 4, spans_reason: long })).toMatchObject({ spans: 4, spans_reason: long });
    expect(vix({ spans_reason: undefined, spans_caveat: "" })).toMatchObject({ spans: 2, spans_reason: null, spans_caveat: null });
    // The caveat is about the size: with no z there is nothing for it to qualify.
    expect(vix({ z: null })).toMatchObject({ z: null, spans: 2 });
    expect(vix({ z: null })).not.toHaveProperty("spans_caveat");
    for (const spans of [1, 0, 1.5, "2", null, undefined]) expect(vix({ spans }), String(spans)).not.toHaveProperty("spans");
    expect(vix({ stale: true, observed: "2024-11-29" })).toMatchObject({ quality: "stale", as_of: "2024-11-29", spans: 2 });
    expect(vix({ missing: "no close for the day" })).not.toHaveProperty("spans");
  });

  it("the mark reaches the model through the tool's own output check, for a day and for a morning", async () => {
    const readers = {
      brief: async () => twoSessions("vix"),
      morning: async () => {
        const render = MODEL() as unknown as { markets: { rows: Record<string, unknown>[] } };
        Object.assign(render.markets.rows.find((r) => r.id === "VIX")!, { spans: 2, spans_reason: "covers 2 sessions: no VIX close is stored for Dec 2", spans_caveat: CAVEAT });
        return { read: okRead(render), older: null, render };
      },
    } as unknown as ToolReaders;
    const run = makeRunTool(readers, { ownerRows: [], saves: 0 });
    for (const [name, input] of [["get_day", { date: "2024-12-03" }], ["get_morning", { date: "2024-12-04" }]] as const) {
      const got = await run({ id: "1", name, input } as never);
      expect(got.isError, name).toBeFalsy();
      expect(got.content, name).toContain(`"spans":2,"spans_reason":"covers 2 sessions: no VIX close is stored for Dec 2","spans_caveat":"${CAVEAT}"`);
    }
    // The words cost the day no card and no sector: it is well under the cap with them.
    const day = await run({ id: "2", name: "get_day", input: { date: "2024-12-03" } });
    const sent = JSON.parse(day.content) as DayOut;
    expect(sent.omitted).toEqual({ cards: 0, sectors: 0 });
    expect(sent.cards).toHaveLength(twoSessions("vix").data_pack.cards.length);
    expect(day.content.length).toBeLessThan(TOOL_RESULT_MAX_CHARS);
  });

  it("a pack with no Markets rows says so", async () => {
    const b = await brief(SHOWN);
    delete (b.data_pack as Record<string, unknown>).display;
    expect(dayOut(b).markets).toEqual({ state: "none" });
  });
});

describe("get_day G3: over the size cap, truncate, don't fail", () => {
  const size = (d: DayOut) => dataResult("get_day", d as unknown as Record<string, unknown>).content.length;

  async function bigDay() {
    const d = dayOut(await brief(SHOWN));
    // Long stored words on every card, so the whole day is over the cap.
    return { ...d, cards: d.cards.map((c, i) => ({ ...c, z: [0.5, -3.1, 2.2, -1.4][i % 4]!, what_happened: `${"A long stored sentence about the move. ".repeat(40)}${i}` })) };
  }

  it("keeps the rarest cards (|z| descending), says how many went, and fits", async () => {
    const d = await bigDay();
    expect(size(d)).toBeGreaterThan(TOOL_RESULT_MAX_CHARS);
    const f = fitDay(d, size, TOOL_RESULT_MAX_CHARS)!;
    expect(size(f)).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect(f.omitted.cards).toBe(d.cards.length - f.cards.length);
    expect(f.omitted.cards).toBeGreaterThan(0);
    const kept = f.cards.map((c) => Math.abs(c.z!));
    const dropped = d.cards.filter((c) => !f.cards.some((k) => k.id === c.id)).map((c) => Math.abs(c.z!));
    expect(Math.min(...kept)).toBeGreaterThanOrEqual(Math.max(...dropped));
    expect(f.omitted.sectors).toBe(0);
  });

  it("then the smallest sector moves; an error only when the core alone is over the cap", async () => {
    const d = await bigDay();
    const f = fitDay(d, size, size({ ...d, cards: [], sectors: d.sectors.slice(0, 2) }))!;
    expect(f.cards).toEqual([]);
    expect(f.sectors.length).toBeGreaterThanOrEqual(2);
    expect(f.omitted).toEqual({ cards: d.cards.length, sectors: d.sectors.length - f.sectors.length });
    expect(fitDay(d, size, 100)).toBeNull();
  });

  it("a day under the cap is untouched, with omitted zero", async () => {
    const d = dayOut(await brief(SHOWN));
    expect(fitDay(d, size, TOOL_RESULT_MAX_CHARS)).toBe(d);
    expect(d.omitted).toEqual({ cards: 0, sectors: 0 });
  });

  it("through the tool, a big day comes back cut down, not as an error", async () => {
    const big = await brief(SHOWN);
    const rendered = big.written!.rendered!;
    for (const c of rendered.cards) c.what_happened = [{ text: "A long stored sentence about the move. ".repeat(60) }];
    const r = { brief: async () => big, morning: async () => ({ read: { state: "none" as const }, older: null, render: null }) } as unknown as ToolReaders;
    const out = await makeRunTool(r, { ownerRows: [], saves: 0 })({ id: "t", name: "get_day", input: { date: SHOWN } });
    expect(out.isError).toBeFalsy();
    expect(out.content.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect((JSON.parse(out.content) as DayOut).omitted.cards).toBeGreaterThan(0);
  });
});

describe("get_morning M1: the page's states", () => {
  it("none or no table → found false, reason none; a doubted edition → not_shown with the one before, never its text", () => {
    expect(morningOut({ state: "none" }, null)).toEqual({ found: false, reason: "none" });
    expect(morningOut({ state: "not_set_up" }, null)).toEqual({ found: false, reason: "none" });
    const doubted = MODEL();
    (doubted.agenda as Record<string, unknown>).day = null;
    const read = okRead(doubted);
    expect(read.state).toBe("doubted");
    const out = morningOut(read, "2024-10-15", doubted);
    expect(out).toEqual({ found: false, reason: "not_shown", older: "2024-10-15" });
  });

  it("an ok edition gives its content", () => {
    const m = MODEL();
    const out = morningOut(okRead(m), null, m);
    expect(out).toMatchObject({ found: true, date: "2024-12-04", trading_day: true, closed: null, opener: expect.any(String) });
  });
});

describe("get_morning M2: no look-ahead, and the expected figure only as data the page prints", () => {
  it("an agenda item never carries an actual, even when the stored row has one; prior is null", () => {
    const m = MODEL();
    m.agenda.items[0] = { ...m.agenda.items[0]!, actual: 52.1, prior: 56 };
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    expect(out.agenda.items[0]).toEqual({ name: "ISM services index, November", time_et: "10:00", kind: "release", expected: null, prior: null, unit: null, basis: null });
    expect(JSON.stringify(out)).not.toContain("52.1");
  });

  it("the expectation the page prints comes back as value and unit; one the page doesn't print stays null", () => {
    const m = MODEL();
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    const crm = out.agenda.items.find((i) => i.name.startsWith("Salesforce"))!;
    expect(crm).toMatchObject({ expected: 2.44, prior: null, unit: "EPS, dollars per share", basis: "data_provider_estimate" });
    // The stored label names the vendor; only the fixed basis word is given.
    expect(JSON.stringify(out)).not.toContain("Finnhub");
    // Basis "none": the page prints no expectation line, so the tool gives no figure.
    const none = MODEL();
    const i = none.agenda.items.findIndex((x) => x.expectation);
    none.agenda.items[i] = { ...none.agenda.items[i]!, expectation: { ...(none.agenda.items[i]!.expectation as object), basis: "none" } };
    const out2 = morningOut(okRead(none), null, none);
    if (!out2.found) throw new Error("expected an edition");
    expect(out2.agenda.items.find((x) => x.name.startsWith("Salesforce"))).toMatchObject({ expected: null, unit: null, basis: null });
    expect(agendaExpected(none).size).toBe(0);
  });

  it("an expectation's basis is a fixed word for each basis the Morning page prints; one outside the contract gives no figure", () => {
    const at = (basis: string) => {
      const m = MODEL();
      const i = m.agenda.items.findIndex((x) => x.expectation);
      m.agenda.items[i] = { ...m.agenda.items[i]!, expectation: { ...(m.agenda.items[i]!.expectation as object), basis } };
      const out = morningOut(okRead(m), null, m);
      if (!out.found) throw new Error("expected an edition");
      return out.agenda.items[i]!;
    };
    expect(at("proxy")).toMatchObject({ expected: 2.44, basis: "proxy" });
    // The Morning page prints a consensus expectation (any basis but "none"), so the tool gives it, with its word.
    expect(at("consensus")).toMatchObject({ expected: 2.44, basis: "consensus" });
    expect(at("bogus")).toMatchObject({ expected: null, unit: null, basis: null });
    // Pinned on the page's side: the Morning page's parser keeps a consensus expectation for printing.
    const m = MODEL();
    const i = m.agenda.items.findIndex((x) => x.expectation);
    m.agenda.items[i] = { ...m.agenda.items[i]!, expectation: { ...(m.agenda.items[i]!.expectation as object), basis: "consensus" } };
    const read = okRead(m);
    if (read.state !== "ok") throw new Error("expected an edition");
    expect(read.edition.agenda.items[i]!.expectation).not.toBeNull();
    expect(at("toString")).toMatchObject({ expected: null, unit: null, basis: null });
  });
});

describe("get_morning: how a story reaches prices", () => {
  it("a reported story gives the page's steps in order, then the channel text; the card title is not given", () => {
    const m = MODEL();
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    expect(out.stories[0]!.chain).toEqual([
      "Our reading, not confirmed by a source:",
      "Cause: a central bank decision, minutes or speaker",
      "Through: interest rates",
      "Could affect: 2-year Treasury yield",
      "Talk of slower progress on prices tends to reach stocks through short-term yields.",
    ]);
    expect(JSON.stringify(out)).not.toContain("How it reaches prices");
    // A step the page doesn't print (no via, no market it could affect) isn't given either.
    expect(out.stories[3]!.chain).toEqual(["Our reading, not confirmed by a source:", "Cause: a government or regulator's policy: tariffs, taxes, rules, spending", "A deal would take a shutdown off the table for now."]);
  });

  it("an unexplained story gives no chain, so it never sits beside the unexplained text (M3)", () => {
    const m = MODEL();
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    for (const s of out.stories.filter((x) => x.why_state === "unexplained")) {
      expect(s.chain).toBeNull();
      expect(s.unexplained_text).toEqual(expect.any(String));
    }
    expect(JSON.stringify(out)).not.toContain("read across to its peers");
  });

  it("the channel text loses its citations, as why does", () => {
    const m = MODEL();
    const st = (m.stories as Record<string, any>[])[0]!;
    st.chain = { ...st.chain, channel: [[{ text: "Yields carry it" }, { text: "[1]", format: "source", value: (m.sources as { n: number }[])[0]!.n }, { text: "." }]] };
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    expect(out.stories[0]!.chain!.at(-1)).toBe("Yields carry it.");
  });
});

describe("get_morning M3: why is never omitted", () => {
  it("a reported story has its why and no unexplained text; an unexplained one the reverse; both keys always there", () => {
    const m = MODEL();
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    const reported = out.stories.find((s) => s.why_state === "reported")!;
    const unexplained = out.stories.find((s) => s.why_state === "unexplained")!;
    expect(reported.why).toEqual(expect.any(String));
    expect(reported.unexplained_text).toBeNull();
    expect(unexplained.why).toBeNull();
    expect(unexplained.unexplained_text).toBe("Unexplained so far: no source this morning says why.");
    for (const s of out.stories) expect(Object.keys(s).sort()).toEqual(["chain", "headline", "reading", "unexplained_text", "what_happened", "why", "why_state"]);
    expect(JSON.stringify(out)).not.toMatch(/https?:|\[\d+\]/);
  });
  it("goes by why_state, as the page does: a reported story's stray unexplained text is not given", () => {
    const m = MODEL();
    const i = (m.stories as Record<string, unknown>[]).findIndex((x) => x.why_state === "reported");
    (m.stories as Record<string, unknown>[])[i] = { ...(m.stories as Record<string, unknown>[])[i]!, unexplained_text: "A stray line the page does not print." };
    const out = morningOut(okRead(m), null, m);
    if (!out.found) throw new Error("expected an edition");
    expect(out.stories[i]).toMatchObject({ why_state: "reported", why: expect.any(String), unexplained_text: null });
    expect(JSON.stringify(out)).not.toContain("A stray line");
  });
});
