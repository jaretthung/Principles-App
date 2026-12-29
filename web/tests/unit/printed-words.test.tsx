import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import real from "@/fixtures/pack-2026-11-24.real.json";
import { MINUS, dollars, movedBy, upTo } from "@/lib/format";
import { describe as describeCheck } from "@/lib/describe";
import { moveLine } from "@/lib/past-cases";
import { callMoveText, RELATIVE_UNITS } from "@/lib/calls";
import { dollars as epsDollars, plainNumber, withUnits } from "@/lib/events";
import { stripRow } from "@/lib/market-strip";
import { BenchmarkNotice } from "@/components/BenchmarkNotice";
import type { Card, CheckResult, PastCase } from "@/lib/types";

// Words and signs follow a figure as printed: a direction word (rose, fell, above, below, up, down) is chosen from
// the figure's sign at the precision it prints with, so a figure that prints as zero gets the neutral wording, and
// no figure carries a sign of its own making outside lib/format.ts.

describe("a direction verb follows the move as printed", () => {
  it("movedBy: a move that prints as 0.00% was unchanged, from either side; the first one that prints keeps its verb", () => {
    expect(movedBy(-0.00004)).toBe("was unchanged");
    expect(movedBy(0.00004)).toBe("was unchanged");
    expect(movedBy(-0.00005)).toBe("fell 0.01%");
    expect(movedBy(0.00005)).toBe("rose 0.01%");
    expect(movedBy(-0.0004, { digits: 1 })).toBe("was unchanged");
    expect(movedBy(-0.0006, { digits: 1 })).toBe("fell 0.1%");
  });

  const txn = (real as unknown as { cards: Card[] }).cards.find((c) => c.lead.subject.startsWith("TXN"))!.past_cases!;
  const base: PastCase = { ...txn.items[0]!, swing_note: null, market_day: false };
  const withMove = (r: number) => ({ ...base, move: { ...base.move, return: r, z: 0.02 } }) as PastCase;
  it("a past case: the same wording, before its size, whose sign is never the verb's", () => {
    expect(moveLine(withMove(-0.00004))).toBe("was unchanged, under 0.1 times its usual daily swing");
    expect(moveLine(withMove(0.00004))).toBe("was unchanged, under 0.1 times its usual daily swing");
    expect(moveLine(withMove(-0.00005))).toBe("fell 0.01%, under 0.1 times its usual daily swing");
    expect(moveLine(withMove(0.085))).toBe("rose 8.50%, under 0.1 times its usual daily swing");
    // A robust z counts from the middle day, so it can have the other sign: the verb is the return's.
    const opposite = { ...base, move: { ...base.move, return: 0.0002, z: -0.31 } } as PastCase;
    expect(moveLine(opposite)).toBe("rose 0.02%, 0.3 times its usual daily swing");
  });
});

describe("above or below an average follows the distance as printed", () => {
  const streak = (distance: number | null): CheckResult => ({
    value: null, z: 4, percentile: 1, n_history: 2520, direction: 1, alpha: 0.01, flagged: true, tail: 0.0004,
    check: "streak", subject: "JNJ:200d", detail: { measure: "distance from 200-day average", distance },
  });
  it("a distance that prints as 0.0% is at the average, with no figure", () => {
    expect(describeCheck(streak(-0.0004))).toBe("JNJ is at its 200-day average.");
    expect(describeCheck(streak(0.0004))).toBe("JNJ is at its 200-day average.");
  });
  it("one that prints keeps its side and its figure", () => {
    expect(describeCheck(streak(-0.0006))).toBe("JNJ is 0.1% below its 200-day average.");
    expect(describeCheck(streak(0.0006))).toBe("JNJ is 0.1% above its 200-day average.");
    expect(describeCheck(streak(-0.51))).toBe("JNJ is 51.0% below its 200-day average.");
  });
});

