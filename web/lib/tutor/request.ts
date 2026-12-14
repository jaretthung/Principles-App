/**
 * One model request whose reservation is already made: streamed, then settled, released or held by the rules in
 * turn.ts's header (reviewer 15:29Z 12-09). The chat turn and the grade both send through here, so there is one copy
 * of the money rules:
 * - message_stop with usage, from the priced model → chat_settle(opened) at the actual cost, whatever the stop_reason.
 * - An API error with a status in RELEASE_STATUSES, before any stream event → chat_settle(not opened) at 0.
 * - Anything else (a 5xx or unknown status, the deadline, a timeout, a lost connection, an error event in the stream, a
 *   reply from a model this app has no price for) → no settle call: the reservation stays open at its estimate.
 * - No time left before the request is sent → chat_settle(not opened) at 0, logged deadline_before_send: nothing went
 *   to the model, so nothing is held (planner 18:36Z 12-09).
 * The request is never aborted for the owner: only the deadline aborts it.
 */
import type { TutorDb } from "./db";
import { apiStatus, failureOutcome, keyRefusedStatus, type ApiReply, type ApiStreamParams, type TutorClient } from "./model";
import { actualCostUsd, type ModelPrice } from "./spend";

export type Sent =
  /** Finished and settled: the reply, to read. */
  | { kind: "reply"; final: ApiReply }
  /** Never reached the model; released at 0. */
  | { kind: "unavailable" }
  /** The API refused the key (401 or 403) before the model saw anything; released at 0. */
  | { kind: "key_refused" }
  /** May have reached the model; held at its estimate. */
  | { kind: "failed"; heldUsd: number }
  /** Finished, but the settle wasn't stored. */
  | { kind: "store_failed" };

export interface SendArgs {
  db: TutorDb;
  client: TutorClient;
  price: ModelPrice;
  params: ApiStreamParams;
  reservation: string;
  estimateUsd: number;
  /** Time left before the request is abandoned (the route's deadline). */
  remainingMs: number;
  /** p_round for the settle and release rows: the request's number within its turn; 1 for a grade. */
  round: number;
  log: (event: string) => void;
  onText?: (delta: string) => void;
}

export async function sendAndSettle(a: SendArgs): Promise<Sent> {
  const { db, client, log } = a;
  const release = async (): Promise<Sent> => {
    try {
      const r = await db.release(a.reservation, { model: a.params.model, round: a.round });
      if (!r.ok) log(`release_refused:${r.reason}`);
    } catch {
      log("release_failed");
    }
    return { kind: "unavailable" };
  };
  // Out of time before anything is sent: the model never sees it, so the reservation is released, not held.
  if (a.remainingMs <= 0) {
    log("deadline_before_send");
    return release();
  }
  let final: ApiReply;
  let streamed = false;
  try {
    const stream = client.messages.stream(a.params, { timeout: a.remainingMs });
    stream.on("streamEvent", () => {
      streamed = true;
    });
    if (a.onText) stream.on("text", a.onText);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stream.abort();
        reject(new Error("deadline"));
      }, a.remainingMs);
    });
    try {
      final = await Promise.race([stream.finalMessage(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    const status = apiStatus(e);
    if (status !== null) log(`api_status:${status}`);
    // The API refused the request before any stream event, with a status that proves the model never saw it.
    if (failureOutcome(e, streamed) === "released") {
      const refused = keyRefusedStatus(e);
      if (refused === null) return release();
      log(`model_refused:${refused}`);
      await release();
      return { kind: "key_refused" };
    }
    // It may have reached the model: no settle, the reservation stays open at its estimate.
    if (status === null) log(e instanceof Error && e.message === "deadline" ? "deadline" : "stream_failed");
    return { kind: "failed", heldUsd: a.estimateUsd };
  }

  // Settle at the actual cost, for the model the response names. A model this app has no price for is never settled
  // at another model's price: no settle call, the reservation stays open (build 15:27Z, model_not_priced).
  if (final.model !== a.price.model) {
    log("model_not_priced");
    return { kind: "failed", heldUsd: a.estimateUsd };
  }
  const usage = {
    input_tokens: final.usage.input_tokens,
    output_tokens: final.usage.output_tokens,
    cache_read_input_tokens: final.usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: final.usage.cache_creation_input_tokens ?? 0,
  };
  try {
    const r = await db.settle(a.reservation, { costUsd: actualCostUsd(usage, a.price), model: final.model, usage, round: a.round });
    if (!r.ok) {
      log(`settle_refused:${r.reason}`);
      return { kind: "store_failed" };
    }
    if (r.over_estimate) log("over_estimate");
  } catch {
    log("settle_failed");
    return { kind: "store_failed" };
  }
  return { kind: "reply", final };
}
