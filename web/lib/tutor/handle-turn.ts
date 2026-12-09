import "server-only";
/**
 * POST /tutor/api/turn: one owner turn, streamed back as NDJSON.
 *
 * Order, each step refusing before the next can spend:
 *   1. where: a preview, development or fixtures copy, or no usable SITE_URL → 404 not_here
 *   2. request shape: POST (405), JSON (415), Origin = SITE_URL (403), body ≤ 64 KiB (413), a JSON object (400)
 *   3. the body: {thread?: uuid, text: 1–8,000 characters after trimming, day?: YYYY-MM-DD}
 *   4. the owner: getUser, not anonymous (401), my_access() = 'owner' (403)
 *   5. on: CHAT not off, a key, and chat_limits().model = the tutor's priced model (503 off)
 *   6. a thread asked for: the owner's (404) and not archived (409 "This conversation is archived. Start a new one."),
 *      read before the quiz check, with no reserve and no append (planner 15:36Z)
 *   7. no open quiz: chat_open_quiz() → 409 quiz_open, before any model request (planner 15:29Z, ruling 3); then, for
 *      a new thread with a day, the day stored (400 bad_day; a failed read is 502 store_failed), and only then the
 *      thread and its context row. On an existing thread a day in the body is ignored: its context row is written once.
 *   8. the owner's words stored, then runTurn, streamed
 *
 * Stream lines: {"type":"thread","thread":id}, then {"type":"text","text":delta} and {"type":"saved","memory":{id,kind,
 * text}} (a remember that saved, for its card with Undo) as they happen, then {"type":"end","end":TurnEnd}.
 * The owner's Stop is the request's abort signal; it never aborts the model request (see turn.ts).
 */
import { z } from "zod";
import { etToday } from "../et";
import { contextContent } from "./context";
import {
  activeMemories,
  newThread,
  openQuiz,
  readThread,
  remember,
  tutorDb,
  TutorDbError,
  type MemoryClient,
  type RpcClient,
  type TableClient,
} from "./db";
import { checkOwner, checkRequest, readJsonBody, refusalResponse, siteOrigin, type OwnerClient } from "./guard";
import type { ApiTool, TutorModel, TutorOff } from "./model";
import type { StoredMessage } from "./replay";
import { tutorPageState } from "./state";
import { makeRunTool, type ToolReaders, type TurnToolState } from "./tools";
import { runTurn, type TurnDeps } from "./turn";

type Env = Readonly<Record<string, string | undefined>>;
export type TutorClient = RpcClient & TableClient & OwnerClient & MemoryClient;
/** The app's own readers the tools use; memories and remember go through the turn's Supabase client. */
export type AppReaders = Omit<ToolReaders, "memories" | "remember">;

export const USER_TEXT_MAX_CHARS = 8_000;
export const ARCHIVED_LINE = "This conversation is archived. Start a new one.";

export interface HandleDeps {
  env: Env;
  /** True when the app reads fixtures, not Supabase. */
  fixtures: boolean;
  supabase: () => Promise<TutorClient>;
  model: () => TutorModel | TutorOff;
  system: string;
  tools: ApiTool[];
  readers: AppReaders;
  /** Whether the app stores a brief for the date (stored-day.ts, as the page uses it). Throws when the read fails. */
  storedDay: (date: string) => Promise<boolean>;
  now?: () => number;
  log?: (event: string) => void;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const refuse = (status: number, reason: string, extra: Record<string, unknown> = {}) => json(status, { ok: false, reason, ...extra });

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const bodyShape = z
  .object({
    thread: uuid.nullable().optional(),
    text: z.string(),
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
  })
  .strict();

/** A real calendar date, YYYY-MM-DD (the shape alone lets 2026-13-45 through). */
export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** A new thread's title: the start of the owner's first message, on one line. */
export function threadTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length <= 60 ? line : `${chars.slice(0, 59).join("").trimEnd()}…`;
}