describe("a fund's gap with its index follows the gap as printed", () => {
  const cmp = (gap: number) => ({
    fund: "SPY", against: "members", index: "S&P 500", state: "gap", state_today: "gap",
    gaps: [{ date: "2024-12-03", fund_return: -0.0031, index_return: -0.0031 - gap, gap }],
  });
  const sentence = (gap: number) =>
    renderToStaticMarkup(<BenchmarkNotice benchmark={{ state: "gap", state_today: "gap", comparisons: [cmp(gap) as never] }} place="top" date="2024-12-03" />)
      .replace(/&amp;/g, "&");
  it("a gap that prints as 0.00% closed level with the index, with no figure", () => {
    expect(sentence(-0.00004)).toContain(`SPY closed level with the S&P 500 (SPY ${MINUS}0.31%, S&P 500 ${MINUS}0.31%, rebuilt from its members).`);
    expect(sentence(0.00004)).toContain("SPY closed level with the S&P 500 (");
  });
  it("one that prints keeps its side and its figure", () => {
    expect(sentence(-0.00005)).toContain("SPY closed 0.01% below the S&P 500 (");
    expect(sentence(0.0063)).toContain("SPY closed 0.63% above the S&P 500 (");
  });
});

describe("own signers now use the shared formatters", () => {
  it("a call's move: a move that prints as zero carries no sign", () => {
    expect(callMoveText(-0.001)).toBe("0.00%");
    expect(callMoveText(0.004, RELATIVE_UNITS, "SPY")).toBe("0.00 pts vs SPY");
    expect(callMoveText(-0.005)).toBe(`${MINUS}0.01%`);
    expect(callMoveText(1.84)).toBe("+1.84%");
    expect(callMoveText(-2.5, RELATIVE_UNITS, null)).toBe(`${MINUS}2.50 pts vs its benchmark`);
    expect(callMoveText(null)).toBeNull();
  });

  it("a release's number: never a minus on a figure that prints as zero; decimals shrink as it grows", () => {
    expect(plainNumber(-0.001)).toBe("0");
    expect(withUnits(-0.004, "%")).toBe("0%");
    expect(plainNumber(-0.21)).toBe(`${MINUS}0.21`);
    expect(plainNumber(0.4)).toBe("0.4");
    expect(plainNumber(-178.34)).toBe(`${MINUS}178.3`);
    expect(plainNumber(203510.4)).toBe("203,510");
    expect(upTo(-0.0004, 3)).toBe("0");
    expect(upTo(Number.NaN, 2)).toBe("n/a");
  });

  it("EPS: never a minus on a figure that prints as zero", () => {
    for (const f of [dollars, epsDollars]) {
      expect(f(-0.001)).toBe("$0.00");
      expect(f(-0.2)).toBe(`${MINUS}$0.20`);
      expect(f(1.1)).toBe("$1.10");
      expect(f(null)).toBe("n/a");
    }
  });

  const row = (over: Record<string, unknown>) => ({
    id: "SPY", name: "S&P 500 (SPY)", kind: "fund", level: 590.1, level_units: "price", change: 0.5, change_units: "%",
    z: 0.5, percentile: 0.4, n_history: 2520, n_as_extreme: 1500, history_since: "2015-01-02", observed: "2024-12-02", stale: false,
    ...over,
  });
  it("Markets today: a change that prints as zero is unsigned, said unchanged, and never coloured", () => {
    for (const change of [-0.004, 0.004]) {
      const r = stripRow(row({ change, z: -2 }), "2024-12-02");
      expect(r.change).toBe("0.00%");
      expect(r.sentence).toContain("unchanged");
      expect(r.tone).toBe("neutral");
    }
    const y = stripRow(row({ id: "DGS10", kind: "yield", level: 4.2, change: -0.4, z: -1.5 }), "2024-12-02");
    expect([y.change, y.tone]).toEqual(["0 bp", "neutral"]);
    // A change that prints keeps its sign, its words and its colour.
    const down = stripRow(row({ change: -0.005, z: -2 }), "2024-12-02");
    expect([down.change, down.tone]).toEqual([`${MINUS}0.01%`, "down"]);
    expect(down.sentence).toContain("down 0.01%");
  });
});

