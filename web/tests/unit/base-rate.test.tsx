import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import { baseRateOf } from "@/lib/base-rate";
import { callTargetOf } from "@/lib/calls";
import { relationOf } from "@/lib/describe";
import { SMALL_N } from "@/components/RangeRows";
import { YourCall } from "@/components/YourCall";
import type { Card } from "@/lib/types";

const cards = fixtures.briefs.flatMap((b) => (b.data_pack.cards as unknown as Card[]).map((c) => ({ date: b.date, c })));
const find = (date: string, ticker: string) => cards.find((x) => x.date === date && x.c.ticker === ticker)!.c;
const baseOf = (c: Card) => {
  const t = callTargetOf(c.check, c.lead.subject);
  return baseRateOf(c.similar_trigger, c.ticker, { context: relationOf(c, c.similar_trigger) === "context", relativeOnly: t.relativeOnly, instruments: t.instruments });
};

describe("the base rate by the call form", () => {
  it("one line per stored horizon, the same sentence as the card's short form, from the stored share_up", () => {
    const hd = find("2024-12-03", "HD");
    const b = baseOf(hd)!;
    expect(b.instrument).toBe("HD");
    expect(b.lines.map((l) => l.horizon)).toEqual([1, 5, 20, 60]);
    const o = hd.similar_trigger!.outcomes["5"]!;
    expect([o.analogs.n, Math.round(o.analogs.share_up! * o.analogs.n), Math.round(o.ordinary.share_up! * 100)]).toEqual([34, 13, 51]);
    expect(b.lines[1]!.text).toBe("After 5 trading days, higher in 13 of 34 cases like this; over all days, 51% of the time.");
  });

  it("a horizon with fewer than SMALL_N days counted says so, with no figure; no lines at all when no horizon has enough", () => {
    const cper = find("2024-05-07", "CPER");
    const ns = Object.fromEntries(Object.entries(cper.similar_trigger!.outcomes).map(([h, o]) => [h, o.analogs.n]));
    expect(ns).toEqual({ "1": 10, "5": 10, "20": 9, "60": 8 });
    for (const l of baseOf(cper)!.lines) {
      if (ns[String(l.horizon)]! >= SMALL_N) expect(l.text).toMatch(/, higher in \d+ of 10 cases like this; over all days, \d+% of the time\.$/);
      else expect(l.text).toBe(`After ${l.horizon} trading days: too few cases.`);
    }
    expect(baseOf(find("2024-07-16", "HYG"))).toBeNull();
  });

  it("not for days shown for context, not for a call against a benchmark, not without matching days", () => {
    const tmo = find("2024-10-11", "TMO");
    expect(relationOf(tmo, tmo.similar_trigger)).toBe("context");
    expect(baseOf(tmo)).toBeNull();
    const hd = find("2024-12-03", "HD");
    expect(baseRateOf(hd.similar_trigger, "HD", { context: false, relativeOnly: true, instruments: ["HD"] })).toBeNull();
    expect(baseRateOf(hd.similar_trigger, "HD", { context: false, instruments: ["SPY"] })).toBeNull();
    expect(baseRateOf(null, "HD", { context: false, instruments: ["HD"] })).toBeNull();
  });

  it("the form: every line in one cell, the default horizon's marked, the trading days named", () => {
    const hd = find("2024-12-03", "HD");
    const html = renderToStaticMarkup(
      <YourCall date="2024-12-03" cardId="x" target={callTargetOf(hd.check, hd.lead.subject)} benchmarks={["SPY"]} enabled base={baseOf(hd)} />,
    );
    expect(html.match(/data-testid="call-base-line"/g)).toHaveLength(4);
    expect(html).toMatch(/data-horizon="5" data-default=""/);
    expect(html).toContain("5 trading days");
    expect(html).not.toMatch(/sessions?</);
    // A call against a benchmark hides the line (CSS :has): those directions carry the mark.
    const marked = (name: string) => [...html.matchAll(/<input [^>]*>/g)].map((m) => m[0])
      .filter((i) => i.includes(`name="${name}"`) && i.includes('data-off-base=""')).map((i) => /value="([^"]+)"/.exec(i)![1]);
    expect(marked("direction")).toEqual(["over", "under"]);
  });

  it("with two instruments, the line names the one it is about, and the other is marked off it", () => {
    const vix = find("2024-07-16", "VIX");
    const target = { instruments: ["VIX", "SPY"] };
    const base = baseRateOf(vix.similar_trigger, "VIX", { context: false, instruments: target.instruments });
    const html = renderToStaticMarkup(<YourCall date="2024-07-16" cardId="x" target={target} benchmarks={[]} enabled base={base} />);
    expect(html).toContain(">VIX: After 5 trading days");
    const marked = [...html.matchAll(/<input [^>]*>/g)].map((m) => m[0])
      .filter((i) => i.includes('name="instrument"') && i.includes('data-off-base=""')).map((i) => /value="([^"]+)"/.exec(i)![1]);
    expect(marked).toEqual(["SPY"]);
  });
});