export async function handleTurn(req: Request, deps: HandleDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const startedAt = now();

  // 1–2.
  if (tutorPageState(deps.env, { fixtures: deps.fixtures, owner: true }) === "not_here") return refuse(404, "not_here");
  const shape = checkRequest(req, siteOrigin(deps.env));
  if (shape) return refusalResponse(shape);
  const read = await readJsonBody(req);
  if ("status" in read) return refusalResponse(read);

  // 3.
  const parsed = bodyShape.safeParse(read.body);
  if (!parsed.success) return refuse(400, "bad_body");
  const text = parsed.data.text.trim();
  if (text.length === 0 || [...text].length > USER_TEXT_MAX_CHARS) return refuse(400, "bad_text");
  const day = parsed.data.day ?? null;
  if (day !== null && !isRealDate(day)) return refuse(400, "bad_day");

  // 4.
  const sb = await deps.supabase();
  const owner = await checkOwner(sb);
  if ("status" in owner) return refusalResponse(owner);

  // 5.
  if (tutorPageState(deps.env, { fixtures: false, owner: true }) === "off") return refuse(503, "off");
  const model = deps.model();
  if (model.off) return refuse(503, "off");
  const db = tutorDb(sb);

  try {
    const limits = await db.limits();
    if (!limits.ok) return refuse(503, "off");
    if (limits.model !== model.model) {
      log("model_mismatch");
      return refuse(503, "off");
    }

    // 6. A thread asked for: the owner's, and not archived (planner 15:36Z), read before any quiz check or write.
    let thread: string | null = null;
    let rows: StoredMessage[] = [];
    // The owner's own typed rows: the only text remember may save from (never tool results or the tutor's answers).
    const ownerRows: { id: string; text: string }[] = [];
    if (parsed.data.thread) {
      const t = await readThread(sb, parsed.data.thread);
      if (!t) return refuse(404, "unknown_thread");
      if (t.thread.archived_at !== null) return refuse(409, "archived", { message: ARCHIVED_LINE });
      thread = t.thread.id;
      rows = t.rows.map(({ seq, role, text, content }) => ({ seq, role, text, content }));
      for (const r of t.rows) if (r.role === "user" && r.text !== null) ownerRows.push({ id: r.id, text: r.text });
    }

    // 7. No open quiz.
    const quiz = await openQuiz(sb);
    if (!quiz.ok) return refuse(503, "off");
    if (quiz.open) return refuse(409, "quiz_open");

    // A new thread and its context row, only now that nothing refuses the turn. Its day must be a stored one, read
    // here, before the thread is made or anything is reserved (planner 17:52Z 12-09, reviewer-confirmed).
    if (thread === null) {
      if (day !== null) {
        let stored: boolean;
        try {
          stored = await deps.storedDay(day);
        } catch {
          log("day_read");
          return refuse(502, "store_failed");
        }
        if (!stored) return refuse(400, "bad_day");
      }
      let ctx;
      try {
        ctx = contextContent({ today: etToday(startedAt), day });
      } catch {
        return refuse(400, "bad_day");
      }
      thread = (await newThread(sb, threadTitle(text))).id;
      const c = await db.append(thread, "context", null, ctx);
      if (!c.ok) return refuse(409, c.reason);
      rows = [{ seq: c.seq, role: "context", text: null, content: { ...ctx } }];
    }
    const threadId: string = thread;

    // 8. From here on the owner's row is written. No return below may use a status in NOTHING_STORED (chat-view.ts:
    // 400, 401, 403, 404, 409, 413, 503) except the append's own refusal on the next line, because the page puts the
    // owner's words back in the box on those, and sending them again would store a second message and pay for a
    // second answer (reviewer, 20:26Z 12-09). Anything that can refuse later goes in the stream as an end line.
    const u = await db.append(threadId, "user", text, null);
    if (!u.ok) return refuse(409, u.reason);
    rows.push({ seq: u.seq, role: "user", text, content: null });
    ownerRows.push({ id: u.message, text });

    const encoder = new TextEncoder();
    let open = true;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (line: Record<string, unknown>) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
          } catch {
            open = false;
          }
        };
        send({ type: "thread", thread: threadId });
        const toolState: TurnToolState = {
          ownerRows,
          saves: 0,
          onSaved: (m) => send({ type: "saved", memory: m }),
        };
        const readers: ToolReaders = {
          ...deps.readers,
          memories: (kind) => activeMemories(sb, kind),
          remember: (a) => remember(sb, a),
        };
        const turnDeps: TurnDeps = {
          db,
          client: model.client,
          model: model.model,
          price: model.price,
          system: deps.system,
          tools: deps.tools,
          runTool: makeRunTool(readers, toolState),
          callMaxUsd: limits.call_max_usd,
          now,
          stopped: () => req.signal.aborted || !open,
          onText: (delta) => send({ type: "text", text: delta }),
          log,
        };
        const result = await runTurn(turnDeps, { thread: threadId, rows, startedAt });
        send({ type: "end", end: result.end });
        if (open) {
          try {
            controller.close();
          } catch {
            // the page has gone
          }
        }
      },
      cancel() {
        // The page went away: runTurn sees it as a Stop and finishes its request without aborting it.
        open = false;
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof TutorDbError) {
      log(`db:${e.fn}`);
      return refuse(502, "store_failed");
    }
    throw e;
  }
}
