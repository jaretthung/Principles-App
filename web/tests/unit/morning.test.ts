import { describe, expect, it } from "vitest";
import fixture from "@/fixtures/morning-briefs.json";
import { MORNING_VERSION, openerText, publishedText, readEdition, readRow, type Edition } from "@/lib/morning";
import { EVENT_IDS_SELECT, EVENT_ID_SLOTS, dollars, eventIdsFromRow, eventIdsOfPack, withUnits } from "@/lib/events";
import { stored } from "../stored";

type Raw = Record<string, unknown>;
const editions = fixture.editions as unknown as Raw[];
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const byDate = (d: string) => clone(editions.find((e) => e.date === d)!);
const MODEL = "2024-12-04";
const CODE = "2024-10-15";
const CLOSED = "2023-12-25";
const read = (raw: Raw, date = String(raw.date)) => readEdition(raw, date);
const ok = (raw: Raw): Edition => {
  const r = read(raw);
  if ("withheld" in r) throw new Error(r.withheld);
  return r.edition;
};
const withheld = (raw: Raw, date?: string) => {
  const r = read(raw, date);
  return "withheld" in r ? r.withheld : null;
};

describe("the fixture's three editions all read", () => {
  it("a model edition, a code edition and a closed day", () => {
    expect(editions.map((e) => e.date)).toEqual([MODEL, CODE, CLOSED]);
    for (const e of editions) expect(withheld(clone(e)), String(e.date)).toBeNull();
  });

  it("the model edition: its opener, five stories, two items in brief, nine sources, a calendar for today", () => {
    const e = ok(byDate(MODEL));
    expect(e.version).toBe(MORNING_VERSION);
    expect(e.written_by).toBe("model");
    expect(e.opener).not.toBeNull();
    expect(e.stories.map((s) => s.key)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    expect(e.quick_hits).toHaveLength(2);
    expect(e.sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(e.sources.filter((s) => s.background).map((s) => s.n)).toEqual([6]);
    expect(e.agenda.is_today).toBe(true);
    // An unexplained story keeps its stored words; a reported one its why.
    const s2 = e.stories.find((s) => s.key === "s2")!;
    expect(s2.why_state).toBe("unexplained");
    expect(s2.unexplained_text).toBe(stored((byDate(MODEL).stories as Raw[])[1]!.unexplained_text, "s2.unexplained_text"));
    // The expectation's display text and label as stored; the timing's stored words.
    const rawCrm = ((byDate(MODEL).agenda as Raw).items as Raw[]).find((i) => i.expectation)!;
    const crm = e.agenda.items.find((i) => i.key === rawCrm.key)!;
    const rawExp = rawCrm.expectation as Raw;
    expect(crm.expectation).toEqual({ text: stored(rawExp.text, "expectation.text"), basis_label: stored(rawExp.basis_label, "basis_label") });
    expect(crm.earnings_timing).toBe(stored(rawCrm.earnings_timing, "earnings_timing"));
  });

  it("the code edition: no opener, its fallback's words, no stories or sources", () => {
    const e = ok(byDate(CODE));
    expect(e.written_by).toBe("code");
    expect(e.opener).toBeNull();
    expect(e.fallback?.text).toMatch(/\S/);
    expect([e.stories, e.quick_hits, e.sources]).toEqual([[], [], []]);
  });

  it("a closed day: its note, the few-stories line as stored, the next trading day's calendar", () => {
    const e = ok(byDate(CLOSED));
    expect(e.closed?.text).toMatch(/\S/);
    expect(e.few_stories_note).toBe(stored(byDate(CLOSED).few_stories_note, "few_stories_note"));
    expect(e.agenda.is_today).toBe(false);
    expect(e.agenda.next.length).toBeGreaterThan(0);
  });
});

describe("an edition fails closed", () => {
  it("in another version, for another date, or withheld", () => {
    expect(withheld({ ...byDate(MODEL), version: "morning-render/2" })).toMatch(/version/);
    expect(withheld(byDate(MODEL), "2024-12-05")).toMatch(/not 2024-12-05/);
    expect(withheld({ ...byDate(MODEL), status: "withheld" })).toMatch(/status/);
    expect(withheld({ ...byDate(MODEL), written_by: "someone" })).toMatch(/who wrote/);
  });

  it("when a segment did not render, or a citation points at no listed source", () => {
    const a = byDate(MODEL);
    ((a.stories as Raw[])[0]!.what_happened as Raw[][])[0]![0]!.text = "rose [?] percent";
    expect(withheld(a)).toMatch(/did not render/);
    const b = byDate(MODEL);
    ((b.stories as Raw[])[0]!.why as Raw[][])[0]![1]!.value = 42;
    expect(withheld(b)).toMatch(/not listed/);
    const c = byDate(MODEL);
    ((c.opener as Raw[][])[0]![0] as Raw).error = "missing value";
    expect(withheld(c)).toMatch(/did not render/);
  });

  it("when a story has no headline, or neither why nor the words for an unexplained move", () => {
    const a = byDate(MODEL);
    (a.stories as Raw[])[0]!.headline = " ";
    expect(withheld(a)).toMatch(/headline/);
    const b = byDate(MODEL);
    (b.stories as Raw[])[0]!.why = [];
    expect(withheld(b)).toMatch(/no why/);
    const c = byDate(MODEL);
    (c.stories as Raw[])[1]!.unexplained_text = null;
    expect(withheld(c)).toMatch(/unexplained/);
  });

  it("when it has neither an opener nor a fallback's words", () => {
    expect(withheld({ ...byDate(CODE), fallback: null })).toMatch(/opener/);
  });

  it("a source link that is not http(s) is kept, for the page to print as text", () => {
    const a = byDate(MODEL);
    (a.sources as Raw[])[0]!.url = "javascript:alert(1)";
    expect(ok(a).sources[0]!.url).toBe("javascript:alert(1)");
  });

  it("never prints what the checks removed", () => {
    expect(JSON.stringify(ok(byDate(MODEL)))).not.toContain("removed");
  });
});

describe("an agenda item's expectation", () => {
  const item = (exp: Raw | null) => {
    const a = byDate(MODEL);
    const items = (a.agenda as Raw).items as Raw[];
    const i = items.findIndex((x) => x.expectation);
    items[i] = { ...items[i]!, expectation: exp };
    return ok(a).agenda.items[i]!.expectation;
  };
  const crm = () => (((byDate(MODEL).agenda as Raw).items as Raw[]).find((x) => x.expectation)!.expectation as Raw);

  it("prints nothing without its display text, without its label, or with no basis; the item still reads", () => {
    expect(item({ ...crm(), text: null })).toBeNull();
    expect(item({ ...crm(), basis_label: null })).toBeNull();
    expect(item({ ...crm(), basis: "none" })).toBeNull();
    expect(item(null)).toBeNull();
  });

  it("never prints the number or its unit, only the text code wrote", () => {
    expect(Object.keys(item(crm())!)).toEqual(["text", "basis_label"]);
  });
});

/**
 * Drift guard (planner, 12-08). The analyst writes expectation.text with a Python port of this app's own formatters.
 * The page prints the stored text and formats nothing, but if the two formatters ever part ways, the briefing and the
 * day page would show one figure two ways. This test only uses the formatter; it is not page logic.
 */
describe("the stored expectation text matches this app's formatter", () => {
  const format = (value: number, unit: string | null): string => {
    if (unit && /^EPS\b/.test(unit)) return dollars(value);
    if (unit === null || unit === "%" || unit === "thousands") return withUnits(value, unit);
    throw new Error(`no formatter known for the unit "${unit}": ask build which one its port uses`);
  };
  const withValue = editions.flatMap((e) =>
    (((e.agenda as Raw | null)?.items as Raw[] | undefined) ?? [])
      .filter((i) => i.expectation && (i.expectation as Raw).value !== null && (i.expectation as Raw).value !== undefined)
      .map((i) => ({ date: String(e.date), key: String(i.key), exp: i.expectation as Raw })));

  it("the fixture has items with a value to check", () => {
    expect(withValue.length).toBeGreaterThan(0);
  });

  it.each(withValue.map((w) => [`${w.date} ${w.key}`, w] as const))("%s", (_name, { exp }) => {
    expect(typeof exp.value).toBe("number");
    expect(exp.text).toBe(format(exp.value as number, (exp.unit as string | null) ?? null));
  });

  it("text is null exactly when value is", () => {
    for (const e of editions) {
      for (const i of (((e.agenda as Raw | null)?.items as Raw[] | undefined) ?? [])) {
        const x = i.expectation as Raw | null | undefined;
        if (x) expect(x.text === null || x.text === undefined, String(i.key)).toBe(x.value === null || x.value === undefined);
      }
    }
  });
});

describe("a stored row as /morning reads it (M3)", () => {
  it("none, a doubted render with its date and why, or the edition", () => {
    expect(readRow(null)).toEqual({ state: "none" });
    expect(readRow({ date: MODEL, status: "withheld", render: byDate(MODEL) })).toEqual({ state: "none" });
    const doubted = byDate(MODEL);
    ((doubted.stories as Raw[])[0]!.what_happened as Raw[][])[0]![0]!.text = "rose [?] percent";
    const r = readRow({ date: MODEL, status: "ok", render: doubted });
    expect(r.state).toBe("doubted");
    expect(r).toMatchObject({ date: MODEL, why: expect.stringMatching(/did not render/) });
    expect(readRow({ date: MODEL, status: "ok", render: byDate(MODEL) }).state).toBe("ok");
  });
});

describe("a day's event ids, read light (M2)", () => {
  it("the select asks for the date and each slot's id, never the pack", () => {
    const cols = EVENT_IDS_SELECT.split(",");
    expect(cols[0]).toBe("date");
    expect(cols).toHaveLength(EVENT_ID_SLOTS + 1);
    expect(cols[1]).toBe("e0:data_pack->event_explainers->items->0->>id");
    expect(cols.every((c) => c === "date" || /^e\d+:data_pack->event_explainers->items->\d+->>id$/.test(c))).toBe(true);
  });

  it("a row's ids, in order; an empty slot or a malformed id is no id", () => {
    expect(eventIdsFromRow({ date: "2024-12-04", e0: "ism-services-2024-12-04", e1: null, e2: "Bad Id!", e3: "earnings-crm-2024-12-04" }))
      .toEqual(["ism-services-2024-12-04", "earnings-crm-2024-12-04"]);
    expect(eventIdsFromRow({ date: "2024-12-04" })).toEqual([]);
  });

  it("the same from a whole pack, with the same limit; a failed section has none", () => {
    const items = Array.from({ length: EVENT_ID_SLOTS + 3 }, (_, i) => ({ id: `ev-${i}` }));
    expect(eventIdsOfPack({ event_explainers: { items } } as never)).toHaveLength(EVENT_ID_SLOTS);
    expect(eventIdsOfPack({ event_explainers: { error: "failed", items } } as never)).toEqual([]);
    expect(eventIdsOfPack(null)).toEqual([]);
  });
});

describe("when a source was published", () => {
  it("to the minute, about the hour, or the date alone; nothing when unknown", () => {
    expect(publishedText({ published_at: "2024-12-03T18:30:00-05:00", precision: "minute" })).toBe("Dec 3, 2024, 6:30 p.m. ET");
    expect(publishedText({ published_at: "2024-12-03T19:00:00-05:00", precision: "hour" })).toBe("Dec 3, 2024, about 7 p.m. ET");
    expect(publishedText({ published_at: "2024-12-04T01:15:00-05:00", precision: "minute" })).toBe("Dec 4, 2024, 1:15 a.m. ET");
    expect(publishedText({ published_at: null, precision: null })).toBeNull();
  });

  it("a date with no time is that calendar date, never the day before in New York", () => {
    expect(publishedText({ published_at: "2024-12-04", precision: "day" })).toBe("Dec 4, 2024");
    expect(publishedText({ published_at: "2024-12-04", precision: "minute" })).toBeNull();
  });
});

describe("the teaser's opener", () => {
  it("is the first paragraph's text without its citations, spaces closed up", () => {
    const opener = byDate(MODEL).opener;
    const text = openerText(opener)!;
    const first = stored(((opener as Raw[][])[0]![0] as Raw).text, "opener[0][0].text").trim();
    expect(text.startsWith(first)).toBe(true);
    expect(text).not.toMatch(/\[\d+\]/);
    expect(text).not.toMatch(/\s[.,]|\s{2}/);
    expect(text.endsWith(".")).toBe(true);
  });

  it("is nothing when the opener is missing or a segment did not render", () => {
    expect(openerText(null)).toBeNull();
    expect(openerText([[{ text: "rose [?]" }]])).toBeNull();
  });
});
