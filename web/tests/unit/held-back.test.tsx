import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import dev from "@/fixtures/event-explainers.json";
import v5 from "@/fixtures/rendered-briefs-v5.json";
import type { Card, ChainStep, DataPack, EventExplainer, EventExplainers } from "@/lib/types";
import { checkWritten, type WrittenRow } from "@/lib/written";
import { explainersOf, readEvent } from "@/lib/events";
import { cardId } from "@/lib/describe";
import { EventsBand } from "@/components/EventsBand";
import { EventDetail } from "@/components/EventDetail";

// Prices held back until confirmed (the analyst's held_back keys): what the band and the event panel say. The
// analyst's synthetic fixture has none of the new keys, so it is also the "as today" case.
const section = (dev as unknown as { event_explainers: EventExplainers }).event_explainers;
const date = (dev as unknown as { date: string }).date;
const item = (id: string) => structuredClone(section.items.find((e) => e.id.startsWith(id))!);
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const render = (e: EventExplainer) => renderToStaticMarkup(<EventDetail e={e} section={section} />);
/** Each instrument step's words, in order. */
const steps = (html: string) =>
  [...html.matchAll(/<li data-testid="event-step" data-verdict="[^"]*">([\s\S]*?)<\/li>/g)].map((m) => text(m[1]!));
const step = (e: EventExplainer, instrument: string) => e.chain!.steps.find((s) => s.instrument === instrument)!;
const held = (s: ChainStep, more: Partial<ChainStep> = {}) =>
  Object.assign(s, { observed: null, verdict: "not_judged", verdict_reason: "price held back until confirmed", held_back: true }, more);

describe("held back: nothing changes without the new keys", () => {
  // The analyst's synthetic fixture has none of the new keys: that is the page as it was. The same keys set falsy
  // (no step held back, an empty or null list of moves held back, a guard whose check did run) must change nothing.
  const all = (sec: EventExplainers) =>
    [renderToStaticMarkup(<EventsBand section={sec} date={date} />), ...sec.items.map((e) => renderToStaticMarkup(<EventDetail e={e} section={sec} />))].join("\n");
  const withGuard = (sec: EventExplainers, guard: Record<string, unknown>) => {
    const out = structuredClone(sec);
    (out.items.find((e) => e.id.startsWith("cpi"))! as unknown as { guard: unknown }).guard = guard;
    return out;
  };

  it("the fixture has none of the keys", () => {
    expect(JSON.stringify(section)).not.toContain("held_back");
    expect(JSON.stringify(section)).not.toContain("unchecked");
  });

  it("falsy keys render the band and every panel exactly as absent ones", () => {
    const before = all(section);
    for (const list of [[], null]) {
      const falsy = structuredClone(section);
      let n = 0;
      for (const e of falsy.items) for (const s of e.chain?.steps ?? []) { s.held_back = false; n++; }
      expect(n).toBeGreaterThan(0);
      const moves = (falsy as unknown as { day_moves: Record<string, unknown> }).day_moves;
      expect(moves).toBeTruthy();
      moves.held_back = list;
      expect(all(falsy)).toBe(before);
    }
  });

  it("a guard whose check ran (unchecked false) reads as one without the key, fired or not", () => {
    for (const fired of [true, false]) {
      const g = { fired, text: "not judged: the day's move is far larger than a release of this size usually makes" };
      expect(all(withGuard(section, { ...g, unchecked: false }))).toBe(all(withGuard(section, g)));
    }
  });
});

describe("held back: a step whose price is held back", () => {
  it("says the price is held back and the step is not judged: no 'No move for', no double colon, no basis", () => {
    const cpi = item("cpi");
    held(step(cpi, "TLT"));
    const html = render(cpi);
    const tlt = steps(html).find((s) => s.startsWith("Long Treasury bond prices fall"))!;
    expect(tlt).toBe("Long Treasury bond prices fall Usual direction on a result like this: down. The price of TLT is held back until confirmed, so this step is not judged .");
    expect(tlt).not.toContain("No move");
    expect(tlt).not.toMatch(/:.*:/);
    expect(tlt).not.toContain("read against");
    expect(html.match(/data-verdict="not_judged"/g)).toHaveLength(1);
    // The other steps are as they were.
    expect(steps(html).filter((s) => s.includes("(read against the stand-in)"))).toHaveLength(5);
  });

  it("keys on the flag only: the step's reason is never printed, whatever it says", () => {
    const cpi = item("cpi");
    held(step(cpi, "TLT"), { verdict_reason: "a reason the page must not print" });
    expect(text(render(cpi))).not.toContain("a reason the page must not print");
    // Without the flag, the same step reads as any step with no move.
    const plain = item("cpi");
    held(step(plain, "TLT"), { held_back: undefined });
    const tlt = steps(render(plain)).find((s) => s.startsWith("Long Treasury bond prices fall"))!;
    expect(tlt).toBe("Long Treasury bond prices fall Usual direction on a result like this: down. No move for TLT: not judged: price held back until confirmed .");
  });

  it("names the instrument when the pack does, and wins over a move or a verdict the step still carries", () => {
    const adi = item("earnings-adi");
    held(step(adi, "ADI"), { instrument_name: "Analog Devices", observed: { move: 3.1, units: "%", swings: 1.2 }, verdict: "fits" });
    const html = render(adi);
    const s = steps(html).find((x) => x.includes("Analog Devices"))!;
    expect(s).toContain("The price of Analog Devices (ADI) is held back until confirmed, so this step is not judged .");
    expect(s).not.toContain("moved");
    expect(html).not.toContain('data-verdict="fits"');
  });
});

// The analyst's brief-draft/5 fixture: CPI read against a validated consensus, the FOMC against the Fed's tone.
type Row = WrittenRow & { case: string; data_pack: DataPack };
const ordinary = (): Row => structuredClone((v5 as unknown as { briefs: Row[] }).briefs.find((r) => r.case === "ordinary")!);
function readV5(row: Row, id: string) {
  const sec = explainersOf(row.data_pack)!;
  const ids = sec.items.filter((e) => e.status === "pass").map((e) => e.id);
  const w = checkWritten(row, row.date, row.data_pack.cards.map((c: Card) => cardId(c)), row.pack_hash, ids);
  if (w.state !== "shown") throw new Error("the fixture's brief is not shown");
  const e = sec.items.find((x) => x.id.startsWith(id))!;
  const reading = readEvent(e, sec, { explainer: w.byEvent.get(e.id), refused: w.refused.get(e.id) });
  return { e, sec, reading, html: renderToStaticMarkup(<EventDetail e={e} section={sec} reading={reading} sources={w.brief.sources} />) };
}
const JUDGED = ["fits", "against", "flat"];

describe("held back: a step with no move today is never judged", () => {
  it("read against the pack's stand-in: a judged verdict with no move reads plainly not judged", () => {
    for (const observed of [null, undefined, { move: null, units: "%", swings: null }]) {
      const cpi = item("cpi");
      Object.assign(step(cpi, "TLT"), { observed, verdict: "fits", verdict_reason: null });
      const r = readEvent(cpi, section);
      expect(r.steps.find((s) => s.instrument === "TLT")!.verdict, JSON.stringify(observed)).toBe("not_judged");
      const tlt = steps(render(cpi)).find((s) => s.startsWith("Long Treasury bond prices fall"))!;
      expect(tlt, JSON.stringify(observed)).toMatch(/: not judged \.$/);
      expect(tlt).not.toContain("read against");
    }
  });

  for (const [id, basis] of [["cpi", "consensus"], ["fomc", "tone"]] as const) {
    it(`read against ${basis === "tone" ? "the Fed's tone" : "a validated consensus"}: code's judged verdict is not shown on a step with no move`, () => {
      // As the fixture is: the basis is code's, and some step is judged with a move.
      const before = readV5(ordinary(), id);
      expect(before.reading.basis).toBe(basis);
      const judged = before.reading.steps.find((s) => s.instrument && JUDGED.includes(s.verdict ?? ""))!;
      expect(judged).toBeTruthy();
      // The pack's move for that instrument is missing; code's verdict for it still says judged.
      const row = ordinary();
      const e = explainersOf(row.data_pack)!.items.find((x) => x.id.startsWith(id))!;
      e.chain!.steps.find((s) => s.instrument === judged.instrument)!.observed = null;
      const after = readV5(row, id);
      expect(after.reading.basis).toBe(basis);
      expect(after.reading.steps.find((s) => s.instrument === judged.instrument)!.verdict).toBe("not_judged");
      const words = steps(after.html).find((s) => s.includes(`No move for ${judged.instrument_name ?? judged.instrument}:`))!;
      expect(words).toMatch(/: not judged \.$/);
      // Every other step keeps code's verdict.
      const others = (r: typeof before.reading) => r.steps.filter((s) => s.instrument !== judged.instrument).map((s) => s.verdict);
      expect(others(after.reading)).toEqual(others(before.reading));
    });
  }
});

describe("held back: instruments left out of the day's moves", () => {
  const band = (held: unknown, rows?: unknown[]) => {
    const s = structuredClone(section);
    const m = s.day_moves as unknown as Record<string, unknown>;
    m.held_back = held;
    if (rows) m.rows = rows;
    return renderToStaticMarkup(<EventsBand section={s} date={date} />);
  };
  const line = (html: string) => {
    const m = html.match(/<p class="quiet-line" data-testid="day-moves-held">(.*?)<\/p>/);
    return m ? text(m[1]!) : null;
  };

  it("one: named under the table, before where the moves are from", () => {
    const html = band(["TLT"]);
    expect(line(html)).toBe("Not shown: TLT. Its price is held back until confirmed.");
    const moves = html.slice(html.indexOf('data-testid="day-moves"'));
    expect(moves.indexOf("</table>")).toBeLessThan(moves.indexOf("day-moves-held"));
    expect(moves.indexOf("day-moves-held")).toBeLessThan(moves.indexOf("From the "));
  });

  it("several: the pack's names where it has them, each once, in its order", () => {
    const held = [{ instrument: "TLT", instrument_name: "Long Treasury bonds" }, "UUP", "UUP", " ", { instrument_name: "no ticker" }, { instrument: "GLD", instrument_name: "GLD" }];
    expect(line(band(held))).toBe("Not shown: Long Treasury bonds (TLT), UUP and GLD. Their prices are held back until confirmed.");
  });

  it("with every row held back, the day's moves still open, to the line alone", () => {
    const html = band(["SPY", "TLT"], []);
    expect(html).toContain('data-testid="day-moves"');
    expect(html.slice(html.indexOf('data-testid="day-moves"'))).not.toContain("<table");
    expect(line(html)).toBe("Not shown: SPY and TLT. Their prices are held back until confirmed.");
  });

  it("with no list, an empty one, or nothing usable in it, there is no line", () => {
    for (const held of [undefined, null, [], [" "], [{}], "TLT"]) expect(line(band(held)), JSON.stringify(held)).toBeNull();
    expect(band(undefined, [])).not.toContain('data-testid="day-moves"');
  });
});

const top = (html: string) => {
  expect(html.match(/data-testid="event-guard"/g)).toHaveLength(1);
  return text(html.match(/<p class="event-guard" data-testid="event-guard">(.*?)<\/p>/)![1]!);
};
/** Each instrument step's verdict and its words in the verdict's strong, in order. */
const reasons = (html: string) =>
  [...html.matchAll(/<li data-testid="event-step" data-verdict="([^"]*)">[\s\S]*?<strong class="event-step__verdict">([\s\S]*?)<\/strong>/g)]
    .map((m) => [m[1], text(m[2]!)]);

describe("held back: the index itself held back, so the size check could not run", () => {
  // The analyst's shape for it, on the pack's explainer and on code's: fired, so nothing is judged. Like every fired
  // guard's text it is a whole phrase with its own "not judged: " lead-in: printed as given at the top of the chain,
  // and alone on each step it leaves unjudged.
  const UNCHECKED = "not judged: the index's price is held back until confirmed, so the size check could not be run";
  const guard = { fired: true, unchecked: true, text: UNCHECKED };

  it("read against the pack's basis: the text once at the top, every step not judged with it said once, no basis tag", () => {
    const cpi = item("cpi");
    (cpi as unknown as { guard: unknown }).guard = structuredClone(guard);
    const html = render(cpi);
    expect(top(html)).toBe(UNCHECKED);
    const r = reasons(html);
    expect(r.length).toBe(cpi.chain!.steps.filter((s) => s.instrument).length);
    for (const [verdict, words] of r) {
      expect(verdict).toBe("not_judged");
      expect(words).toBe(UNCHECKED);
    }
    expect(html).not.toContain("event-step-basis");
  });

  for (const id of ["cpi", "fomc"]) {
    it(`read against ${id === "fomc" ? "the Fed's tone" : "a validated consensus"}: code's guard does the same`, () => {
      const row = ordinary();
      const w = (row.rendered as unknown as { explainers: { event: string; code: Record<string, unknown> }[] }).explainers.find((x) => x.event.startsWith(id))!;
      w.code.guard = structuredClone(guard);
      const { reading, html } = readV5(row, id);
      expect(reading.basis).toBe(id === "fomc" ? "tone" : "consensus");
      expect(top(html)).toBe(UNCHECKED);
      // A step with no fixed direction keeps its own reason; every other step gives the guard's text, once.
      const judgedBefore = readV5(ordinary(), id).reading.steps.filter((s) => s.instrument && JUDGED.includes(s.verdict ?? ""));
      expect(judgedBefore.length).toBeGreaterThan(0);
      for (const s of reading.steps.filter((x) => x.instrument)) expect(s.verdict).toBe("not_judged");
      for (const b of judgedBefore) expect(reading.steps.find((s) => s.instrument === b.instrument)!.verdict_reason).toBe(UNCHECKED);
      const r = reasons(html);
      expect(r.filter(([, words]) => words === UNCHECKED).length).toBe(judgedBefore.length);
      for (const [verdict, words] of r) {
        expect(verdict).toBe("not_judged");
        expect(words!.match(/not judged: /g)).toHaveLength(1);
      }
      expect(html).not.toContain("event-step-basis");
    });
  }
});

describe("a fired guard's text is said once on each step", () => {
  // The analyst's stored day with a fired guard (rendered-briefs-v5, case "guard"): code already set each step's reason
  // to the guard's text, which carries its own "not judged: " lead-in. The page must not add a second.
  const FIRED = "not judged: the day's move is far larger than a release of this size usually makes, so another cause likely dominates";
  const guardRow = (): Row => structuredClone((v5 as unknown as { briefs: Row[] }).briefs.find((r) => r.case === "guard")!);

  for (const id of ["cpi", "fomc"]) {
    it(`the stored day, read against ${id === "fomc" ? "the Fed's tone" : "a validated consensus"}: one lead-in per step`, () => {
      const { reading, html } = readV5(guardRow(), id);
      expect(reading.guard?.fired).toBe(true);
      expect(top(html)).toBe(FIRED);
      const r = reasons(html);
      expect(r.length).toBeGreaterThan(0);
      expect(r.filter(([, words]) => words === FIRED).length).toBeGreaterThan(0);
      for (const [verdict, words] of r) {
        expect(verdict).toBe("not_judged");
        expect(words!.match(/not judged: /g)).toHaveLength(1);
      }
      expect(text(html)).not.toContain("not judged: not judged");
    });
  }

  it("the stored day's own pack explainer (FOMC, its steps not judged for their own reasons): one lead-in per step", () => {
    const row = guardRow();
    const sec = explainersOf(row.data_pack)!;
    const e = sec.items.find((x) => x.guard?.fired)!;
    const html = renderToStaticMarkup(<EventDetail e={e} section={sec} />);
    expect(top(html)).toBe(FIRED);
    const r = reasons(html);
    expect(r.length).toBe(e.chain!.steps.filter((x) => x.instrument).length);
    for (const [, words] of r) expect(words!.match(/not judged: /g)).toHaveLength(1);
    expect(text(html)).not.toContain("not judged: not judged");
  });

  it("read against the pack's basis, in the stored shape (each step's reason already the guard's text): said once", () => {
    const cpi = item("cpi");
    (cpi as unknown as { guard: unknown }).guard = { fired: true, text: FIRED };
    for (const x of cpi.chain!.steps) if (x.instrument) Object.assign(x, { verdict: "not_judged", verdict_reason: FIRED });
    const r = reasons(render(cpi));
    expect(r).toHaveLength(6);
    for (const [verdict, words] of r) {
      expect(verdict).toBe("not_judged");
      expect(words).toBe(FIRED);
    }
  });

  it("a guard fired with no text, or blank text, still gives each step the page's own words after the lead-in", () => {
    for (const g of [{ fired: true }, { fired: true, text: null }, { fired: true, text: "   " }]) {
      const cpi = item("cpi");
      (cpi as unknown as { guard: unknown }).guard = g;
      const html = render(cpi);
      expect(html).not.toContain("event-guard");
      const r = reasons(html);
      expect(r.length).toBeGreaterThan(0);
      for (const [verdict, words] of r) {
        expect(verdict).toBe("not_judged");
        expect(words).toBe("not judged: the day's move is far larger than this release usually makes");
      }
    }
  });

  it("under a fired guard, a step with another reason keeps its lead-in; a held-back step keeps its own words", () => {
    const cpi = item("cpi");
    (cpi as unknown as { guard: unknown }).guard = { fired: true, text: FIRED };
    Object.assign(step(cpi, "UUP"), { verdict: "not_judged", verdict_reason: "no fixed direction" });
    held(step(cpi, "GLD"));
    const html = render(cpi);
    const words = steps(html);
    expect(words.find((w) => w.includes("UUP moved"))).toMatch(/: not judged: no fixed direction \.$/);
    expect(words.find((w) => w.includes("GLD"))).toContain("The price of GLD is held back until confirmed, so this step is not judged .");
    expect(reasons(html).filter(([, w]) => w === FIRED)).toHaveLength(4);
  });
});
