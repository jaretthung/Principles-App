import { describe, expect, it } from "vitest";
import { LIMITS, SONNET_5_5, SPEND_WORDS, actualCostUsd, ceilMicro, gateRequest, requestEstimateUsd, usd } from "@/lib/tutor/spend";

describe("the tutor's per-request estimate", () => {
  it("is input at the cache-write rate plus max_tokens at the output rate", () => {
    // 20,000 × $2.50/M + 8,000 × $10/M
    expect(requestEstimateUsd(20_000)).toBeCloseTo(0.05 + 0.08, 9);
  });

  it("the worst request (150,000 tokens in, 8,000 out) is $0.455, under a $0.50 ceiling", () => {
    const worst = requestEstimateUsd(LIMITS.maxInputTokens);
    expect(worst).toBeCloseTo(0.455, 9);
    expect(gateRequest(LIMITS.maxInputTokens, 0.5)).toEqual({ ok: true, estimateUsd: worst });
  });

  it("is never below its exact value (rounded up to the micro-dollar)", () => {
    for (const n of [0, 1, 7, 12_345, 149_999]) {
      const exact = n * (SONNET_5_5.cacheWrite5m / 1e6) + LIMITS.maxTokens * (SONNET_5_5.output / 1e6);
      expect(requestEstimateUsd(n)).toBeGreaterThanOrEqual(exact - 1e-12);
      expect(requestEstimateUsd(n) - exact).toBeLessThan(1e-6);
    }
    expect(ceilMicro(0.1234561)).toBe(0.123457);
    expect(ceilMicro(0.123456)).toBe(0.123456);
  });

  it("refuses bad counts rather than guessing", () => {
    expect(() => requestEstimateUsd(-1)).toThrow(RangeError);
    expect(() => requestEstimateUsd(1.5)).toThrow(RangeError);
    expect(() => requestEstimateUsd(10, SONNET_5_5, 0)).toThrow(RangeError);
  });
});

describe("whether a request may be reserved", () => {
  it("over 150,000 input tokens: the conversation is full, checked before the ceiling, never the daily-limit words", () => {
    const g = gateRequest(LIMITS.maxInputTokens + 1, 100);
    expect(g).toEqual({ ok: false, reason: "conversation_full" });
    expect(SPEND_WORDS.conversationFull).toBe("This conversation is full. Start a new one.");
    expect(SPEND_WORDS.conversationFull).not.toBe(SPEND_WORDS.dayCap);
  });

  it("an estimate above the ceiling is refused, never clamped down to fit", () => {
    const g = gateRequest(100_000, 0.2);
    expect(g.ok).toBe(false);
    if (!g.ok && g.reason === "over_call_max") expect(g.estimateUsd).toBeCloseTo(0.33, 9);
    else throw new Error("expected over_call_max");
  });

  it("a missing or broken ceiling refuses", () => {
    expect(gateRequest(10, Number.NaN).ok).toBe(false);
  });
});

describe("what a finished request cost", () => {
  it("prices uncached input, cache writes, cache reads and output each at its own rate", () => {
    // The typical turn's first request: 18,000 read, 2,000 written, 400 out.
    expect(
      actualCostUsd({ input_tokens: 0, cache_read_input_tokens: 18_000, cache_creation_input_tokens: 2_000, output_tokens: 400 }),
    ).toBeCloseTo(0.0018 + 0.005 + 0.004, 9);
    expect(actualCostUsd({ input_tokens: 1_000, output_tokens: 100 })).toBeCloseTo(0.002 + 0.001, 9);
  });

  it("a typical three-round turn on a warm 20,000-token thread is about four cents", () => {
    const turn = [
      { input_tokens: 0, cache_read_input_tokens: 18_000, cache_creation_input_tokens: 2_000, output_tokens: 400 },
      { input_tokens: 0, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 3_400, output_tokens: 400 },
      { input_tokens: 0, cache_read_input_tokens: 23_400, cache_creation_input_tokens: 3_400, output_tokens: 700 },
    ].reduce((s, u) => s + actualCostUsd(u), 0);
    expect(turn).toBeGreaterThan(0.04);
    expect(turn).toBeLessThan(0.045);
  });

  it("refuses a usage block it can't trust", () => {
    expect(() => actualCostUsd({ input_tokens: -1, output_tokens: 0 })).toThrow(RangeError);
  });
});

describe("the words", () => {
  it("a failed reply names what is held, rounded up to the cent", () => {
    expect(SPEND_WORDS.failed(0.1301)).toBe("That reply failed. Up to $0.14 is held against today's limit.");
    expect(usd(0.455)).toBe("$0.46");
    expect(usd(0.13)).toBe("$0.13");
  });
});
