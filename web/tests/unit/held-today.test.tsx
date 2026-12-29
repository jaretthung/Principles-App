import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import dev from "@/fixtures/event-explainers.json";
import v5 from "@/fixtures/rendered-briefs-v5.json";
import briefs from "@/fixtures/briefs.json";
import reacted from "@/fixtures/briefs-reactions-rebased-synthetic.json";
import type { Card, DataPack, EventExplainer, EventExplainers } from "@/lib/types";
import { checkWritten, type WrittenRow } from "@/lib/written";
import {
  INDEX_HELD_TEXT, WORDS_HELD_TEXT, explainersOf, heldToday, readEvent, stockHeldText, type HeldToday,
} from "@/lib/events";
import { cardId } from "@/lib/describe";
import { EventsBand } from "@/components/EventsBand";
import { EventDetail } from "@/components/EventDetail";
import { referenceSections } from "@/components/Context";

// Prices held back today on a stored day (data_quality and the like), masked at render. No fixture day has a held
// price yet, so each test adds the rows to a copy of one.
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const held = (...tickers: string[]): HeldToday => ({ tickers: new Set(tickers), names: { ADI: "Analog Devices" } });
const devSection = () => structuredClone((dev as unknown as { event_explainers: EventExplainers }).event_explainers);
const devDate = (dev as unknown as { date: string }).date;
const of = (sec: EventExplainers, id: string) => sec.items.find((e) => e.id.startsWith(id))!;
const step = (e: EventExplainer, instrument: string) => e.chain!.steps.find((s) => s.instrument === instrument)!;
const panel = (e: EventExplainer, sec: EventExplainers, h?: HeldToday) =>
  renderToStaticMarkup(<EventDetail e={e} section={sec} reading={readEvent(e, sec, undefined, h)} />);
/** Each instrument step: its instrument, verdict, and words. */
const steps = (html: string) =>
  [...html.matchAll(/<li data-testid="event-step" data-verdict="([^"]*)">([\s\S]*?)<\/li>/g)].map((m) => ({ verdict: m[1], words: text(m[2]!) }));
const top = (html: string) => {
  const m = html.match(/<p class="event-guard" data-testid="event-guard">(.*?)<\/p>/);
  return m ? text(m[1]!) : null;
};
const JUDGED = ["fits", "against", "flat"];

// The analyst's brief-draft/5 fixture: CPI read against a validated consensus, the FOMC against the Fed's tone.
type Row = WrittenRow & { case: string; data_pack: DataPack };
const ordinary = (): Row => structuredClone((v5 as unknown as { briefs: Row[] }).briefs.find((r) => r.case === "ordinary")!);
function readV5(row: Row, id: string, h?: HeldToday) {
  const sec = explainersOf(row.data_pack)!;
  const ids = sec.items.filter((e) => e.status === "pass").map((e) => e.id);
  const w = checkWritten(row, row.date, row.data_pack.cards.map((c: Card) => cardId(c)), row.pack_hash, ids);
  if (w.state !== "shown") throw new Error("the fixture's brief is not shown");
  const e = sec.items.find((x) => x.id.startsWith(id))!;
  const reading = readEvent(e, sec, { explainer: w.byEvent.get(e.id), refused: w.refused.get(e.id) }, h);
  return { e, sec, reading, html: renderToStaticMarkup(<EventDetail e={e} section={sec} reading={reading} sources={w.brief.sources} />) };
}
type V5Code = { event: string; code: Record<string, unknown> };
const codeOf = (row: Row, id: string) =>
  (row.rendered as unknown as { explainers: V5Code[] }).explainers.find((x) => x.event.startsWith(id))!.code;

