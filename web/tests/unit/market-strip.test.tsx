import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import { MINUS } from "@/lib/format";
import { withoutPopovers } from "./text";
import { SHORT_NAMES, Z_DRAWN, marketStrip, stripRow, type StripRow } from "@/lib/market-strip";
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
    expect([spy.short, spy.level, spy.change, spy.tone, spy.beyond]).toEqual(["S&P 500", null, `${MINUS}4.42%`, "down", -1]);
    expect(spy.badge).toEqual({ rate: "≈\u00a01 in 230", counts: "11 of 2,520 days" });
    expect(spy.sentence).toBe(
      `S&P 500 (SPY): down 4.42%. Robust z ${MINUS}5.1, past the drawn scale. As extreme on 11 of the past 2,520 days (about 1 in 230, since 2014).`,
    );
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

  it("colours a change only when it prints signed, at the precision printed beside it", () => {
    const at = (over: Record<string, unknown>) => {
      const r = stripRow(row({ id: "2s10s", kind: "curve", level: 0.51, ...over }), "2024-12-02");
      return [r.change, r.tone];
    };
    // A curve change of +0.4 bp prints "0 bp" and is said "unchanged": no tint, from either side, past the threshold.
    expect(at({ change: 0.4, z: 1.5 })).toEqual(["0 bp", "neutral"]);
    expect(at({ change: -0.4, z: -1.5 })).toEqual(["0 bp", "neutral"]);
    expect(stripRow(row({ id: "2s10s", kind: "curve", level: 0.51, change: 0.4, z: 1.5 }), "2024-12-02").sentence).toContain("unchanged");
    // A neighbour that prints signed keeps its tint.
    expect(at({ change: 0.6, z: 1.5 })).toEqual(["+1 bp", "up"]);
    expect(at({ change: -0.6, z: -1.5 })).toEqual([`${MINUS}1 bp`, "down"]);
    // VIX prints at one place, a fund at two.
    expect(stripRow(row({ id: "VIX", kind: "vix", level: 20, change: 0.04, z: 1.5 }), "2024-12-02").tone).toBe("neutral");
    expect(stripRow(row({ id: "VIX", kind: "vix", level: 20, change: 0.05, z: 1.5 }), "2024-12-02").tone).toBe("up");
    expect(stripRow(row({ change: 0.004, z: 1.5 }), "2024-12-02").tone).toBe("neutral");
    expect(stripRow(row({ change: 0.005, z: 1.5 }), "2024-12-02").tone).toBe("up");
  });

  // A rate never shows without the counts it is taken over, in the badge and in the sentence; and the rarer the move,
  // the more surely it has a badge (the second-rarest move once had none, while the third-rarest did).
  describe("the rarity ladder, over 2,520 days", () => {
    const at = (over: Record<string, unknown>) => stripRow(row({ z: 4, change: 3, n_history: 2520, history_since: "2015-01-02", ...over }), "2024-12-02");
    it("the record: rarest of the days counted", () => {
      const r = at({ n_as_extreme: 0 });
      expect(r.badge).toEqual({ rate: null, counts: "Rarest of 2,520 days" });
      expect(r.sentence).toContain(". The most extreme of the 2,520 days on record (since 2015).");
    });
    it("as extreme on one other day: its own ratio, so the count alone", () => {
      const r = at({ n_as_extreme: 1 });
      expect(r.badge).toEqual({ rate: null, counts: "1 of 2,520 days" });
      expect(r.sentence).toContain(". As extreme on 1 of the past 2,520 days (since 2015).");
    });
    it("on two: the rate and the counts", () => {
      const r = at({ n_as_extreme: 2 });
      expect(r.badge).toEqual({ rate: "≈\u00a01 in 1,300", counts: "2 of 2,520 days" });
      expect(r.sentence).toContain(". As extreme on 2 of the past 2,520 days (about 1 in 1,300, since 2015).");
    });
    it("up to a tenth of days still earns it; past a tenth, no badge and no rarity in the sentence", () => {
      const edge = at({ n_as_extreme: 252 });
      expect(edge.badge).toEqual({ rate: "≈\u00a01 in 10", counts: "252 of 2,520 days" });
      expect(edge.sentence).toContain("As extreme on 252 of the past 2,520 days (about 1 in 10, since 2015).");
      const above = at({ n_as_extreme: 253 });
      expect(above.badge).toBeNull();
      expect(above.sentence).not.toContain("2,520");
    });
    it("a record from the percentile alone still carries its n", () => {
      const r = at({ n_as_extreme: undefined, percentile: 1 });
      expect(r.badge).toEqual({ rate: null, counts: "Rarest of 2,520 days" });
      expect(r.sentence).toContain("The most extreme of the 2,520 days on record");
    });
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
    // The fallback names a display/1 row exactly as display/2 ships it, so an older day reads the same.
    expect(pack.display.glance.rows.map((r) => [r.id, r.short])).toEqual(Object.entries(SHORT_NAMES));
    expect(stripRow(row({ id: "EFA", name: "Developed markets (EFA)" }), "2024-12-02").short).toBe("Developed markets (EFA)");
  });

  it("reads display/1 and display/2 alike: the version is not checked, and `short` is optional in either", () => {
    const glanceRows = pack.display.glance.rows;
    // display/1, as stored for 2026-12-02: no `short`, so the fixed table names the rows.
    const v1 = marketStrip({ display: { version: "display/1", glance: { rows: glanceRows.map(({ short: _s, ...r }) => r) } } }, DAY)!;
    expect(v1.map((r) => r.short)).toEqual(Object.values(SHORT_NAMES));
    // display/2 adds `short` to each row, which wins over the table; a row without one still falls back.
    const v2rows = glanceRows.map((r, i) => (i === 0 ? { ...r, short: undefined } : { ...r, short: `${SHORT_NAMES[r.id as string]} (pack)` }));
    const v2 = marketStrip({ display: { version: "display/2", glance: { rows: v2rows } } }, DAY)!;
    expect(v2[0]!.short).toBe("S&P 500");
    expect(v2[1]!.short).toBe("Nasdaq 100 (pack)");
    // Everything but the name is the same either way.
    expect(v2.map(({ short: _s, ...r }) => r)).toEqual(v1.map(({ short: _s, ...r }) => r));
  });

  it("a pack without display.glance, or with no rows, has no strip", () => {
    expect(marketStrip({}, DAY)).toBeNull();
    expect(marketStrip({ display: { glance: { rows: [] } } }, DAY)).toBeNull();
    expect(marketStrip(pack, DAY)).toHaveLength(12);
  });
});

