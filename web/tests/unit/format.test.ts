import { describe, expect, it } from "vitest";
import {
  MINUS, bp, bpOfFraction, corr, flagsVsChance, num, pct, ratio, rarity, share, z,
} from "@/lib/format";

describe("pct (signed returns)", () => {
  it("shows a sign on any figure that is not zero, two decimals", () => {
    expect(pct(0.012849)).toBe("+1.28%");
    expect(pct(0)).toBe("0.00%");
  });
  it("uses the true minus sign, not a hyphen", () => {
    expect(pct(-0.0401)).toBe(`${MINUS}4.01%`);
    expect(pct(-0.0401)).not.toContain("-");
    expect(MINUS).toBe("−");
  });
  it("does not print negative zero, nor a sign on a zero", () => {
    expect(pct(-0.00001)).toBe("0.00%");
  });
  it("can be unsigned", () => {
    expect(pct(0.0771, { sign: false })).toBe("7.71%");
  });
});

describe("missing values", () => {
  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY])("%s renders n/a", (v) => {
    expect(pct(v as number)).toBe("n/a");
    expect(z(v as number)).toBe("n/a");
    expect(bp(v as number)).toBe("n/a");
    expect(corr(v as number)).toBe("n/a");
    expect(ratio(v as number)).toBe("n/a");
    expect(num(v as number)).toBe("n/a");
  });
});

describe("other formats", () => {
  it("basis points, z, correlation, ratio", () => {
    expect(bp(3.2)).toBe("+3 bp");
    expect(bp(-12.6)).toBe(`${MINUS}13 bp`);
    expect(z(6.66)).toBe("+6.7");
    expect(z(-11.12)).toBe(`${MINUS}11.1`);
    expect(corr(-0.4575)).toBe(`${MINUS}0.46`);
    expect(ratio(3.9)).toBe("3.9×");
    expect(num(24.74, 1)).toBe("24.7");
    expect(num(2520, 0)).toBe("2,520");
  });
  it("share of days floors, so a near-maximum never reads 100%", () => {
    expect(share(0.99996)).toBe("99.9%");
    expect(share(0.44206)).toBe("44.2%");
    expect(share(1)).toBe("100%");
  });
});

describe("rarity", () => {
  const base = { n_history: 2520, history_since: "2014-02-13" };

  it("top of the scale: the most extreme of the days counted, not a bigger ratio", () => {
    const r = rarity({ ...base, percentile: 1, n_as_extreme: 0 });
    expect(r.kind).toBe("record");
    expect(r.text).toBe("The most extreme of the 2,520 days on record (since 2014)");
  });

  it("states the stored integer count", () => {
    const r = rarity({ ...base, percentile: 0.9988, n_as_extreme: 3 });
    expect(r.kind).toBe("count");
    expect(r.text).toBe("As extreme on 3 of the past 2,520 days (about 1 in 840, since 2014)");
  });

  it("under a badge that gives the ratio, the sentence keeps its count and its year and leaves the ratio out", () => {
    const under = (k: number, extra = {}) => rarity({ ...base, percentile: 0.99, n_as_extreme: k, badged: true, ...extra });
    expect(under(3)).toMatchObject({ kind: "count", oneIn: 840, text: "As extreme on 3 of the past 2,520 days (since 2014)" });
    expect(under(3, { history_since: null }).text).toBe("As extreme on 3 of the past 2,520 days");
    expect(under(3, { daysNoun: "days on which the pair had a clear relationship" }).text)
      .toBe("As extreme on 3 of the past 2,520 days on which the pair had a clear relationship (since 2014)");
    // Nothing else about it changes.
    for (const k of [0, 1, 1260]) expect(under(k)).toEqual(rarity({ ...base, percentile: 0.99, n_as_extreme: k }));
  });

  it("n_as_extreme of 0 is the record even when ties pull the percentile below 1", () => {
    expect(rarity({ ...base, percentile: 0.9998, n_as_extreme: 0 }).kind).toBe("record");
  });

  it("one day: '1 of N' already is the ratio", () => {
    expect(rarity({ ...base, percentile: 0.9996, n_as_extreme: 1 }).text).toBe("As extreme on 1 of the past 2,520 days (since 2014)");
  });

  it("N never exceeds the number of days counted", () => {
    for (const k of [1, 2, 3, 7, 11, 25]) {
      const r = rarity({ ...base, percentile: 0.99, n_as_extreme: k });
      expect(r.oneIn ?? 0).toBeLessThanOrEqual(2520);
    }
  });

  it("drops the ratio when the move is common", () => {
    expect(rarity({ n_history: 2520, percentile: 0.5, n_as_extreme: 1260 }).text).toBe("As extreme on 1,260 of the past 2,520 days");
  });

  it("omits 'since' when the start date is unknown", () => {
    expect(rarity({ n_history: 400, percentile: 1, n_as_extreme: 0 }).text).toBe("The most extreme of the 400 days on record");
  });

  describe("packs without n_as_extreme fall back to the stored share", () => {
    it("rounding at the 100% boundary: just under 1 reads 99.9%, never the record", () => {
      const r = rarity({ ...base, percentile: 1 - 0.5 / 2520 });
      expect(r.kind).toBe("share");
      expect(r.text).toBe("Bigger than 99.9% of the past 2,520 days (since 2014)");
    });
    it("an exact 1 is the record", () => {
      expect(rarity({ ...base, percentile: 1 }).kind).toBe("record");
    });
  });

  it("reports unknown without history", () => {
    expect(rarity({ n_history: 0, percentile: null }).kind).toBe("unknown");
  });
});

