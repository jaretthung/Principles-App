import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clockTimes, NumberTokenError, numberTokens, unmatchedTokens, type NumberToken } from "@/lib/number-tokens";

/**
 * The contract: build's figure vectors, written by mca.chat_fixtures from analyst/src/mca/morning/numbers.py. The port
 * was made from numbers.py sha256 7e9ec5cce206b1fae92aba001248259d94ff13537b6684f9b8b0ab2e666e39d9; the vectors below
 * are that file's output (sha256 pinned here). If either changes, the port is checked again against the new numbers.py.
 */
const NUMBERS_PY_SHA256 = "7e9ec5cce206b1fae92aba001248259d94ff13537b6684f9b8b0ab2e666e39d9";
const VECTORS_SHA256 = "d7c52223532eec3bccbba29f7999fbbf58a8de6a98a6fa51a1f47340aee71088";
const raw = readFileSync(new URL("../../fixtures/figure-vectors.json", import.meta.url));
const vectors = JSON.parse(raw.toString("utf8")) as {
  tokens: { text: string; tokens: NumberToken[]; clock_times: string[] }[];
  unmatched: { sentence: string; passages: string[]; unmatched: NumberToken[] }[];
};

describe(`figure-vectors.json (numbers.py ${NUMBERS_PY_SHA256.slice(0, 12)})`, () => {
  it("is the file made from the numbers.py this was ported from", () => {
    expect(createHash("sha256").update(raw).digest("hex")).toBe(VECTORS_SHA256);
    expect(vectors.tokens.length).toBeGreaterThan(0);
    expect(vectors.unmatched.length).toBeGreaterThan(0);
  });

  it("gives every case's tokens and clock times, identical", () => {
    for (const c of vectors.tokens) {
      expect(numberTokens(c.text), c.text).toEqual(c.tokens);
      expect(clockTimes(c.text), c.text).toEqual(c.clock_times);
    }
  });

  it("gives every case's unmatched tokens, identical", () => {
    for (const c of vectors.unmatched) expect(unmatchedTokens(c.sentence, c.passages), c.sentence).toEqual(c.unmatched);
  });
});

/**
 * Where Python's re and JavaScript's differ: Unicode \d, \w, \s and \b, and IGNORECASE's four non-ASCII letters. Each
 * expected value is numbers.py's own output under Python 3.12, not written by hand.
 */
const PYTHON_312: ({ text: string; tokens: NumberToken[]; clock: string[] } | { text: string; raises: true })[] = [
  { text: "Rates fell \u0663 times.", tokens: [["", "\u0663", ""]], clock: [] },
  { text: "Since \u0661\u0669\u0669\u0665 they rose.", tokens: [], clock: [] },
  {
    text: "Since \ud835\udfcf\ud835\udfd7\ud835\udfd7\ud835\udfd3 they rose; \ud835\udfd0\ud835\udfce\ud835\udfd0\ud835\udfd4\ud835\udfce shares.",
    tokens: [["", "\ud835\udfd0\ud835\udfce\ud835\udfd0\ud835\udfd4\ud835\udfce", ""]],
    clock: [],
  },
  { text: "Payrolls rose 5 \u212a.", tokens: [["", "5", "thousand"]], clock: [] },
  { text: "Up 5\u001cpercent, then 6\u0085bps.", tokens: [["", "5", "%"], ["", "6", "bp"]], clock: [] },
  { text: "Up 5\ufeffpercent.", tokens: [["", "5", ""]], clock: [] },
  { text: "x5 and Q3 and S&P500 and .5", tokens: [], clock: [] },
  { text: "On Dec. 3, 2026 at 8:30 a.m. and 4 p.m.", tokens: [["date", 12, 3]], clock: ["8:30 a.m.", "4 p.m."] },
  {
    text: "USD 3.2bn and US$ 7 trillion and $5k",
    tokens: [["", "3.2", "$billion"], ["", "7", "$trillion"], ["", "5", "$thousand"]],
    clock: [],
  },
  {
    text: "\u22120.4 percent, \u20131.2 pct, -12 basis points",
    tokens: [["-", "0.4", "%"], ["-", "1.2", "%"], ["-", "12", "bp"]],
    clock: [],
  },
  { text: "5 m\u0130llion", tokens: [["", "5", ""]], clock: [] },
  { text: "On the 3rd of \u017fept", raises: true },
  { text: "Apr\u0131l 3", raises: true },
  { text: "2 b\u0130llion", raises: true },
  { text: "3 \u017feptember", raises: true },
];

describe("Python's Unicode reading, case by case", () => {
  for (const c of PYTHON_312) {
    it(JSON.stringify(c.text), () => {
      if ("raises" in c) {
        expect(() => numberTokens(c.text)).toThrow(NumberTokenError);
      } else {
        expect(numberTokens(c.text)).toEqual(c.tokens);
        expect(clockTimes(c.text)).toEqual(c.clock);
      }
    });
  }

  it("reads no text as none, as Python's `text or \"\"` does", () => {
    expect(numberTokens(null)).toEqual([]);
    expect(numberTokens("")).toEqual([]);
    expect(clockTimes(undefined)).toEqual([]);
    expect(unmatchedTokens(null, ["5%"])).toEqual([]);
  });
});
