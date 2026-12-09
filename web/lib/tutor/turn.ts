/**
 * One owner turn: up to six model requests, with tool rounds between them (closed design, planner 22:27Z 12-08).
 *
 * Before EVERY request: count the exact request's tokens; over 150,000 → "conversation full", no reservation; estimate
 * at the cache-write rate plus max_tokens of output, never clamped; over call_max → refused, no reservation; then
 * chat_reserve. Refused → no request.
 *
 * How a request ends decides the money (reviewer 15:29Z 12-09):
 * - message_stop with usage, whatever the stop_reason → chat_settle(opened) at the actual cost.
 * - The API answered, before any stream event, with a status in RELEASE_STATUSES → the request never reached the
 *   model → chat_settle(not opened), which releases the reservation at 0.
 * - Anything else (a 5xx or unknown status, the 50 s deadline, an SDK timeout, a lost connection, an error event inside
 *   the stream) → no settle call: the reservation stays open and counts at its estimate. The page says up to $X is
 *   held.
 *
 * - A reply from a model this app has no price for → no settle call: held (build 15:27Z).
 *
 * After a settle, a failed store ends the turn: no further round.
 *
 * Stop (the owner pressed Stop or closed the tab) never aborts upstream: the stream is read to its usage and settled,
 * and no further request is made. A stopped request that ended in tool_use is not appended, so the thread stays
 * replayable. Every appended tool_use is answered by an appended tool row, run or not.
 */
import type { TutorDb } from "./db";
import {
  apiStatus,
  failureOutcome,
  type ApiBlock,
  type ApiMessageParam,
  type ApiReply,
  type ApiTextBlock,
  type ApiTool,
  type ApiToolResult,
  type ApiToolUseBlock,
  type TutorClient,
} from "./model";
import { replay, withBreakpoint, type ApiMessage, type StoredMessage } from "./replay";
import { actualCostUsd, gateRequest, LIMITS, type ModelPrice } from "./spend";

export const TOOL_RESULT_MAX_CHARS = 6_000;
export const TOOL_ROUND_MAX_CHARS = 12_000;

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}
export interface ToolOutput {
  content: string;
  isError?: boolean;
}

export interface TurnDeps {
  db: TutorDb;
  client: TutorClient;
  model: string;
  price: ModelPrice;
  system: string;
  tools: ApiTool[];
  runTool: (call: ToolCall) => Promise<ToolOutput>;
  /** call_max from chat_limits(); never hard-coded. */
  callMaxUsd: number;
  now: () => number;
  /** True once the owner pressed Stop or the connection closed. */
  stopped: () => boolean;
  onText?: (delta: string) => void;
  /** One word for the server log: never content, never a key. */
  log?: (event: string) => void;
}

export interface TurnInput {
  thread: string;
  /** The thread's rows, the owner's new message already appended. */
  rows: StoredMessage[];
  /** When the route started the turn (deps.now()). */
  startedAt: number;
}

export type TurnEnd =
  | { kind: "done" }
  | { kind: "cut_short" }
  | { kind: "declined" }
  /** pause_turn or a stop_reason this code does not know: stored, settled, and the turn ends. */
  | { kind: "ended_early" }
  | { kind: "stopped" }
  | { kind: "conversation_full" }
  | { kind: "over_call_max"; estimateUsd: number }
  | { kind: "refused"; reason: string; resetsAt: string | null }
  | { kind: "failed"; heldUsd: number }
  | { kind: "unavailable" }
  | { kind: "out_of_time" }
  | { kind: "tool_limit" }
  | { kind: "round_limit" }
  | { kind: "broken_history" }
  | { kind: "store_failed" };

export interface TurnResult {
  end: TurnEnd;
  /** Ids of the assistant rows appended this turn, for chat_mark. */
  assistantMessages: string[];
}


const NOT_RUN = {
  tool_limit: "Not run: this turn has used all its tool calls.",
  round_limit: "Not run: this turn has used all its requests.",
  out_of_time: "Not run: this turn ran out of time.",
  ended: "Not run: the reply ended before its tools could run.",
  too_large: "Not run: the result was too large to send.",
} as const;

