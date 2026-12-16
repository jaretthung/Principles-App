import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import dev from "@/fixtures/event-explainers.json";
import type { ChainStep, EventExplainer, EventExplainers } from "@/lib/types";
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
    expect(tlt).toBe("Long Treasury bond prices fall Today’s reading points down. The price of TLT is held back until confirmed, so this step is not judged .");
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
    expect(tlt).toBe("Long Treasury bond prices fall Today’s reading points down. No move for TLT: not judged: price held back until confirmed .");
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
