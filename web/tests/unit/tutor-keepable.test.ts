import { describe, expect, it } from "vitest";
import { numberTokens } from "@/lib/number-tokens";
import { lessonKeepable } from "@/lib/tutor/keepable";

describe("lessonKeepable: a lesson with no figure in it, of any kind", () => {
  it("keeps a lesson with no figure", () => {
    for (const l of [
      "Name the release and its surprise before naming it the cause; a beat alone is not a reason.",
      "Say what would prove you wrong before you say how sure you are.",
      "Check the dollar before blaming a gold move on rates.",
      "Someone's view is not evidence; an honest answer weighs the record.",
    ]) expect(lessonKeepable(l), l).toBe(true);
  });

  it("refuses any digit or %, wherever it sits", () => {
    for (const l of ["Yields moved 25 basis points.", "A 0.3 beat is small.", "Rates rose 1%.", "Watch the 10-year.", "Q3 matters.", "Up ５ points."]) {
      expect(lessonKeepable(l), l).toBe(false);
    }
  });

  it("refuses percent and basis points in words, and bp or bps", () => {
    for (const l of ["Yields rose three percent.", "A move of fifty basis points is large.", "A single basis point is noise.", "Ten bps is a lot.", "A bp here matters.", "Read the per cent change.", "The percentage matters."]) {
      expect(lessonKeepable(l), l).toBe(false);
    }
  });

  it("refuses number words, the planner's list, in any case", () => {
    for (const w of ["Two", "twelve", "TWENTY", "thirty", "ninety", "hundred", "thousands", "Million", "billion", "trillion", "half", "a quarter", "doubled", "triple", "twice"]) {
      expect(lessonKeepable(`Rates moved ${w} times as much.`), w).toBe(false);
    }
  });

  it("lets the pronoun one through, but not a figure that uses it with a unit, nor another number word", () => {
    for (const l of ["No one expected the cut; say why before you call it the cause.", "One release is not a trend.", "Name the one fact that would change your view."]) {
      expect(lessonKeepable(l), l).toBe(true);
    }
    for (const l of ["Yields rose one percent.", "One basis point is noise.", "Wait three days before you judge it."]) {
      expect(lessonKeepable(l), l).toBe(false);
    }
  });

  it("matches whole words only, so ordinary words that contain one still pass", () => {
    for (const l of ["Someone else's story is not evidence.", "Often the dollar matters.", "Tension in credit is a signal.", "Weight the evidence.", "Alone, a beat is no reason.", "Bonds and stocks can both fall."]) {
      expect(lessonKeepable(l), l).toBe(true);
    }
  });

  it("refuses a figure only the shared detector reads: digits of another script", () => {
    for (const l of ["Rates fell \u0663 times in a row; say why.", "Wait \u0967\u0968 days before you judge it."]) {
      expect(numberTokens(l).length, l).toBeGreaterThan(0);
      expect(lessonKeepable(l), l).toBe(false);
    }
  });

  it("refuses a text the detector refuses outright", () => {
    // Python's IGNORECASE reads the dotless i as an i, then finds no month for "apr\u0131l": numbers.py raises.
    const l = "Wait for Apr\u0131l \u0663 before you judge.";
    expect(() => numberTokens(l)).toThrow();
    expect(lessonKeepable(l)).toBe(false);
  });

  it("keeps the list's own refusals where the detector finds no token: a year, a clock time, a digit after a letter, a lone %", () => {
    for (const l of ["Cuts came in 2026; ask why.", "Wait for the 8:30 release.", "Q3 matters.", "A % move alone says little."]) {
      expect(numberTokens(l), l).toEqual([]);
      expect(lessonKeepable(l), l).toBe(false);
    }
  });

  it("is false with no lesson", () => {
    expect(lessonKeepable(null)).toBe(false);
    expect(lessonKeepable("   ")).toBe(false);
  });
});