describe("held today: which prices are held back", () => {
  it("every source the pack carries, matched exactly as written", () => {
    const pack = {
      data_quality: [{ ticker: "TLT", return: null, reason: "no close today" }, { ticker: "brk.b", return: 0.4, reason: "x" }, { ticker: 3 }],
      completeness: { held_back: { names: ["HLT", ""] } },
      event_explainers: {
        ...devSection(),
        items: [{ ...of(devSection(), "cpi"), chain: { if: "x", steps: [{ text: "a", instrument: "GLD", held_back: true }, { text: "b", instrument: "UUP", held_back: false }] } }],
        day_moves: { label: "Moves", rows: [], held_back: ["USO", { instrument: "HYG" }, { instrument_name: "no ticker" }] },
      },
    } as unknown as DataPack;
    expect([...heldToday(pack)].sort()).toEqual(["GLD", "HLT", "HYG", "TLT", "USO", "brk.b"]);
  });

  it("nothing held: an empty set, from empty, absent or null sources", () => {
    expect(heldToday({ data_quality: [] } as unknown as DataPack).size).toBe(0);
    expect(heldToday({ data_quality: [], completeness: null, event_explainers: null } as unknown as DataPack).size).toBe(0);
    expect(heldToday({ data_quality: [], completeness: { held_back: { names: null } } } as unknown as DataPack).size).toBe(0);
    expect(heldToday({ data_quality: [], event_explainers: devSection() } as unknown as DataPack).size).toBe(0);
  });
});

describe("held today: nothing changes when nothing is held", () => {
  it("the band and every panel render the same with no held set, an empty one, or one naming nothing on the day", () => {
    const sec = devSection();
    const all = (h?: HeldToday) => [
      renderToStaticMarkup(<EventsBand section={sec} date={devDate} held={h?.tickers} readings={new Map(sec.items.map((e) => [e.id, readEvent(e, sec, undefined, h)]))} />),
      ...sec.items.map((e) => panel(e, sec, h)),
    ].join("\n");
    const before = all();
    expect(all(held())).toBe(before);
    expect(all(held("NOT-ON-THE-DAY"))).toBe(before);
  });

  it("each event read against code's basis reads the same with an empty held set", () => {
    for (const id of ["cpi", "fomc", "jobs", "jobless-claims", "earnings-adi"]) {
      expect(readV5(ordinary(), id, held())).toEqual(readV5(ordinary(), id));
    }
  });

  it("the reference sections render the same with an empty data_quality as with none", () => {
    for (const b of (briefs as unknown as { briefs: { date: string; data_pack: DataPack }[] }).briefs) {
      const render = (p: DataPack) => renderToStaticMarkup(<>{referenceSections(p, b.date).map((s) => <div key={s.id}>{s.body}</div>)}</>);
      const empty = { ...b.data_pack, data_quality: [] };
      const none = { ...b.data_pack } as Partial<DataPack>;
      delete none.data_quality;
      expect(render(none as DataPack)).toBe(render(empty));
    }
  });
});