describe("MarketStrip", () => {
  const html = renderToStaticMarkup(<MarketStrip title="Markets on Dec 3" rows={marketStrip(pack, DAY)!} />);
  it("has a visible heading, the legend that says what colour means, and a row per market with its sentence", () => {
    expect(html).toContain(">Markets on Dec 3</h2>");
    expect(html).toContain("Blue dots rose, orange dots fell, by more than one usual daily swing.");
    expect(html.match(/data-testid="strip-row"/g)).toHaveLength(12);
    expect(html.match(/data-testid="strip-mark"/g)).toHaveLength(11);
    expect(html).toContain('<span class="visually-hidden">S&amp;P 500 (SPY): down 4.42%.');
    // The badge: the rate and its counts, the counts always.
    expect(html).toContain('data-testid="strip-rate">≈\u00a01 in 230 · </span><span data-testid="strip-counts">11 of 2,520 days</span>');
  });
  it("says what a grey label counts on a day that shows one, in place of the words on the past year; no other day speaks of a label", () => {
    const legend = (rows: StripRow[]) =>
      withoutPopovers(/data-testid="strip-legend">([\s\S]*?)<\/p>/.exec(renderToStaticMarkup(<MarketStrip title="Markets" rows={rows} />))![1]!)
        .replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const lines = "entre line is a typical day, the faint lines one and two usual daily swings, a break past the end more than three. " +
      "Blue dots rose, orange dots fell, by more than one usual daily swing.";
    const rows = marketStrip(pack, DAY)!;
    const label = rows.findIndex((r) => r.badge);
    expect(label).toBeGreaterThanOrEqual(0);
    expect(legend(rows)).toBe(`The c${lines} A grey label counts the past days at least as far from usual.`);
    expect(legend([rows[label]!])).toContain("A grey label counts");
    // The same rows without their labels, and a row with nothing to show.
    expect(legend(rows.map((r) => ({ ...r, badge: null })))).toBe(`How unusual each change was against the past year: the c${lines}`);
  });
  it("draws on the server, hidden from assistive tech, which has the sentence", () => {
    expect(html.match(/<svg class="mstrip__svg" aria-hidden="true"/g)).toHaveLength(12);
  });
});