// Every sign is made in lib/format.ts. A sign built anywhere else (a "+" or a minus put in front of a number's
// digits, or chosen by a ternary) skips the rule that a figure printing as zero carries none, so it fails here.
describe("no hand-built sign prefixes outside lib/format.ts", () => {
  const ROOT = join(__dirname, "../..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
    });
  // An ASCII hyphen counts only as a whole string ("-") or at the head of a template (`-${x}`): that is how a sign is
  // built, and it keeps CSS offsets ("-50%") and custom properties ("--font-sans") out.
  const HYPHEN = String.raw`["'\x60]-["'\x60]|\x60-\$\{`;
  const SIGN = String.raw`(?:MINUS\b|\\u2212|−|["'\x60]\+["'\x60]|${HYPHEN})`;
  const DIGITS = String.raw`(?:toFixed\(|toLocaleString\(|NumberFormat)`;
  const RULES = [
    // A sign and a number's digits on one line.
    new RegExp(`${SIGN}.*${DIGITS}|${DIGITS}.*${SIGN}`),
    // A sign chosen by a ternary: `x < 0 ? MINUS : "+"`, `? "−" :`, `? "-" : ""`, `? \`${MINUS}${body}\``.
    new RegExp(String.raw`[?:]\s*(?:MINUS\b|["'\x60](?:\+|−|\\u2212|\$\{MINUS\})|${HYPHEN})`),
  ];
  const code = (line: string) => !/^\s*(?:\/\/|\/\*|\*)/.test(line);
  // Lines that build a sign as data, never printed, each by its exact text. lib/number-tokens.ts: a number token's sign
  // field, "-" for any explicit minus, as numbers.py writes it; tokens are only compared, never shown.
  const DATA_SIGNS = new Set([`${join("lib", "number-tokens.ts")}|out.push([sign ? "-" : "", digits, cls]);`]);

  // Pages render figures too, so app/ is read with lib/ and components/.
  it("lib, components and app", () => {
    const found = ["lib", "components", "app"].flatMap((d) => files(join(ROOT, d)))
      .filter((p) => relative(ROOT, p) !== join("lib", "format.ts"))
      .flatMap((p) => readFileSync(p, "utf8").split("\n").map((line, i) => ({ at: `${relative(ROOT, p)}:${i + 1}`, line })))
      .filter(({ at, line }) => code(line) && RULES.some((r) => r.test(line)) && !DATA_SIGNS.has(`${at.replace(/:\d+$/, "")}|${line.trim()}`))
      .map(({ at, line }) => `${at}: ${line.trim()}`);
    expect(found).toEqual([]);
  });

  it("catches the signers this commit removed", () => {
    const removed = [
      'const sign = move > 0 ? "+" : move < 0 ? "\\u2212" : "";',
      "return v < 0 ? `${MINUS}${body}` : body;",
      'return `${r < 0 ? MINUS : "+"}${Math.abs(r).toLocaleString("en-US", { minimumFractionDigits: digits })}`;',
      "const money = (x: number) => (x < 0 ? `−$${num(-x, 2)}` : `$${num(x, 2)}`);",
    ];
    for (const line of removed) expect(RULES.some((r) => r.test(line)), line).toBe(true);
  });

  it("catches a sign made with an ASCII hyphen, and leaves CSS values alone", () => {
    const caught = [
      'const sign = x < 0 ? "-" : "";',
      "return x < 0 ? `-${Math.abs(x).toFixed(2)}` : x.toFixed(2);",
      'const s = "-" + Math.abs(x).toFixed(1);',
      "{x < 0 ? '-' : '+'}{Math.abs(x)}",
    ];
    for (const line of caught) expect(RULES.some((r) => r.test(line)), line).toBe(true);
    const left = [
      'const shift = x < 6 ? "0" : x > 94 ? "-100%" : "-50%";',
      'variable: "--font-sans",',
    ];
    for (const line of left) expect(RULES.some((r) => r.test(line)), line).toBe(false);
  });
});
