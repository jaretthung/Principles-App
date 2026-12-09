/**
 * The tutor's calls to build's 1700 functions (contract as of 0d8cc6e, build 15:19Z 12-09). Every reply is jsonb with
 * `ok`; a refusal carries `reason`, and with day_cap, month_cap, month_guard, over_call_max and quiz_open a
 * `resets_at`. Each reply is parsed against its shape here, so the route reads keys and codes, never message text.
 *
 * A transport error, or a reply that matches neither its success shape nor the refusal shape, throws TutorDbError:
 * the route treats that as "could not store", never as a refusal it can explain.
 */
import { z } from "zod";

/** The one thing the adapter needs from a Supabase client: rpc(). */
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

export class TutorDbError extends Error {
  constructor(
    readonly fn: string,
    readonly cause_: "transport" | "shape",
  ) {
    super(`tutor db: ${fn} ${cause_ === "transport" ? "failed" : "returned an unexpected shape"}`);
    this.name = "TutorDbError";
  }
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const usd = z.number().finite();
const ts = z.string().min(1);

const refusal = z.object({
  ok: z.literal(false),
  reason: z.string().regex(/^[a-z_]{1,40}$/),
  resets_at: ts.nullable().optional(),
});

export type Refusal = { ok: false; reason: string; resetsAt: string | null };
export type Reply<T> = ({ ok: true } & T) | Refusal;

async function call<S extends z.ZodType<Record<string, unknown>>>(
  db: RpcClient,
  fn: string,
  args: Record<string, unknown>,
  success: S,
): Promise<Reply<Omit<z.infer<S>, "ok">>> {
  let res: { data: unknown; error: unknown };
  try {
    res = await db.rpc(fn, args);
  } catch {
    throw new TutorDbError(fn, "transport");
  }
  if (res.error) throw new TutorDbError(fn, "transport");
  const ok = success.safeParse(res.data);
  if (ok.success) return ok.data as { ok: true } & Omit<z.infer<S>, "ok">;
  const no = refusal.safeParse(res.data);
  if (no.success) return { ok: false, reason: no.data.reason, resetsAt: no.data.resets_at ?? null };
  throw new TutorDbError(fn, "shape");
}

const limitsShape = z.object({
  ok: z.literal(true),
  model: z.string(),
  call_max_usd: usd,
  day_usd: usd,
  month_usd: usd,
  max_rounds: z.number().int(),
  max_tokens: z.number().int(),
  max_input_tokens: z.number().int(),
  quiz_busy_seconds: z.number().int(),
});

const reserveShape = z.object({
  ok: z.literal(true),
  reservation: uuid,
  remaining_day_usd: usd,
  remaining_month_usd: usd,
});

const settleShape = z.object({
  ok: z.literal(true),
  kind: z.enum(["settled", "released"]),
  over_estimate: z.boolean(),
});

const appendShape = z.object({ ok: z.literal(true), message: uuid, seq: z.number().int().positive() });

export type Purpose = "chat" | "grade";
export type AppendRole = "user" | "assistant" | "tool" | "context";

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** The calls the turn loop makes. A test passes its own; the route passes tutorDb(supabase). */
export interface TutorDb {
  limits(): Promise<Reply<Omit<z.infer<typeof limitsShape>, "ok">>>;
  reserve(thread: string, estimateUsd: number, purpose?: Purpose, item?: string | null): Promise<Reply<Omit<z.infer<typeof reserveShape>, "ok">>>;
  /** The request reached the model and finished at message_stop: settle at the actual cost. */
  settle(reservation: string, s: { costUsd: number; model: string; usage: Usage; round: number }): Promise<Reply<Omit<z.infer<typeof settleShape>, "ok">>>;
  /** The request never reached the model: release the reservation at 0. */
  release(reservation: string, s: { model: string; round: number }): Promise<Reply<Omit<z.infer<typeof settleShape>, "ok">>>;
  append(thread: string, role: AppendRole, text: string | null, content: unknown): Promise<Reply<Omit<z.infer<typeof appendShape>, "ok">>>;
}

export function tutorDb(db: RpcClient): TutorDb {
  return {
    limits: () => call(db, "chat_limits", {}, limitsShape),
    reserve: (thread, estimateUsd, purpose = "chat", item = null) =>
      call(db, "chat_reserve", { p_thread: thread, p_estimate_usd: estimateUsd, p_purpose: purpose, p_item: item }, reserveShape),
    settle: (reservation, s) =>
      call(
        db,
        "chat_settle",
        {
          p_reservation: reservation,
          p_opened: true,
          p_cost_usd: s.costUsd,
          p_model: s.model,
          p_input_tokens: s.usage.input_tokens,
          p_output_tokens: s.usage.output_tokens,
          p_cache_read_tokens: s.usage.cache_read_input_tokens,
          p_cache_write_tokens: s.usage.cache_creation_input_tokens,
          p_round: s.round,
        },
        settleShape,
      ),
    release: (reservation, s) =>
      call(
        db,
        "chat_settle",
        {
          p_reservation: reservation,
          p_opened: false,
          p_cost_usd: 0,
          p_model: s.model,
          p_input_tokens: 0,
          p_output_tokens: 0,
          p_cache_read_tokens: 0,
          p_cache_write_tokens: 0,
          p_round: s.round,
        },
        settleShape,
      ),
    append: (thread, role, text, content) =>
      call(db, "chat_append", { p_thread: thread, p_role: role, p_text: text, p_content: content }, appendShape),
  };
}
