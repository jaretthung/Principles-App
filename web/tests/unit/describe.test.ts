import { describe as group, expect, it } from "vitest";
import { cardId, describe, subjectName } from "@/lib/describe";
import { MINUS } from "@/lib/format";
import type { CheckResult } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";

const base: Omit<CheckResult, "check" | "subject" | "detail"> = {
  value: null, z: 4, percentile: 1, n_history: 2520, direction: 1, alpha: 0.01, flagged: true, tail: 0.0004,
};

group("describe", () => {
  it("states direction in words and sign", () => {
    expect(describe({ ...base, check: "size", subject: "SOXX", value: -0.0771, detail: {} }))
      .toBe(`SOXX fell ${MINUS}7.71%.`);
    expect(describe({ ...base, check: "size", subject: "LLY", value: 0.0411, detail: {} }))
      .toBe("LLY rose +4.11%.");
  });

  it("broken pair", () => {
    const text = describe({
      ...base, check: "broken_pair", subject: "SPY|TLT",
      detail: { a: "SPY", b: "TLT", return_a: -0.0401, return_b: -0.0425, rho_60d: -0.4575, usually: "opposite" },
    });
    expect(text).toBe(`SPY fell ${MINUS}4.01% and TLT fell ${MINUS}4.25%. They usually move in opposite directions (60-day correlation ${MINUS}0.46).`);
  });

  it("200-day distance reads below or above, without a doubled sign", () => {
    const text = describe({ ...base, check: "streak", subject: "JNJ:200d", detail: { measure: "distance from 200-day average", distance: -0.51 } });
    expect(text).toBe("JNJ is 51.0% below its 200-day average.");
  });

  it("subject names", () => {
    expect(subjectName("JNJ:200d")).toBe("JNJ");
    expect(subjectName("SPY|TLT")).toBe("SPY and TLT");
    expect(subjectName("topic:tariffs")).toBe("tariffs");
  });

  it("every fixture card produces a sentence with no missing values", () => {
    for (const b of fixtures.briefs) {
      for (const c of b.data_pack.cards) {
        const text = describe(c.lead as unknown as CheckResult);
        expect(text.length).toBeGreaterThan(5);
        expect(text).not.toMatch(/undefined|NaN|null/);
      }
    }
  });

  it("older packs without an id get the same slug shape", () => {
    expect(cardId({ check: "broken_pair", subject: "SPY|TLT" } as never)).toBe("broken-pair-spy-tlt");
    expect(cardId({ check: "streak", subject: "JNJ:200d" } as never)).toBe("streak-jnj-200d");
    expect(cardId({ id: "size-brk-b", check: "size", subject: "BRK-B" } as never)).toBe("size-brk-b");
  });

  it("card ids are unique within each fixture day", () => {
    for (const b of fixtures.briefs) {
      const ids = b.data_pack.cards.map((c) => cardId(c as never));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
