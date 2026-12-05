import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { delta, pct, pctSign, printedSign } from "@/lib/format";
import { BETA_DIGITS, PER_TYPICAL_DIGITS, UNIT_DIGITS, betaText, signAttr, unitParts } from "@/lib/industries";
import { moveDigits, moveText } from "@/lib/library";
import { SplitBar } from "@/components/SplitBar";
import { SpyMove } from "@/components/DayRow";
import type { GlanceRow } from "@/lib/types";

// A colour, an arrow or an up/down mark beside a figure follows the figure as printed: one that prints as zero gets
// the neutral mark. printedSign shares the formatters' rounding, so the mark and the text agree at every value.

/** −1, 0 or 1 from a printed figure: its minus, or a plus, or neither. */
const signOfText = (t: string): -1 | 0 | 1 => (t.startsWith("−") ? -1 : t.startsWith("+") ? 1 : 0);

describe("printedSign agrees with the printed text", () => {
  // Values around each precision's half-way points, both sides of zero, including the binary edge cases.
  const around = (step: number) => [-1.5, -1, -0.5, -0.49, -0.4, -0.04, 0, 0.04, 0.4, 0.49, 0.5, 1, 1.5].map((k) => k * step);
  it.each([0, 1, 2, 3])("delta at %i places", (digits) => {
    for (const x of around(10 ** -digits)) expect(printedSign(x, digits)).toBe(signOfText(delta(x, digits)));
  });
  it.each([0, 1, 2])("pct at %i places", (digits) => {
    for (const x of around(10 ** -digits / 100)) expect(pctSign(x, digits)).toBe(signOfText(pct(x, { digits })));
  });
  it("is 0 for a missing value", () => {
    for (const x of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(printedSign(x as number, 2)).toBe(0);
    expect(pctSign(null)).toBe(0);
  });
});

describe("industries cells: colour only for a figure that prints signed", () => {
  it("a return, a beta and a figure per typical move", () => {
    expect(signAttr(-0.003, UNIT_DIGITS)).toBeUndefined();
    expect(unitParts(-0.003, "%")).toEqual(["0.00", "%"]);
    expect(signAttr(-0.005, UNIT_DIGITS)).toBe(-1);
    expect(signAttr(0.003, BETA_DIGITS)).toBeUndefined();
    expect(betaText(0.003)).toBe("0.00");
    expect(signAttr(2.51, BETA_DIGITS)).toBe(1);
    expect(signAttr(-0.0004, PER_TYPICAL_DIGITS)).toBeUndefined();
    expect(signAttr(-0.0005, PER_TYPICAL_DIGITS)).toBe(-1);
    expect(signAttr(null, UNIT_DIGITS)).toBeUndefined();
  });
});

describe("claim chart points: the claim table's precision", () => {
  it("bp to one place, every other unit to two", () => {
    expect(moveDigits("bp")).toBe(1);
    expect(moveDigits("%")).toBe(2);
    expect(moveDigits("pp")).toBe(2);
    expect(moveDigits(null)).toBe(2);
    // A stored 0.0008% prints 0.00%, so its point is the flat mark; 0.075% prints +0.08%.
    expect(moveText(0.0008, "%")).toBe("0.00%");
    expect(printedSign(0.0008, moveDigits("%"))).toBe(0);
    expect(printedSign(0.075, moveDigits("%"))).toBe(1);
    expect(printedSign(-0.04, moveDigits("bp"))).toBe(0);
  });
});

describe("the S&P 500 day row", () => {
  const spy = (r: number) => ({ ticker: "SPY", return: r, percentile: 0.5, n_history: 2520, n_as_extreme: 1000 }) as unknown as GlanceRow;
  it("a move that prints as 0.00% has the flat mark and no bar", () => {
    const html = renderToStaticMarkup(<SpyMove spy={spy(-0.00004)} />);
    expect(html).toContain('data-dir="flat"');
    expect(html).toContain(">0.00%<");
    expect(html).not.toContain("spy__fill");
  });
  it("a move that prints signed keeps its side and its bar", () => {
    const html = renderToStaticMarkup(<SpyMove spy={spy(-0.00005)} />);
    expect(html).toContain('data-dir="down"');
    expect(html).toContain(">−0.01%<");
    expect(html).toContain("spy__fill");
  });
});

describe("the split bar", () => {
  const split = { ticker: "ACN", return: 0.0773, market: 0.0366, sector: 0.0162, leftover: 0.0245, beta_market: 1.3566, sector_fund: "XLK" };
  it("a part that prints as 0.00% draws no bar and no colour; its neighbours keep theirs", () => {
    const html = renderToStaticMarkup(<SplitBar split={{ ...split, sector: -0.00004, market: -0.01 }} headingId="s" />);
    expect(html).toContain("0.00% with its sector (XLK)");
    expect(html).not.toContain("+0.00%");
    const rows = html.split('class="split__row').slice(1);
    const sector = rows.find((r) => r.includes("Sector (XLK)"))!;
    expect(sector).toContain(">0.00%<");
    expect(sector).not.toContain("split__bar ");
    expect(rows.find((r) => r.includes("Market"))!).toContain("split__bar--down");
    expect(rows.find((r) => r.includes("ACN itself"))!).toContain("split__bar--up");
  });
});