/** The tool row for one round: every tool_use answered, results capped each and in total, on the serialized row. */
export function capToolResults(results: { id: string; out: ToolOutput }[]): ApiToolResult[] {
  const blocks: ApiToolResult[] = [];
  for (const { id, out } of results) {
    let block: ApiToolResult = { type: "tool_result", tool_use_id: id, content: out.content };
    if (out.isError) block.is_error = true;
    const tooBig = out.content.length > TOOL_RESULT_MAX_CHARS || JSON.stringify([...blocks, block]).length > TOOL_ROUND_MAX_CHARS;
    if (tooBig) block = { type: "tool_result", tool_use_id: id, content: NOT_RUN.too_large, is_error: true };
    blocks.push(block);
  }
  return blocks;
}

const textOf = (content: ApiBlock[]) =>
  content
    .filter((b): b is ApiTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n\n");

export async function runTurn(deps: TurnDeps, input: TurnInput): Promise<TurnResult> {
  const { db, client } = deps;
  const log = deps.log ?? (() => {});
  const rows = [...input.rows];
  const assistantMessages: string[] = [];
  const done = (end: TurnEnd): TurnResult => ({ end, assistantMessages });
  let toolCalls = 0;

  const store = async (role: "assistant" | "tool", text: string | null, content: unknown[]): Promise<string | null> => {
    try {
      const r = await db.append(input.thread, role, text, content);
      if (!r.ok) {
        log(`append_refused:${r.reason}`);
        return null;
      }
      rows.push({ seq: r.seq, role, text, content });
      return r.message;
    } catch {
      log("append_failed");
      return null;
    }
  };

  for (let round = 1; round <= LIMITS.maxRequestsPerTurn; round++) {
    if (deps.stopped()) return done({ kind: "stopped" });
    if (round > 1 && deps.now() - input.startedAt >= LIMITS.noNewRequestAfterMs) return done({ kind: "out_of_time" });

    const history = replay(rows);
    if (!history.ok) {
      log("broken_history");
      return done({ kind: "broken_history" });
    }
    const messages: ApiMessage[] = withBreakpoint(history.messages);
    const params = {
      model: deps.model,
      max_tokens: LIMITS.maxTokens,
      system: deps.system,
      tools: deps.tools,
      thinking: { type: "adaptive" as const },
      output_config: { effort: "low" as const },
      messages: messages as unknown as ApiMessageParam[],
    };

    // 1. The exact request's input tokens.
    let inputTokens: number;
    try {
      const { model, system, tools, thinking, output_config } = params;
      inputTokens = (await client.messages.countTokens({ model, system, tools, thinking, output_config, messages: params.messages })).input_tokens;
    } catch {
      log("count_failed");
      return done({ kind: "unavailable" });
    }

    // 2–3. The size cap before anything else, then the call ceiling. Neither reserves.
    const gate = gateRequest(inputTokens, deps.callMaxUsd, deps.price, LIMITS.maxTokens);
    if (!gate.ok) return done(gate.reason === "conversation_full" ? { kind: "conversation_full" } : { kind: "over_call_max", estimateUsd: gate.estimateUsd });

    // 4. Reserve. Refused → no request.
    let reservation: string;
    try {
      const r = await db.reserve(input.thread, gate.estimateUsd, "chat");
      if (!r.ok) return done({ kind: "refused", reason: r.reason, resetsAt: r.resetsAt });
      reservation = r.reservation;
    } catch {
      log("reserve_failed");
      return done({ kind: "store_failed" });
    }

    // 5. The request. Abandoned (not settled) at the turn's deadline.
    const remainingMs = input.startedAt + LIMITS.deadlineMs - deps.now();
    let final: ApiReply;
    let streamed = false;
    try {
      if (remainingMs <= 0) throw new Error("deadline");
      const stream = client.messages.stream(params, { timeout: remainingMs });
      stream.on("streamEvent", () => {
        streamed = true;
      });
      stream.on("text", (delta) => {
        if (!deps.stopped()) deps.onText?.(delta);
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          stream.abort();
          reject(new Error("deadline"));
        }, remainingMs);
      });
      try {
        final = await Promise.race([stream.finalMessage(), deadline]);
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      const status = apiStatus(e);
      if (status !== null) log(`api_status:${status}`);
      if (failureOutcome(e, streamed) === "released") {
        // The API refused the request before any stream event, with a status that proves the model never saw it.
        try {
          const r = await db.release(reservation, { model: deps.model, round });
          if (!r.ok) log(`release_refused:${r.reason}`);
        } catch {
          log("release_failed");
        }
        return done({ kind: "unavailable" });
      }
      // It may have reached the model: no settle, the reservation stays open at its estimate.
      if (status === null) log(e instanceof Error && e.message === "deadline" ? "deadline" : "stream_failed");
      return done({ kind: "failed", heldUsd: gate.estimateUsd });
    }

    // 6. Settle at the actual cost, for the model the response names. A model this app has no price for is never
    // settled at another model's price: no settle call, the reservation stays open (build 15:27Z, model_not_priced).
    if (final.model !== deps.price.model) {
      log("model_not_priced");
      return done({ kind: "failed", heldUsd: gate.estimateUsd });
    }
    const usage = {
      input_tokens: final.usage.input_tokens,
      output_tokens: final.usage.output_tokens,
      cache_read_input_tokens: final.usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: final.usage.cache_creation_input_tokens ?? 0,
    };
    try {
      const r = await db.settle(reservation, { costUsd: actualCostUsd(usage, deps.price), model: final.model, usage, round });
      if (!r.ok) {
        log(`settle_refused:${r.reason}`);
        return done({ kind: "store_failed" });
      }
      if (r.over_estimate) log("over_estimate");
    } catch {
      log("settle_failed");
      return done({ kind: "store_failed" });
    }

    const uses = final.content.filter((b): b is ApiToolUseBlock => b.type === "tool_use");
    const endsInTools = final.stop_reason === "tool_use" && uses.length > 0;

    // A stopped request that asked for tools is not kept: nothing would answer it.
    if (deps.stopped() && endsInTools) return done({ kind: "stopped" });

    const id = await store("assistant", textOf(final.content), final.content);
    if (!id) return done({ kind: "store_failed" });
    assistantMessages.push(id);

    if (!endsInTools) {
      // A reply cut off (or paused) inside a tool_use still holds the block: answer it, so the thread replays.
      if (uses.length && !(await store("tool", null, capToolResults(uses.map((u) => ({ id: u.id, out: { content: NOT_RUN.ended, isError: true } })))))) {
        return done({ kind: "store_failed" });
      }
      if (deps.stopped()) return done({ kind: "stopped" });
      switch (final.stop_reason) {
        case "end_turn":
        case "stop_sequence":
          return done({ kind: "done" });
        case "max_tokens":
          return done({ kind: "cut_short" });
        case "refusal":
          return done({ kind: "declined" });
        default:
          log(`stop_reason:${String(final.stop_reason).slice(0, 24)}`);
          return done({ kind: "ended_early" });
      }
    }

    // 7. The tool round. Every tool_use gets a result, run or not, so the thread stays replayable.
    const overTools = toolCalls + uses.length > LIMITS.maxToolCallsPerTurn;
    const lastRound = round === LIMITS.maxRequestsPerTurn;
    const lateNow = deps.now() - input.startedAt >= LIMITS.noNewRequestAfterMs;
    const skip: keyof typeof NOT_RUN | null = overTools ? "tool_limit" : lastRound ? "round_limit" : lateNow ? "out_of_time" : null;
    const results: { id: string; out: ToolOutput }[] = [];
    for (const u of uses) {
      if (skip) {
        results.push({ id: u.id, out: { content: NOT_RUN[skip], isError: true } });
        continue;
      }
      toolCalls += 1;
      let out: ToolOutput;
      try {
        out = await deps.runTool({ id: u.id, name: u.name, input: u.input });
      } catch {
        log("tool_failed");
        out = { content: "The tool failed.", isError: true };
      }
      results.push({ id: u.id, out });
    }
    if (!(await store("tool", null, capToolResults(results)))) return done({ kind: "store_failed" });
    if (skip) return done({ kind: skip });
  }
  return done({ kind: "round_limit" });
}
