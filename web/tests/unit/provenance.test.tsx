import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Completeness } from "@/components/Completeness";
import { referenceSections } from "@/components/Context";
import { curveNoteText, curveSourceText, heldBackText, recoveredText } from "@/lib/provenance";
import type { DataPack } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";

// Analyst 7ce60b5: where the curve came from, a curve carried from an earlier day, and a complete day with a
// few small stocks that had no close. Every field is optional; older packs show nothing.
const brief = fixtures.briefs[0]!;
const NO_CLOSE = "no close today from the provider (not in EODHD's bulk file; the per-symbol call had none either)";
const RECOVERED = "today's close from EODHD's per-symbol end-of-day call (the bulk file had no row)";
const NOTE = "no Treasury curve published for 2026-12-01; yields as of 2026-11-30";

function packWith(extra: { macro?: object; completeness?: object; names?: object }): DataPack {
  const pack = structuredClone(brief.data_pack) as unknown as DataPack;
  pack.macro_glance = { ...pack.macro_glance, ...extra.macro };
  if (extra.completeness) pack.completeness = { complete: true, reasons: [], ...extra.completeness };
  if (extra.names) pack.held_back_names = extra.names;
  return pack;
}
const body = (pack: DataPack, id: string) =>
  renderToStaticMarkup(<>{referenceSections(pack, brief.date).find((s) => s.id === id)!.body}</>);
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&#x27;|&#39;/g, "'");

describe("held-back stocks on a complete day", () => {
  const hb = { names: ["HLT"], reason: NO_CLOSE, rule: "stocks only, at most 3 names", breadth: { stocks: 499, members: 500 } };

  it("names each stock, says the brief leaves it out, and what breadth was counted on", () => {
    expect(heldBackText({ complete: true, held_back: hb }, { HLT: "Hilton Worldwide" })).toBe(
      "No close from the provider for Hilton Worldwide (HLT), so it is left out of this day’s brief. Breadth counted on 499 of 500 stocks.",
    );
    expect(heldBackText({ complete: true, held_back: { ...hb, names: ["HLT", "AES"], breadth: { stocks: 498, members: 500 } } }, { HLT: "Hilton" }))
      .toBe("No close from the provider for Hilton (HLT) and AES, so they are left out of this day’s brief. Breadth counted on 498 of 500 stocks.");
  });

  it("is null-safe: no breadth, a bad breadth, no names, or an older pack", () => {
    expect(heldBackText({ complete: true, held_back: { ...hb, breadth: null } })).toBe(
      "No close from the provider for HLT, so it is left out of this day’s brief.",
    );
    for (const breadth of [{ stocks: 500, members: 500 }, { stocks: 501, members: 500 }, { stocks: 1.5, members: 500 }, { stocks: 499 }]) {
      expect(heldBackText({ complete: true, held_back: { ...hb, breadth } })).not.toContain("Breadth");
    }
    expect(heldBackText({ complete: true, held_back: { ...hb, names: [] } })).toBeNull();
    expect(heldBackText({ complete: true, held_back: { ...hb, names: ["", 3 as unknown as string] } })).toBeNull();
    expect(heldBackText({ complete: true })).toBeNull();
    expect(heldBackText(null)).toBeNull();
  });

  it("shows as one quiet line on a complete day, and inside the notice on an incomplete one", () => {
    const ok = renderToStaticMarkup(<Completeness value={{ complete: true, reasons: [], held_back: hb }} names={{ HLT: "Hilton Worldwide" }} />);
    expect(ok).toContain('data-testid="completeness-held-back"');
    expect(text(ok)).toContain("No close from the provider for Hilton Worldwide (HLT), so it is left out of this day’s brief.");
    expect(ok).not.toContain("did not arrive");
    const bad = renderToStaticMarkup(<Completeness value={{ complete: false, reasons: ["FRED DGS10 failed"], held_back: hb }} />);
    expect(bad).toContain("did not arrive");
    expect(bad).toContain('data-testid="completeness-held-back"');
    expect(renderToStaticMarkup(<Completeness value={{ complete: true, reasons: [] }} />)).toBe("");
  });
});

describe("the yield curve's provenance", () => {
  it("a curve from an earlier day: the run's note, under the yields", () => {
    expect(curveNoteText({ curve_note: NOTE })).toBe("No Treasury curve published for 2026-12-01; yields as of 2026-11-30.");
    expect(curveNoteText({ curve_note: "  " })).toBeNull();
    expect(curveNoteText({})).toBeNull();
    const html = body(packWith({ macro: { curve_note: NOTE } }), "glance");
    expect(html).toContain('data-testid="curve-note"');
    expect(html.indexOf("</dl>")).toBeLessThan(html.indexOf("curve-note"));
    expect(body(packWith({}), "glance")).not.toContain("curve-note");
  });

  it("where the curve came from, said once in how the checks work; nothing for an older pack or an unknown source", () => {
    expect(curveSourceText({ curve_source: "treasury" })).toBe("This day’s Treasury yields came from the Treasury’s daily yield-curve file (CSV).");
    expect(curveSourceText({ curve_source: "treasury_xml" })).toContain("XML feed");
    expect(curveSourceText({ curve_source: "treasury_daily_xml" })).toContain("yield.xml");
    expect(curveSourceText({ curve_source: "fred" })).toContain("FRED’s constant-maturity");
    expect(curveSourceText({ curve_source: null })).toBe("No source had a Treasury yield curve for this day.");
    expect(curveSourceText({ curve_source: "somewhere" })).toBeNull();
    expect(curveSourceText({})).toBeNull();
    expect(text(body(packWith({ macro: { curve_source: "fred" } }), "checks"))).toContain("This day’s Treasury yields came from FRED’s");
    expect(body(packWith({}), "checks")).not.toContain("checks-curve-source");
  });

  it("closes a second call filled in: one line per reason, provenance only", () => {
    const c = { complete: true, recovered: { MSFT: RECOVERED, AAPL: RECOVERED, X: "  " } };
    expect(recoveredText(c)).toEqual(["AAPL and MSFT: Today's close from EODHD's per-symbol end-of-day call (the bulk file had no row)."]);
    expect(recoveredText({ complete: true })).toEqual([]);
    expect(recoveredText({ complete: true, recovered: ["x"] as unknown as Record<string, string> })).toEqual([]);
    expect(text(body(packWith({ completeness: { recovered: { MSFT: RECOVERED } } }), "checks")))
      .toContain("MSFT: Today's close from EODHD's per-symbol end-of-day call");
  });
});
