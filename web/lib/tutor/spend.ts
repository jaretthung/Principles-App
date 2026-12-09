/**
 * The tutor's spend arithmetic: pure, no database, no model call.
 *
 * One reservation per model request (planner, TUTOR STATE FINAL, 12-08):
 * - estimate = the request's exact input tokens (countTokens) at the 5-minute cache-WRITE rate, plus max_tokens at the
 *   output rate. Thinking is billed as output and counts inside max_tokens, so max_tokens bounds the whole output.
 * - A request over MAX_INPUT_TOKENS is never sent: the route says the conversation is full, before any reservation.
 * - The estimate is never clamped. One above the call ceiling (from build's chat_limits(), never hard-coded here) is
 *   refused, and no request is made.
 * - A request that reached message_stop settles at actualCostUsd(usage). Any other ending makes no settle call.
 */

/** USD per million tokens. */
export interface ModelPrice {
  model: string;
  input: number;
  cacheWrite5m: number;
  cacheRead: number;
  output: number;
}

/** The one priced model (claude-api skill, shared/models.md and shared/prompt-caching.md: $2 / $10, cache reads $0.10, 5-minute writes 1.25x). */
export const SONNET_5_5: ModelPrice = {
  model: "claude-sonnet-5-5",
  input: 2,
  cacheWrite5m: 2.5,
  cacheRead: 0.1,
  output: 10,
};

export const LIMITS = {
  maxRequestsPerTurn: 6,
  maxToolCallsPerTurn: 12,
  maxTokens: 8000,
  maxInputTokens: 150_000,
  /** No new request starts after this many milliseconds of a turn. */
  noNewRequestAfterMs: 40_000,
  /** A request still streaming at this point is abandoned: no settle, the reservation stays open. */
  deadlineMs: 50_000,
} as const;

/** Rounds a dollar amount UP to the micro-dollar, so a stored estimate is never below its exact value. */
export const ceilMicro = (usd: number): number => Math.ceil(usd * 1e6 - 1e-6) / 1e6;

/** Rounds to the nearest micro-dollar, for an actual cost. */
const roundMicro = (usd: number): number => Math.round(usd * 1e6) / 1e6;

const perToken = (perMillion: number) => perMillion / 1_000_000;

/** The upper bound of one request: every input token written to cache, every output token used. */
export function requestEstimateUsd(inputTokens: number, price: ModelPrice = SONNET_5_5, maxTokens: number = LIMITS.maxTokens): number {
  if (!Number.isInteger(inputTokens) || inputTokens < 0) throw new RangeError("inputTokens must be a whole number ≥ 0");
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new RangeError("maxTokens must be a whole number > 0");
  return ceilMicro(inputTokens * perToken(price.cacheWrite5m) + maxTokens * perToken(price.output));
}

export type Gate =
  | { ok: true; estimateUsd: number }
  | { ok: false; reason: "conversation_full" }
  | { ok: false; reason: "over_call_max"; estimateUsd: number };

/**
 * Whether a request may go to chat_reserve. The size cap is checked first, so a full conversation never shows the
 * daily-limit message (planner 22:28Z). callMaxUsd comes from chat_limits().
 */
export function gateRequest(inputTokens: number, callMaxUsd: number, price: ModelPrice = SONNET_5_5, maxTokens: number = LIMITS.maxTokens): Gate {
  if (inputTokens > LIMITS.maxInputTokens) return { ok: false, reason: "conversation_full" };
  const estimateUsd = requestEstimateUsd(inputTokens, price, maxTokens);
  if (!(Number.isFinite(callMaxUsd) && estimateUsd <= callMaxUsd)) return { ok: false, reason: "over_call_max", estimateUsd };
  return { ok: true, estimateUsd };
}

/** The usage block of a finished response, as the Messages API returns it. */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** What a finished request cost: uncached input, cache writes, cache reads and output, each at its own rate. */
export function actualCostUsd(usage: Usage, price: ModelPrice = SONNET_5_5): number {
  const counts = [usage.input_tokens, usage.output_tokens, usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0];
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) throw new RangeError("usage counts must be whole numbers ≥ 0");
  return roundMicro(
    usage.input_tokens * perToken(price.input) +
      (usage.cache_creation_input_tokens ?? 0) * perToken(price.cacheWrite5m) +
      (usage.cache_read_input_tokens ?? 0) * perToken(price.cacheRead) +
      usage.output_tokens * perToken(price.output),
  );
}

/** The words the page shows for each way a request is not made or not finished. */
export const SPEND_WORDS = {
  conversationFull: "This conversation is full. Start a new one.",
  dayCap: "The tutor's daily limit is used up. It resets at midnight New York time.",
  monthCap: "The tutor's monthly limit is used up. It resets on the first of the month.",
  quizOpen: "Answer or skip the open quiz first.",
  failed: (heldUsd: number) => `That reply failed. Up to ${usd(heldUsd)} is held against today's limit.`,
  cutShort: "The answer was cut short.",
} as const;

/** A held amount as the page prints it: cents, rounded up, so the page never says less than is held. */
export function usd(x: number): string {
  return `$${(Math.ceil(x * 100 - 1e-9) / 100).toFixed(2)}`;
}