describe("flags vs chance", () => {
  it("states the multiple when flags exceed chance", () => {
    expect(flagsVsChance(64, 5.17)).toBe("about 12 times what chance alone produces");
    expect(flagsVsChance(13, 5.2)).toBe("about 2.5 times what chance alone produces");
  });
  it("says fewer or about the same otherwise", () => {
    expect(flagsVsChance(2, 5.19)).toBe("fewer than chance alone produces");
    expect(flagsVsChance(5, 5.19)).toBe("about what chance alone produces");
    expect(flagsVsChance(6, 5.19)).toBe("about what chance alone produces");
  });
});

import { vsChanceShort } from "@/lib/format";
import { aboutExpected } from "@/lib/verdict";

describe("day list short forms", () => {
  it("vs chance", () => {
    expect(vsChanceShort(64, 5.17)).toBe("12×");
    expect(vsChanceShort(13, 5.2)).toBe("2.5×");
    expect(vsChanceShort(6, 5.19)).toBe("about the same");
    expect(vsChanceShort(2, 5.19)).toBe("fewer");
  });
  it("expected count", () => {
    expect(aboutExpected(5.17)).toBe("about 5");
    expect(aboutExpected(0.2)).toBe("fewer than 1");
  });
});

import { delta } from "@/lib/format";
it("delta", () => {
  expect(delta(2.24)).toBe("+2.2");
  expect(delta(-0.91)).toBe("−0.9");
  expect(delta(undefined)).toBe("n/a");
});

// A sign claims a direction: a change that prints as zero carries none, whichever side it came from, at every
// precision delta() is called with (0 to 3 digits); the first value that prints non-zero keeps its sign.
describe("delta prints a zero unsigned", () => {
  const cases: [digits: number, zeros: number[], up: [number, string], down: [number, string]][] = [
    [0, [0, -0.4, 0.4], [0.5, "+1"], [-0.5, "−1"]],
    [1, [0, -0.04, 0.04], [0.05, "+0.1"], [-0.05, "−0.1"]],
    [2, [0, -0.004, 0.004], [0.005, "+0.01"], [-0.005, "−0.01"]],
    [3, [0, -0.0004, 0.0004], [0.0005, "+0.001"], [-0.0005, "−0.001"]],
  ];
  it.each(cases)("at %i digits", (digits, zeros, [u, uText], [d, dText]) => {
    const zero = digits === 0 ? "0" : `0.${"0".repeat(digits)}`;
    for (const x of zeros) expect(delta(x, digits)).toBe(zero);
    expect(delta(u, digits)).toBe(uText);
    expect(delta(d, digits)).toBe(dText);
  });
  it("negative zero and the default precision", () => {
    expect(delta(-0)).toBe("0.0");
    expect(delta(-0.04)).toBe("0.0");
    expect(delta(0.04)).toBe("0.0");
    expect(delta(0.05)).toBe("+0.1");
    expect(delta(-0.05)).toBe("−0.1");
  });
});

// The same rule in every signed formatter: a figure that prints as zero carries no sign, from either side, at each
// precision it is called with; the first figure that prints non-zero keeps its sign.
describe("signed formatters print a zero unsigned", () => {
  type Row = [name: string, f: (x: number) => string, zeros: number[], zero: string, up: [number, string], down: [number, string]];
  const rows: Row[] = [
    ["pct, 2 digits", (x) => pct(x), [0, -0.00004, 0.00004], "0.00%", [0.00005, "+0.01%"], [-0.00005, "−0.01%"]],
    ["pct, 1 digit", (x) => pct(x, { digits: 1 }), [0, -0.0004, 0.0004], "0.0%", [0.0005, "+0.1%"], [-0.0005, "−0.1%"]],
    ["pct, 0 digits", (x) => pct(x, { digits: 0 }), [0, -0.004, 0.004], "0%", [0.005, "+1%"], [-0.005, "−1%"]],
    ["bp, 0 digits", (x) => bp(x), [0, -0.4, 0.4], "0 bp", [0.5, "+1 bp"], [-0.5, "−1 bp"]],
    ["bp, 1 digit", (x) => bp(x, 1), [0, -0.04, 0.04], "0.0 bp", [0.05, "+0.1 bp"], [-0.05, "−0.1 bp"]],
    ["z", (x) => z(x), [0, -0.04, 0.04], "0.0", [0.05, "+0.1"], [-0.05, "−0.1"]],
    ["corr", (x) => corr(x), [0, -0.004, 0.004], "0.00", [0.005, "+0.01"], [-0.005, "−0.01"]],
  ];
  it.each(rows)("%s", (_, f, zeros, zero, [u, uText], [d, dText]) => {
    for (const x of zeros) expect(f(x)).toBe(zero);
    expect(f(u)).toBe(uText);
    expect(f(d)).toBe(dText);
  });
  it("a fraction in basis points follows bp", () => {
    expect(bpOfFraction(-0.000004)).toBe("0.0 bp");
    expect(bpOfFraction(0.000005)).toBe("+0.1 bp");
  });
  it("unsigned figures are unchanged", () => {
    expect(num(-0.04)).toBe("0.0");
    expect(pct(0.0771, { sign: false })).toBe("7.71%");
    expect(pct(-0.0771, { sign: false })).toBe("−7.71%");
  });
});
