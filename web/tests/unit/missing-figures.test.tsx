import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { describe as sentenceOf } from "@/lib/describe";
import { moveLine } from "@/lib/past-cases";
import { MINUS } from "@/lib/format";
import type { CalendarEvent, CheckResult, PastCase, SimilarTrigger as Trigger, Split } from "@/lib/types";
import { SimilarTrigger } from "@/components/SimilarTrigger";
import { SplitBar } from "@/components/SplitBar";
import { EventItem } from "@/components/Context";
import { textOf } from "./text";

/*
 * A figure the pack does not have, in a sentence. The sentence's main figure: say in words that it is not there. A
 * figure beside it: leave out the words that need it. Never "n/a" in a sentence, and never a number nobody stored.
 */

const MISSING = [null, undefined, Number.NaN];
const card = (check: string, subject: string, detail: Record<string, unknown>, value: number | null = null) =>
  ({ check, subject, value, detail }) as unknown as CheckResult;
const GONE = "is not in this day’s data.";

/** Per kind of card: a whole detail, its sentence, and what the sentence becomes without each figure it uses. */
const KINDS: { kind: string; check: string; subject: string; detail: Record<string, unknown>; whole: string; without: Record<string, string> }[] = [
  {
    kind: "went its own way", check: "own_way", subject: "HD",
    detail: { driver: "XLY", actual: 0.0544, expected: -0.0063, residual: 0.0607 },
    whole: `HD rose 5.44% when its usual link to XLY implied ${MINUS}0.63%, leaving +6.07% beyond it.`,
    without: {
      actual: `How much HD moved ${GONE}`,
      driver: "HD rose 5.44%.",
      expected: "HD rose 5.44%.",
      residual: `HD rose 5.44% when its usual link to XLY implied ${MINUS}0.63%.`,
    },
  },
  {
    kind: "broken pair", check: "broken_pair", subject: "SPY|TLT",
    detail: { a: "SPY", b: "TLT", return_a: -0.0442, return_b: -0.0425, usually: "opposite", rho_60d: -0.47 },
    whole: `SPY fell 4.42% and TLT fell 4.25%. They usually move in opposite directions (60-day correlation ${MINUS}0.47).`,
    without: {
      a: `How SPY and TLT moved ${GONE}`,
      b: `How SPY and TLT moved ${GONE}`,
      return_a: `How SPY and TLT moved ${GONE}`,
      return_b: `How SPY and TLT moved ${GONE}`,
      usually: "SPY fell 4.42% and TLT fell 4.25%.",
      rho_60d: "SPY fell 4.42% and TLT fell 4.25%. They usually move in opposite directions.",
    },
  },
  {
    kind: "breadth", check: "under_surface", subject: "market:breadth",
    detail: { measure: "share of stocks rising", share_up: 0.31, expected_share_up: 0.52, spy_return: 0.001 },
    whole: "31% of stocks rose, against 52% expected for an S&P 500 move of +0.10%.",
    without: {
      share_up: `How many stocks rose ${GONE}`,
      expected_share_up: "31% of stocks rose.",
      spy_return: "31% of stocks rose.",
    },
  },
  {
    kind: "equal-weight gap", check: "under_surface", subject: "market:equal_weight_gap",
    detail: { measure: "equal-weight minus cap-weight S&P 500", gap: -0.012, spy_return: 0.001 },
    whole: `equal-weight minus cap-weight S&P 500: a gap of ${MINUS}1.20% with the S&P 500 at +0.10%.`,
    without: {
      gap: "equal-weight minus cap-weight S&P 500: not in this day’s data.",
      spy_return: `equal-weight minus cap-weight S&P 500: a gap of ${MINUS}1.20%.`,
    },
  },
  {
    kind: "sector spread", check: "under_surface", subject: "market:sector_spread",
    detail: { measure: "best minus worst sector", spread: 0.041, best: "XLK", worst: "XLU" },
    whole: "best minus worst sector: a spread of 4.10% between XLK (best) and XLU (worst).",
    without: {
      spread: "best minus worst sector: not in this day’s data.",
      best: "best minus worst sector: a spread of 4.10%.",
      worst: "best minus worst sector: a spread of 4.10%.",
    },
  },
  {
    kind: "fear gauge", check: "fear_gauge", subject: "VIX",
    detail: { vix: 51.4, vix_change_pct: 0.3, spy_return: -0.0058, expected_change_pct: 0.012 },
    whole: `The VIX rose 30.0% to 51.4, when an S&P 500 move of ${MINUS}0.58% usually comes with +1.2%.`,
    without: {
      vix_change_pct: `How much the VIX moved ${GONE}`,
      vix: `The VIX rose 30.0%, when an S&P 500 move of ${MINUS}0.58% usually comes with +1.2%.`,
      spy_return: "The VIX rose 30.0% to 51.4.",
      expected_change_pct: "The VIX rose 30.0% to 51.4.",
    },
  },
  {
    kind: "run of days", check: "streak", subject: "TMO",
    detail: { measure: "run length", run: -9 },
    whole: "TMO has fallen 9 days in a row.",
    without: { run: `How many days in a row TMO moved the same way ${GONE}` },
  },
  {
    kind: "200-day average", check: "streak", subject: "JNJ:200d",
    detail: { measure: "distance from 200-day average", distance: -0.51 },
    whole: "JNJ is 51.0% below its 200-day average.",
    without: { distance: `How far JNJ is from its 200-day average ${GONE}` },
  },
  {
    kind: "company results", check: "data_surprise", subject: "event:ACME",
    detail: { name: "Acme’s EPS", actual: 2.1, expected: 1.95 },
    whole: "Acme’s EPS: actual 2.1 against the provider’s estimate of 1.95.",
    without: {
      name: "ACME: actual 2.1 against the provider’s estimate of 1.95.",
      actual: "Acme’s EPS: the actual figure is not in this day’s data.",
      expected: "Acme’s EPS: actual 2.1.",
    },
  },
  {
    kind: "news coverage", check: "news_spike", subject: "topic:tariffs",
    detail: { share_of_coverage: 0.00412 },
    whole: "Coverage of “tariffs” reached 0.412% of world news.",
    without: { share_of_coverage: `How much of world news was about “tariffs” ${GONE}` },
  },
  {
    kind: "volume", check: "volume", subject: "KTOS",
    detail: { ratio_to_20d: 3.24 },
    whole: "KTOS traded 3.2× its 20-day average volume.",
    without: { ratio_to_20d: `How KTOS’s trading volume compared with its 20-day average ${GONE}` },
  },
];

