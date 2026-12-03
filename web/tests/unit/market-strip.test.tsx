import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import { MINUS } from "@/lib/format";
import { SHORT_NAMES, Z_DRAWN, marketStrip, stripRow } from "@/lib/market-strip";
import { MarketStrip } from "@/components/MarketStrip";

const DAY = "2024-07-16";
const pack = packs.briefs.find((b) => b.date === DAY)!.data_pack as unknown as { display: { glance: { rows: Record<string, unknown>[] } } };
const rowOf = (id: string) => pack.display.glance.rows.find((r) => r.id === id)!;

/** A row as display.py writes it, with what a test changes. */
const row = (over: Record<string, unknown>) => ({
  id: "SPY", name: "S&P 500 (SPY)", kind: "fund", level: 590.1, level_units: "price", change: 0.5, change_units: "%",
  z: 0.5, percentile: 0.4, n_history: 2520, n_as_extreme: 1500, history_since: "2015-01-02", observed: "2024-12-02", stale: false,
  ...over,
});

describe("Markets today rows", () => {
  it("each kind prints its own figures and units, and a fund prints no level (an adjusted close)", () => {
    const spy = stripRow(rowOf("SPY"), DAY);
    expect([spy.short, spy.level, spy.change, spy.tone, spy.beyond, spy.badge]).toEqual(["S&P 500", null, `${MINUS}4.42%`, "down", -1, "About 1 in 230 days"]);
    expect(spy.sentence).toBe(`S&P 500 (SPY): down 4.42%. Robust z ${MINUS}5.1, past the drawn scale, about 1 in 230 days.`);
    expect(stripRow(rowOf("DGS2"), DAY)).toMatchObject({ short: "2-year yield", level: "5.49%", change: "0 bp" });
    expect(stripRow(rowOf("2s10s"), DAY)).toMatchObject({ short: "10y minus 2y", level: "0.51 pts", change: "0 bp" });
    expect(stripRow(rowOf("HYG-IEF"), DAY)).toMatchObject({ short: "Credit", level: "spread 3.70 pts", change: `${MINUS}0.02 pts` });
    expect(stripRow(rowOf("VIX"), DAY)).toMatchObject({ short: "VIX", level: "28.2", change: "+4.4 pts", tone: "up", beyond: 1 });
  });

  it("clamps only the drawing: a mark past ±3 sits at the end, and z itself is said as stored", () => {
    const far = stripRow(row({ z: -7.28, change: -5.3 }), "2024-12-02");
    expect(far.x).toBeCloseTo(50 - (3 / Z_DRAWN) * 50, 6);
    expect(far.sentence).toContain(`Robust z ${MINUS}7.3, past the drawn scale`);
    expect(stripRow(row({ z: 1.5, change: 1 }), "2024-12-02")).toMatchObject({ x: 50 + (1.5 / Z_DRAWN) * 50, beyond: 0 });
  });

  it("colours a mark only past one usual swing, on today's value, when its side agrees with the change's sign", () => {
    const tone = (over: Record<string, unknown>) => stripRow(row(over), "2024-12-02").tone;
    expect(tone({ z: 1.2, change: 0.8 })).toBe("up");
    expect(tone({ z: -1.2, change: -0.8 })).toBe("down");
    expect(tone({ z: 0.9, change: 0.8 })).toBe("neutral"); // within one swing
    expect(tone({ z: -1.4, change: 0.02 })).toBe("neutral"); // below the median, yet up: the colour would contradict the sign
    expect(tone({ z: 1.4, change: 0 })).toBe("neutral");
    expect(tone({ z: 2, change: 1, stale: true, observed: "2024-11-29" })).toBe("neutral");
  });

  it("an earlier day's value says so, is quieter, and claims no rarity", () => {
    const r = stripRow(row({ id: "DGS10", name: "10-year Treasury yield", kind: "yield", level: 4.21, change: 9, z: 3.5, n_as_extreme: 10, stale: true, observed: "2024-11-29" }), "2024-12-02");
    expect(r).toMatchObject({ stale: true, from: "Nov 29", level: "4.21%", change: "+9 bp", badge: null, tone: "neutral" });
    expect(r.sentence).toBe("10-year Treasury yield: at 4.21%, up 9 basis points, as of Nov 29, 2024. Robust z +3.5, past the drawn scale.");
  });

  it("a missing row prints the analyst's reason and nothing else; a row of an unknown shape says not available", () => {
    const m = stripRow({ id: "USO", name: "Oil (USO)", kind: "fund", missing: "no return for 2024-12-03", change: null }, "2024-12-03");
    expect(m).toMatchObject({ missing: "No return for 2024-12-03", change: null, x: null, badge: null });
    expect(m.sentence).toBe("Oil (USO): no return for 2024-12-03.");
    expect(stripRow({ id: "X", kind: "bond", change: 1 }, "2024-12-03")).toMatchObject({ missing: "Not available", short: "X" });
    expect(stripRow("nonsense", "2024-12-03").missing).toBe("Not available");
  });

  it("no score for the day: no mark, and the sentence says so rather than going silent", () => {
    const r = stripRow(rowOf("DGS10"), DAY);
    expect(r.x).toBeNull();
    expect(r.sentence).toBe("10-year Treasury yield: at 6.00%, unchanged. No score for the day.");
  });

  it("the pack's own short name wins; the fallback table covers the twelve; any other id prints its full name", () => {
    expect(stripRow(row({ short: "Stocks" }), "2024-12-02").short).toBe("Stocks");
    expect(Object.keys(SHORT_NAMES)).toEqual(pack.display.glance.rows.map((r) => r.id));
    expect(stripRow(row({ id: "EFA", name: "Developed markets (EFA)" }), "2024-12-02").short).toBe("Developed markets (EFA)");
  });

  it("a pack without display.glance, or with no rows, has no strip", () => {
    expect(marketStrip({}, DAY)).toBeNull();
    expect(marketStrip({ display: { glance: { rows: [] } } }, DAY)).toBeNull();
    expect(marketStrip(pack, DAY)).toHaveLength(12);
  });
});

describe("MarketStrip", () => {
  const html = renderToStaticMarkup(<MarketStrip rows={marketStrip(pack, DAY)!} />);
  it("has a visible heading, the legend that says what colour means, and a row per market with its sentence", () => {
    expect(html).toContain(">Markets today</h2>");
    expect(html).toContain("Blue dots rose, orange dots fell, by more than one usual swing.");
    expect(html.match(/data-testid="strip-row"/g)).toHaveLength(12);
    expect(html.match(/data-testid="strip-mark"/g)).toHaveLength(11);
    expect(html).toContain('<span class="visually-hidden">S&amp;P 500 (SPY): down 4.42%.');
  });
  it("draws on the server, hidden from assistive tech, which has the sentence", () => {
    expect(html.match(/<svg class="mstrip__svg" aria-hidden="true"/g)).toHaveLength(12);
  });
});
