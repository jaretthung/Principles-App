/**
 * Stored rows back to the Messages API's `messages`, byte for byte (build's 1700 chat_messages; planner 22:24Z/22:27Z).
 *
 * Roles as stored:
 * - 'context': once, at seq 1, text null and content {label, today, attached_day}. Rendered by contextFromContent
 *   into a labelled data block, merged in front of the first owner text.
 * - 'user': the owner's typed text only.
 * - 'assistant': the API content blocks as returned (thinking, text, tool_use).
 * - 'tool': the tool_result blocks sent after an assistant tool_use.
 *
 * Consecutive user-side rows (context, user, tool) become ONE user-role message, in seq order. Nothing is re-rendered:
 * a replay of the same rows is the same bytes, which prompt caching and preserved thinking both need.
 * cache_control is never stored; withBreakpoint() adds it at send time.
 */

import { contextFromContent } from "./context";

export type StoredRole = "user" | "assistant" | "tool" | "context";

export interface StoredMessage {
  seq: number;
  role: StoredRole;
  text: string | null;
  /** An array of API blocks, or for the context row its typed fields. */
  content: unknown[] | Record<string, unknown> | null;
}

export type TextBlock = { type: "text"; text: string; cache_control?: { type: "ephemeral" } };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type Block = { type: string; [k: string]: unknown };

export interface ApiMessage {
  role: "user" | "assistant";
  content: Block[];
}

export type Replay = { ok: true; messages: ApiMessage[] } | { ok: false; reason: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function blocksOf(row: StoredMessage): Block[] | string {
  switch (row.role) {
    case "context":
      if (row.seq !== 1) return "context row not at seq 1";
      if (row.text !== null) return "context row must hold typed fields only";
      {
        const text = contextFromContent(row.content);
        if (text === null) return "context row is not {label, today, attached_day}";
        return [{ type: "text", text }];
      }
    case "user":
      if (typeof row.text !== "string" || row.content !== null) return "user row must hold the owner's text only";
      return [{ type: "text", text: row.text }];
    case "tool":
      if (row.text !== null || !Array.isArray(row.content) || row.content.length === 0) return "tool row must hold tool_result blocks";
      if (!row.content.every((b) => isObj(b) && b.type === "tool_result" && typeof b.tool_use_id === "string")) {
        return "tool row holds something other than tool_result blocks";
      }
      return row.content as Block[];
    case "assistant":
      if (!Array.isArray(row.content) || row.content.length === 0 || !row.content.every((b) => isObj(b) && typeof b.type === "string")) {
        return "assistant row must hold API blocks";
      }
      return row.content as Block[];
  }
}

/** The rows of one thread, in any order, to the API's messages. Refuses a history the API would refuse. */
export function replay(rows: readonly StoredMessage[]): Replay {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  if (new Set(sorted.map((r) => r.seq)).size !== sorted.length) return { ok: false, reason: "duplicate seq" };
  if (sorted.filter((r) => r.role === "context").length > 1) return { ok: false, reason: "more than one context row" };

  const messages: ApiMessage[] = [];
  for (const row of sorted) {
    const blocks = blocksOf(row);
    if (typeof blocks === "string") return { ok: false, reason: `seq ${row.seq}: ${blocks}` };
    const role = row.role === "assistant" ? "assistant" : "user";
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: [...blocks] });
  }

  if (messages[0] && messages[0].role !== "user") return { ok: false, reason: "history must start with the owner" };

  // Every tool_use must be answered by a tool_result in the very next user message, and nothing else may answer it.
  for (const [i, m] of messages.entries()) {
    if (m.role !== "assistant") continue;
    const uses = m.content.filter((b) => b.type === "tool_use").map((b) => String(b.id));
    if (!uses.length) continue;
    const next = messages[i + 1];
    const answered = new Set((next?.content ?? []).filter((b) => b.type === "tool_result").map((b) => String(b.tool_use_id)));
    if (!uses.every((id) => answered.has(id))) return { ok: false, reason: "a tool_use has no tool_result after it" };
  }
  for (const [i, m] of messages.entries()) {
    const results = m.content.filter((b) => b.type === "tool_result");
    if (!results.length) continue;
    const prev = messages[i - 1];
    const asked = new Set((prev?.role === "assistant" ? prev.content : []).filter((b) => b.type === "tool_use").map((b) => String(b.id)));
    if (!results.every((b) => asked.has(String(b.tool_use_id)))) return { ok: false, reason: "a tool_result answers no tool_use" };
  }
  return { ok: true, messages };
}

/** A copy of the messages with one cache breakpoint on the last block of the last message. The input is not changed. */
export function withBreakpoint(messages: readonly ApiMessage[]): ApiMessage[] {
  const out = messages.map((m) => ({ role: m.role, content: m.content.map((b) => ({ ...b })) }));
  const lastBlock = out.at(-1)?.content.at(-1);
  if (lastBlock) lastBlock.cache_control = { type: "ephemeral" };
  return out;
}