describe("a card's sentence without one of its figures", () => {
  for (const k of KINDS) {
    it(k.kind, () => {
      expect(sentenceOf(card(k.check, k.subject, k.detail))).toBe(k.whole);
      // Every figure the case holds is tried: a new one cannot be added here without its sentence.
      expect(Object.keys(k.without).sort()).toEqual(Object.keys(k.detail).filter((f) => f !== "measure").sort());
      for (const [field, text] of Object.entries(k.without)) {
        for (const gone of MISSING) {
          expect(sentenceOf(card(k.check, k.subject, { ...k.detail, [field]: gone })), `${field}: ${gone}`).toBe(text);
        }
      }
    });
  }

  it("a move of its own", () => {
    for (const gone of MISSING) {
      expect(sentenceOf(card("size", "ACN", {}, gone as number | null))).toBe(`How much ACN moved ${GONE}`);
    }
  });

  it("no detail at all, on any kind of card", () => {
    for (const k of [...KINDS, { check: "size", subject: "ACN" }]) {
      const text = sentenceOf(card(k.check, k.subject, {}));
      expect(text, k.check).toContain("not in this day’s data.");
      expect(text, k.check).not.toMatch(/n\/a|undefined|NaN|null| {2}|\b0 days/);
    }
  });
});

describe("the move in parts, without a part", () => {
  const split: Split = { ticker: "KTOS", return: 0.0401, market: -0.0058, sector: 0.0039, leftover: 0.042, sector_fund: "XLI", beta_market: 1.1 };
  const html = (s: Split) => renderToStaticMarkup(<SplitBar split={s} headingId="h" />);

  it("one part missing: no bars, and one sentence that says so", () => {
    for (const part of ["market", "sector", "leftover"] as const) {
      const out = html({ ...split, [part]: null });
      expect(out, part).toContain("How much of KTOS’s +4.01% went with the market and its sector (XLI), and how much was left over, is not in this day’s data.");
      expect(out, part).not.toMatch(/n\/a|data-testid="split-bar"|adds? up|0\.00%/);
    }
  });

  it("no fund: the sector is not asked for, and a stored sector of nothing does not hide the split", () => {
    const out = html({ ...split, sector_fund: null, sector: null });
    expect(out).toContain('data-testid="split-bar"');
    expect(out).not.toContain("n/a");
    expect(html({ ...split, sector_fund: null, market: null })).toContain("How much of KTOS’s +4.01% went with the market, and how much was left over, is not in this day’s data.");
  });

  it("the move itself missing", () => {
    expect(html({ ...split, return: null })).toContain("How much of KTOS’s move went with the market and its sector (XLI), and how much was left over, is not in this day’s data.");
  });

  it("no beta: the note leaves its figure out", () => {
    const out = textOf(html({ ...split, beta_market: null }));
    expect(out).not.toContain("n/a");
    expect(out).toContain("move times KTOS’s beta, fitted on the prior 60");
  });
});