describe("held today: an instrument's step", () => {
  it("on a pack from before held prices were flagged: the held step reads held back, the others keep their verdicts", () => {
    const sec = devSection();
    const cpi = of(sec, "cpi");
    const before = readEvent(cpi, sec);
    const r = readEvent(cpi, sec, undefined, held("TLT"));
    const tlt = r.steps.find((s) => s.instrument === "TLT")!;
    expect(tlt).toMatchObject({ held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    for (const s of r.steps.filter((x) => x.instrument && x.instrument !== "TLT")) {
      expect(s.verdict).toBe(before.steps.find((b) => b.instrument === s.instrument)!.verdict);
    }
    const words = steps(panel(cpi, sec, held("TLT")));
    expect(words.find((w) => w.words.includes("TLT"))).toEqual({ verdict: "not_judged", words: expect.stringContaining("The price of TLT is held back until confirmed, so this step is not judged .") });
    expect(words.find((w) => w.words.includes("TLT"))!.words).not.toMatch(/moved/);
  });

  for (const id of ["cpi", "fomc"]) {
    it(`read against ${id === "fomc" ? "the Fed's tone" : "a validated consensus"}: code's step for it reads held back, and the written words are withheld`, () => {
      const before = readV5(ordinary(), id);
      expect(before.reading.words).not.toBeNull();
      const { reading, html } = readV5(ordinary(), id, held("TLT"));
      expect(reading.basis).toBe(before.reading.basis);
      expect(reading.steps.find((s) => s.instrument === "TLT")).toMatchObject({ held_back: true, verdict: "not_judged", observed: null });
      expect(reading.words).toBeNull();
      expect(reading.wordsHeld).toBe(true);
      expect(html).toContain(`<p class="quiet-line" data-testid="event-words-held">${WORDS_HELD_TEXT}</p>`);
      expect(html).not.toContain('data-testid="event-news"');
      // Code's accepted value is code's, not the writer's: it stays.
      if (id === "cpi") expect(reading.consensus).toEqual(before.reading.consensus);
    });
  }

  it("on a pending item: the held step says so, and written words stay (it has not reacted)", () => {
    // No fixture writes about a pending item; lend it another item's words, without code's block.
    const row = ordinary();
    const sec = explainersOf(row.data_pack)!;
    const txn = of(sec, "earnings-txn");
    expect(txn.state).toBe("pending");
    const lent = { ...(row.rendered as unknown as { explainers: (V5Code & Record<string, unknown>)[] }).explainers.find((x) => x.event.startsWith("earnings-adi"))!, event: txn.id };
    delete (lent as { code?: unknown }).code;
    const written = { explainer: lent as never, refused: undefined };
    const before = readEvent(txn, sec, written);
    expect(before.words).not.toBeNull();
    const r = readEvent(txn, sec, written, held("XLK"));
    expect(r.steps.find((x) => x.instrument === "XLK")).toMatchObject({ held_back: true, verdict: "not_judged" });
    expect(r.words).toEqual(before.words);
    expect(r.wordsHeld).toBe(false);
  });

  it("on a pack from after: the pack's flagged step stands, and the written words stay", () => {
    const row = ordinary();
    const sec = explainersOf(row.data_pack)!;
    Object.assign(step(of(sec, "cpi"), "TLT"), { held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    const { reading, html } = readV5(row, "cpi", held("TLT"));
    expect(reading.steps.find((s) => s.instrument === "TLT")).toMatchObject({ held_back: true, verdict: "not_judged" });
    expect(reading.words).not.toBeNull();
    expect(reading.wordsHeld).toBe(false);
    expect(html).not.toContain("event-words-held");
  });
});

describe("held today: the index the size check measures", () => {
  it("held, on a pack from before: the unchecked words once at the top, every step not judged, the index's own step held", () => {
    const sec = devSection();
    const cpi = of(sec, "cpi");
    const html = panel(cpi, sec, held("SPY"));
    expect(top(html)).toBe(INDEX_HELD_TEXT);
    const s = steps(html);
    expect(s.length).toBe(cpi.chain!.steps.filter((x) => x.instrument).length);
    for (const x of s) expect(x.verdict).toBe("not_judged");
    expect(s.find((x) => x.words.includes("The price of SPY is held back"))).toBeTruthy();
    for (const x of s.filter((y) => !y.words.includes("The price of SPY"))) {
      expect(x.words).toContain(INDEX_HELD_TEXT);
      expect(x.words.match(/not judged: /g)).toHaveLength(1);
    }
    expect(html).not.toContain("event-step-basis");
  });

  it("is read from the pack, never assumed: with the day's index named otherwise, SPY held changes only SPY's step", () => {
    const sec = devSection();
    (sec as unknown as { guard: { index: string } }).guard.index = "IWM";
    const r = readEvent(of(sec, "cpi"), sec, undefined, held("SPY"));
    expect(r.guard).toBeNull();
    expect(r.steps.filter((s) => s.instrument && s.instrument !== "SPY").some((s) => JUDGED.includes(s.verdict ?? ""))).toBe(true);
    const none = devSection();
    delete (none as unknown as { guard?: unknown }).guard;
    expect(readEvent(of(none, "cpi"), none, undefined, held("SPY")).guard).toBeNull();
  });

  it("on code's basis, code's guard names the index first", () => {
    const row = ordinary();
    codeOf(row, "cpi").guard = { fired: false, index: "IWM", text: null };
    const { reading } = readV5(row, "cpi", held("IWM"));
    expect(reading.guard).toEqual({ fired: true, unchecked: true, text: INDEX_HELD_TEXT });
    expect(reading.steps.filter((s) => s.instrument).every((s) => s.verdict === "not_judged")).toBe(true);
    expect(reading.wordsHeld).toBe(true);
  });

  for (const id of ["cpi", "fomc"]) {
    it(`held, read against ${id === "fomc" ? "the Fed's tone" : "a validated consensus"}: the same, and the written words are withheld`, () => {
      const { reading, html } = readV5(ordinary(), id, held("SPY"));
      expect(top(html)).toBe(INDEX_HELD_TEXT);
      expect(reading.steps.filter((s) => s.instrument).every((s) => s.verdict === "not_judged")).toBe(true);
      expect(reading.wordsHeld).toBe(true);
    });
  }

  // A pack from after: the index's own step flagged and the item's guard the unchecked one, as the analyst writes it.
  const postFix = (row: Row, id: string) => {
    const e = of(explainersOf(row.data_pack)!, id);
    (e as unknown as { guard: unknown }).guard = { fired: true, unchecked: true, index: "SPY", text: INDEX_HELD_TEXT };
    for (const x of e.chain!.steps) if (x.instrument === "SPY") Object.assign(x, { held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    const code = codeOf(row, id) as { guard: unknown; steps: { instrument?: string }[] };
    code.guard = { fired: true, unchecked: true, index: "SPY", text: INDEX_HELD_TEXT };
    for (const x of code.steps) if (x.instrument === "SPY") Object.assign(x, { held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    return row;
  };

  it("held, on a pack from after (the pack's guard already the unchecked one): it stands, and the written words stay", () => {
    const { reading, html } = readV5(postFix(ordinary(), "cpi"), "cpi", held("SPY"));
    expect(reading.guard).toEqual({ fired: true, unchecked: true, index: "SPY", text: INDEX_HELD_TEXT });
    expect(top(html)).toBe(INDEX_HELD_TEXT);
    expect(reading.wordsHeld).toBe(false);
    expect(reading.words).not.toBeNull();
  });

  it("a brief written after the fix on a pack written before it: still masked, read from the pack's own guard", () => {
    const row = ordinary();
    const code = codeOf(row, "cpi") as { guard: unknown; steps: { instrument?: string }[] };
    code.guard = { fired: true, unchecked: true, index: "SPY", text: INDEX_HELD_TEXT };
    for (const x of code.steps) if (x.instrument === "SPY") Object.assign(x, { held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    expect(of(explainersOf(row.data_pack)!, "cpi").guard ?? null).toBeNull();
    const { reading, html } = readV5(row, "cpi", held("SPY"));
    expect(reading.guard).toEqual({ fired: true, unchecked: true, text: INDEX_HELD_TEXT });
    expect(reading.wordsHeld).toBe(true);
    expect(html).toContain('data-testid="event-words-held"');
  });

  it("on a pack from before, a reacted item whose pack guard is null: masked as unchecked", () => {
    const sec = devSection();
    const fomc = of(sec, "fomc");
    expect(fomc.state).toBe("reacted");
    expect(fomc.guard ?? null).toBeNull();
    expect(readEvent(fomc, sec, undefined, held("SPY")).guard).toEqual({ fired: true, unchecked: true, text: INDEX_HELD_TEXT });
  });

  it("a pending item is never touched by the index: no guard, its steps as they were, its words kept", () => {
    const sec = devSection();
    const txn = of(sec, "earnings-txn");
    expect(txn.state).toBe("pending");
    expect(readEvent(txn, sec, undefined, held("SPY"))).toEqual(readEvent(txn, sec));
    expect(panel(txn, sec, held("SPY"))).toBe(panel(txn, sec));
    // Read against code's basis too, with its written words, on a day from after.
    const row = postFix(ordinary(), "cpi");
    expect(readV5(row, "earnings-txn", held("SPY"))).toEqual(readV5(row, "earnings-txn"));
  });
});

describe("held today: a company's results whose own price is held back", () => {
  const STOCK = stockHeldText("Analog Devices (ADI)");

  for (const guard of [{ fired: false, text: null, index: "SPY" }, null]) {
    it(`on a pack from before, its guard ${guard ? "not fired" : "absent"}: nothing judged, the guard not trusted`, () => {
      const sec = devSection();
      const adi = of(sec, "earnings-adi");
      (adi as unknown as { guard: unknown }).guard = guard;
      Object.assign(step(adi, "XLK"), { verdict: "fits", verdict_reason: null, observed: { move: 1.1, units: "%", swings: 0.9 } });
      expect(readEvent(adi, sec).steps.find((s) => s.instrument === "XLK")!.verdict).toBe("fits");
      const html = panel(adi, sec, held("ADI"));
      expect(top(html)).toBe(STOCK);
      const s = steps(html);
      for (const x of s) expect(x.verdict).toBe("not_judged");
      expect(s.filter((x) => x.words.endsWith("The price of Analog Devices (ADI) is held back until confirmed, so this step is not judged ."))).toHaveLength(1);
      expect(s.find((x) => x.words.includes("XLK"))!.words).toMatch(new RegExp(`: ${STOCK.replace(/[()]/g, "\\$&")} \\.$`));
    });
  }

  it("keeps its EPS, estimate and direction; shows no Before the report", () => {
    const sec = devSection();
    const adi = of(sec, "earnings-adi");
    const before = panel(adi, sec);
    expect(before).toContain('data-testid="event-positioning"');
    const html = panel(adi, sec, held("ADI"));
    expect(html).not.toContain('data-testid="event-positioning"');
    const eps = (h: string) => h.match(/<dl class="event-facts" data-testid="event-eps">[\s\S]*?<\/dl>/)![0];
    expect(eps(html)).toBe(eps(before));
    const dir = (h: string) => h.match(/data-testid="event-direction"[\s\S]*?<\/p>/)?.[0] ?? null;
    expect(dir(html)).toBe(dir(before));
  });

  it("the band's row for it stays as it was", () => {
    const sec = devSection();
    const band = (h?: HeldToday) => renderToStaticMarkup(
      <EventsBand section={sec} date={devDate} held={h?.tickers} readings={new Map(sec.items.map((e) => [e.id, readEvent(e, sec, undefined, h)]))} />);
    const row = (h: string) => h.match(/<li[^>]*data-event="earnings-adi[^"]*"[\s\S]*?<\/li>/)?.[0];
    expect(row(band(held("ADI")))).toBe(row(band()));
  });

  it("on a pack from after (its own step flagged): its guard and its other steps stand as written", () => {
    const sec = devSection();
    const adi = of(sec, "earnings-adi");
    Object.assign(step(adi, "ADI"), { held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    Object.assign(step(adi, "XLK"), { verdict: "fits", verdict_reason: null, observed: { move: 1.1, units: "%", swings: 0.9 } });
    const r = readEvent(adi, sec, undefined, held("ADI"));
    expect(r.guard).toEqual(adi.guard ?? null);
    expect(r.steps.find((s) => s.instrument === "XLK")!.verdict).toBe("fits");
    expect(r.positionHeld).toBe(true);
    expect(top(panel(adi, sec, held("ADI")))).toBeNull();
  });

  it("a pending one, its own price held on a pack from before: no guard, its words kept, only Before the report hidden", () => {
    // No fixture writes about a pending item; lend it another item's words, without code's block.
    const row = ordinary();
    const sec = explainersOf(row.data_pack)!;
    const txn = of(sec, "earnings-txn");
    expect(txn.state).toBe("pending");
    expect(step(txn, "TXN").held_back).not.toBe(true);
    const lent = { ...(row.rendered as unknown as { explainers: (V5Code & Record<string, unknown>)[] }).explainers.find((x) => x.event.startsWith("earnings-adi"))!, event: txn.id };
    delete (lent as { code?: unknown }).code;
    const written = { explainer: lent as never, refused: undefined };
    const before = readEvent(txn, sec, written);
    const r = readEvent(txn, sec, written, held("TXN"));
    expect(r.guard).toEqual(before.guard);
    expect(r.guard).toBeNull();
    expect(r.words).toEqual(before.words);
    expect(r.wordsHeld).toBe(false);
    expect(r.positionHeld).toBe(true);
    expect(top(panel(txn, sec, held("TXN")))).toBeNull();
  });

  it("its name is the day's when it has one, else the ticker", () => {
    const sec = devSection();
    const adi = of(sec, "earnings-adi");
    expect(readEvent(adi, sec, undefined, { tickers: new Set(["ADI"]) }).guard?.text).toBe(stockHeldText("ADI"));
  });
});

describe("held today: an item the old rule already withheld", () => {
  it("a company's results withheld for its held price, with no stock step: rendered exactly as before, no second notice", () => {
    const sec = devSection();
    const adi = of(sec, "earnings-adi");
    Object.assign(adi, { status: "withheld", withheld_reason: "its price is held back until confirmed" });
    adi.chain!.steps = adi.chain!.steps.filter((x) => x.instrument !== "ADI");
    const band = (h?: HeldToday) => renderToStaticMarkup(
      <EventsBand section={sec} date={devDate} readings={new Map(sec.items.map((e) => [e.id, readEvent(e, sec, undefined, h)]))} />);
    expect(panel(adi, sec, held("ADI"))).toBe(panel(adi, sec));
    expect(band(held("ADI"))).toBe(band());
    expect(panel(adi, sec, held("ADI")).match(/held back/g)).toHaveLength(1);
    // Nothing of it is read either: its reading is the one it had.
    expect(readEvent(adi, sec, undefined, held("ADI"))).toEqual(readEvent(adi, sec));
  });
});

describe("held today: one day, three ways", () => {
  // The analyst's day with nothing held; the same day with data_quality rows and none of the analyst's flags (a pack
  // from before); and with the rows and the flags the analyst writes after the fix.
  const REACTED = ["cpi", "jobs", "jobless-claims", "fomc", "earnings-adi"];
  const withRows = (row: Row) => {
    row.data_pack.data_quality = [{ ticker: "SPY", return: null, reason: "no close today" }, { ticker: "ADI", return: null, reason: "no close today" }] as DataPack["data_quality"];
    return row;
  };
  const withFlags = (row: Row) => {
    const flag = (steps: { instrument?: string | null }[]) => {
      for (const x of steps) if (x.instrument === "SPY" || x.instrument === "ADI") Object.assign(x, { held_back: true, observed: null, verdict: "not_judged", verdict_reason: null });
    };
    const unchecked = { fired: true, unchecked: true, index: "SPY", text: INDEX_HELD_TEXT };
    for (const e of explainersOf(row.data_pack)!.items) {
      flag(e.chain?.steps ?? []);
      if (e.state === "reacted" && e.status === "pass") (e as unknown as { guard: unknown }).guard = unchecked;
    }
    for (const x of (row.rendered as unknown as { explainers: V5Code[] }).explainers) {
      flag((x.code.steps as { instrument?: string }[] | undefined) ?? []);
      if (REACTED.some((id) => x.event.startsWith(id))) x.code.guard = unchecked;
    }
    return row;
  };
  const day = (row: Row) => new Map([...REACTED, "earnings-txn"].map((id) =>
    [id, readV5(row, id, { tickers: heldToday(row.data_pack), names: { ADI: "Analog Devices" } })]));

  it("no rows: the day as it was", () => {
    for (const [id, r] of day(ordinary())) expect(r).toEqual(readV5(ordinary(), id));
  });

  it("rows without the analyst's flags: every reacted item unchecked and its written words withheld", () => {
    const d = day(withRows(ordinary()));
    for (const id of REACTED) {
      const { reading, html } = d.get(id)!;
      expect(top(html)).toBe(INDEX_HELD_TEXT);
      expect(reading.steps.filter((x) => x.instrument).every((x) => x.verdict === "not_judged")).toBe(true);
      expect(reading.words).toBeNull();
      expect(reading.wordsHeld).toBe(readV5(ordinary(), id).reading.words !== null);
    }
    expect(d.get("earnings-adi")!.reading.positionHeld).toBe(true);
    expect(d.get("earnings-txn")!).toEqual(readV5(ordinary(), "earnings-txn"));
  });

  it("rows with the analyst's flags: the pack stands, and the written words stay", () => {
    const d = day(withFlags(withRows(ordinary())));
    for (const id of REACTED) {
      const { reading, html } = d.get(id)!;
      expect(top(html)).toBe(INDEX_HELD_TEXT);
      expect(reading.guard).toEqual({ fired: true, unchecked: true, index: "SPY", text: INDEX_HELD_TEXT });
      expect(reading.wordsHeld).toBe(false);
      expect(reading.words).toEqual(readV5(ordinary(), id).reading.words);
      expect(html).not.toContain("event-words-held");
    }
    expect(d.get("earnings-adi")!.reading.positionHeld).toBe(true);
  });
});

describe("held today: the day's moves", () => {
  const band = (sec: EventExplainers, tickers: string[]) =>
    renderToStaticMarkup(<EventsBand section={sec} date={devDate} held={new Set(tickers)} />);
  const rowsIn = (html: string) => [...html.matchAll(/<tr[^>]*>\s*<th scope="row"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]!));

  it("a held row is left out and named under the table", () => {
    const sec = devSection();
    const all = rowsIn(band(sec, []));
    const tlt = sec.day_moves!.rows.find((r) => r.instrument === "TLT")!;
    const html = band(sec, ["TLT"]);
    expect(rowsIn(html)).toHaveLength(all.length - 1);
    expect(rowsIn(html).some((r) => r.includes("TLT"))).toBe(false);
    const label = tlt.instrument_name && tlt.instrument_name !== "TLT" ? `${tlt.instrument_name} (TLT)` : "TLT";
    expect(text(html.match(/<p class="quiet-line" data-testid="day-moves-held">(.*?)<\/p>/)![1]!)).toBe(`Not shown: ${label}. Its price is held back until confirmed.`);
  });

  it("with the pack's own list, each once, the pack's first", () => {
    const sec = devSection();
    sec.day_moves!.held_back = ["USO", "TLT"];
    sec.day_moves!.rows = sec.day_moves!.rows.filter((r) => r.instrument !== "USO");
    const tlt = sec.day_moves!.rows.find((r) => r.instrument === "TLT")!;
    const html = band(sec, ["TLT"]);
    const label = tlt.instrument_name && tlt.instrument_name !== "TLT" ? `${tlt.instrument_name} (TLT)` : "TLT";
    expect(text(html.match(/<p class="quiet-line" data-testid="day-moves-held">(.*?)<\/p>/)![1]!)).toBe(`Not shown: USO and ${label}. Their prices are held back until confirmed.`);
  });
});

describe("held today: events and reactions", () => {
  it("a held stock's reaction row says its price is held back, in place of its moves", () => {
    const b = (reacted as unknown as { briefs: { date: string; data_pack: DataPack }[] }).briefs.find((x) => (x.data_pack.reactions ?? []).length > 0)!;
    const ticker = b.data_pack.reactions![0]!.ticker;
    const events = (p: DataPack) => renderToStaticMarkup(<>{referenceSections(p, b.date).find((s) => s.id === "events")!.body}</>);
    const before = events(b.data_pack);
    expect(before).not.toContain("reaction-held");
    const html = events({ ...b.data_pack, data_quality: [{ ticker, return: null, reason: "no close today" }] });
    const row = html.match(new RegExp(`<tr[^>]*><th scope="row"[^>]*>${ticker}(?:<span[^>]*>[^<]*</span>)?</th>[\\s\\S]*?</tr>`))![0];
    expect(row).toContain('<td role="cell" colSpan="3" data-testid="reaction-held">Price held back until confirmed</td>');
    expect(row).not.toMatch(/%/);
  });
});
