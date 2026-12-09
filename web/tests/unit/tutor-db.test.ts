import { describe, expect, it } from "vitest";
import { tutorDb, TutorDbError, type RpcClient } from "@/lib/tutor/db";

const ID = "5468c5e1-be5c-570a-bf4b-8f09fed16c92";

/** An rpc() that answers one reply and records what it was asked. */
function rpc(reply: { data?: unknown; error?: unknown } | Error) {
  const asked: { fn: string; args: Record<string, unknown> | undefined }[] = [];
  const db: RpcClient = {
    rpc: async (fn, args) => {
      asked.push({ fn, args });
      if (reply instanceof Error) throw reply;
      return { data: reply.data ?? null, error: reply.error ?? null };
    },
  };
  return { asked, db: tutorDb(db) };
}

describe("the 1700 adapter", () => {
  it("reserve: sends the four arguments and reads the reservation id", async () => {
    const { asked, db } = rpc({ data: { ok: true, reservation: ID, remaining_day_usd: 0.3, remaining_month_usd: 18.2 } });
    expect(await db.reserve("t", 0.455)).toEqual({ ok: true, reservation: ID, remaining_day_usd: 0.3, remaining_month_usd: 18.2 });
    expect(asked).toEqual([{ fn: "chat_reserve", args: { p_thread: "t", p_estimate_usd: 0.455, p_purpose: "chat", p_item: null } }]);
  });

  it("a refusal keeps its code and resets_at, present, null or absent", async () => {
    expect(await rpc({ data: { ok: false, reason: "day_cap", resets_at: "2024-12-06T05:00:00+00:00" } }).db.reserve("t", 0.1)).toEqual({
      ok: false,
      reason: "day_cap",
      resetsAt: "2024-12-06T05:00:00+00:00",
    });
    expect(await rpc({ data: { ok: false, reason: "quiz_open", resets_at: null } }).db.reserve("t", 0.1)).toEqual({ ok: false, reason: "quiz_open", resetsAt: null });
    expect(await rpc({ data: { ok: false, reason: "unknown_thread" } }).db.reserve("t", 0.1)).toEqual({ ok: false, reason: "unknown_thread", resetsAt: null });
  });

  it("settle sends opened=true with the usage; release sends opened=false at 0", async () => {
    const a = rpc({ data: { ok: true, kind: "settled", over_estimate: false } });
    await a.db.settle(ID, {
      costUsd: 0.0123,
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      round: 2,
    });
    expect(a.asked[0]).toEqual({
      fn: "chat_settle",
      args: {
        p_reservation: ID,
        p_opened: true,
        p_cost_usd: 0.0123,
        p_model: "claude-sonnet-5-5",
        p_input_tokens: 10,
        p_output_tokens: 20,
        p_cache_read_tokens: 30,
        p_cache_write_tokens: 40,
        p_round: 2,
      },
    });
    const b = rpc({ data: { ok: true, kind: "released", over_estimate: false } });
    expect(await b.db.release(ID, { model: "claude-sonnet-5-5", round: 1 })).toEqual({ ok: true, kind: "released", over_estimate: false });
    expect(b.asked[0]!.args).toMatchObject({ p_opened: false, p_cost_usd: 0 });
  });

  it("append reads the message id and seq", async () => {
    const { asked, db } = rpc({ data: { ok: true, message: ID, seq: 7 } });
    expect(await db.append("t", "tool", null, [{ type: "tool_result", tool_use_id: "x", content: "{}" }])).toEqual({ ok: true, message: ID, seq: 7 });
    expect(asked[0]).toEqual({ fn: "chat_append", args: { p_thread: "t", p_role: "tool", p_text: null, p_content: [{ type: "tool_result", tool_use_id: "x", content: "{}" }] } });
  });

  it("a transport error, a thrown call or an unknown shape throws, never reads as a refusal", async () => {
    await expect(rpc({ error: { code: "PGRST202" } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc(new Error("network")).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: { ok: true } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: { ok: true, reservation: "not-a-uuid", remaining_day_usd: 1, remaining_month_usd: 1 } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: { ok: false, reason: "Day Cap!" } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: null }).db.append("t", "user", "hi", null)).rejects.toBeInstanceOf(TutorDbError);
  });
});