describe("a past case without its move", () => {
  it("gives its size alone, with no direction", () => {
    const c = { move: { return: null, z: -5.5 }, swing_note: null, market_day: false } as unknown as PastCase;
    expect(moveLine(c)).toBe("moved by 5.5 times its usual daily swing");
  });
});

describe("what usually followed, too few cases: the line on all days", () => {
  const out = (up: Record<string, number | null>) => {
    const o = (share_up: number | null) => ({ n: 3, median: 0.01, p10: -0.02, p90: 0.03, share_up });
    const trigger = {
      rule: "a move like this", dates: ["2020-01-02", "2021-01-04", "2022-01-03"], n_matches: 3, cases: [{ date: "2020-01-02", returns: { 1: 0.01, 5: 0.02, 20: 0.03 } }],
      outcomes: Object.fromEntries(Object.entries(up).map(([h, v]) => [h, { analogs: o(0.5), ordinary: { ...o(v), n: 3000 } }])),
    } as unknown as Trigger;
    return textOf(renderToStaticMarkup(<SimilarTrigger trigger={trigger} subject="HD" check="size" headingId="h" />));
  };
  it("leaves out a horizon without its figure, and the whole line without any", () => {
    expect(out({ 1: 0.52, 5: 0.54, 20: 0.58 })).toContain("For comparison, all days rose 52% of the time after 1 day, 54% of the time after 5 days and 58% of the time after 20 days.");
    expect(out({ 1: null, 5: 0.54, 20: 0.58 })).toContain("For comparison, all days rose 54% of the time after 5 days and 58% of the time after 20 days.");
    expect(out({ 1: 0.52, 5: 0.54, 20: null })).toContain("For comparison, all days rose 52% of the time after 1 day and 54% of the time after 5 days.");
    expect(out({ 1: null, 5: 0.54, 20: null })).toContain("For comparison, all days rose 54% of the time after 5 days.");
    const none = out({ 1: null, 5: null, 20: null });
    expect(none).toContain("What HD did next, case by case:");
    expect(none).not.toMatch(/For comparison|n\/a/);
  });
});

describe("a day's event", () => {
  const item = (e: Partial<CalendarEvent>, withDate = false) =>
    renderToStaticMarkup(<EventItem e={{ name: "CPI", time_et: "08:30", ...e } as CalendarEvent} withDate={withDate} />).replace(/<[^>]+>/g, "");
  it("a release carries no estimate: its figure stands alone", () => {
    for (const expected of [null, undefined]) expect(item({ actual: 3.1, expected })).toBe("08:30 ET CPI: actual 3.1");
  });
  it("an estimate is said to be one, made before the release, and never this site's own view", () => {
    expect(item({ actual: 3.4, expected: 3.3, unit: "%" })).toBe("08:30 ET CPI: actual 3.4%, the estimate before the release was 3.3%");
  });
  it("a company's results: earnings per share in dollars, and the provider's estimate", () => {
    const eps = { name: "ACME earnings", time_et: "bmo", unit: "EPS" };
    expect(item({ ...eps, actual: -0.2, expected: 1.9504 })).toBe(`Before the open ACME earnings: EPS ${MINUS}$0.20, the provider’s estimate was $1.95`);
    expect(item({ ...eps, actual: 2.1, expected: null })).toBe("Before the open ACME earnings: EPS $2.10");
    expect(item({ ...eps, actual: null, expected: 1.95 })).toBe("Before the open ACME earnings");
  });
  it("the time is in words: never the pack's code", () => {
    expect(item({ time_et: "amc" })).toBe("After the close CPI");
    expect(item({ time_et: "amc", date: "2026-11-25" }, true)).toBe("Nov 25, 2026, after the close CPI");
    // The feed's "during market hours" is stored as 12:00: a time nobody gave. Only for a company's results.
    expect(item({ name: "ACME earnings", time_et: "12:00", unit: "EPS" })).toBe("During market hours ACME earnings");
    expect(item({ time_et: "12:00", unit: "%" })).toBe("12:00 ET CPI");
    for (const time_et of [null, undefined, "tbd"]) expect(item({ time_et })).toBe("Time not given CPI");
  });
});
