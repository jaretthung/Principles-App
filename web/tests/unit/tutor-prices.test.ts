import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LIMITS, requestEstimateUsd, SONNET_5_5 } from "@/lib/tutor/spend";

/** build's prices.json (written by mca.chat_fixtures from cost.py) is the source; the tutor's copy must match it. */
type Price = { input: number; output: number; cache_read: number };
const prices = JSON.parse(readFileSync(new URL("../../fixtures/prices.json", import.meta.url), "utf8")) as {
  per_million_tokens: Record<string, Price>;
  cache_write_x: number;
  chat: {
    model: string;
    max_tokens: number;
    max_input_tokens: number;
    max_rounds: number;
    call_max_usd: number;
    request_high_at_max_input_usd: number;
  };
};

describe("prices.json", () => {
  const chatPrice = prices.per_million_tokens[prices.chat.model];

  it("the tutor's model is the chat model, and it is priced", () => {
    expect(SONNET_5_5.model).toBe(prices.chat.model);
    expect(chatPrice).toBeDefined();
  });

  it("the tutor's prices are the chat model's", () => {
    expect({ input: SONNET_5_5.input, output: SONNET_5_5.output, cache_read: SONNET_5_5.cacheRead }).toEqual(chatPrice);
    expect(SONNET_5_5.cacheWrite5m).toBeCloseTo(chatPrice!.input * prices.cache_write_x, 12);
  });

  it("the tutor's limits are the chat limits", () => {
    expect(LIMITS.maxTokens).toBe(prices.chat.max_tokens);
    expect(LIMITS.maxInputTokens).toBe(prices.chat.max_input_tokens);
    expect(LIMITS.maxRequestsPerTurn).toBe(prices.chat.max_rounds);
  });

  it("the estimate at the input cap is the fixture's, and under the call ceiling", () => {
    const high = requestEstimateUsd(prices.chat.max_input_tokens);
    expect(high).toBe(prices.chat.request_high_at_max_input_usd);
    expect(high).toBeLessThanOrEqual(prices.chat.call_max_usd);
  });
});
