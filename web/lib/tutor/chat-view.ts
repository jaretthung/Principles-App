/**
 * What the tutor page shows, as pure functions the page and the browser share. No database, no model, no server
 * module: it is bundled into the page.
 *
 * - Stored rows to messages: the owner's rows are "You"; each run of assistant rows between two owner rows is one
 *   "Tutor" message (a turn can take several requests). Tool and context rows are never shown.
 * - The turn route's NDJSON stream, line by line.
 * - The one line each way a turn ends, or is refused before it starts, shows. Only codes and kinds are read, never a
 *   stored reason's words.
 */
import type { MemoryStatus } from "./db";
import type { MarkKey } from "./grade";
import { GRADE_WORDS } from "./grade-words";
import { SPEND_WORDS } from "./spend";

export interface StoredRow {
  id: string;
  seq: number;
  role: "user" | "assistant" | "tool" | "context";
  text: string | null;
  created_at: string;
}

export interface ShownMessage {
  /** The first row's id: stable across reloads. */
  id: string;
  who: "you" | "tutor";
  text: string;
  at: string;
}

export function shownMessages(rows: readonly StoredRow[]): ShownMessage[] {
  const out: ShownMessage[] = [];
  let tutor: ShownMessage | null = null;
  for (const r of [...rows].sort((a, b) => a.seq - b.seq)) {
    if (r.role === "user") {
      tutor = null;
      if (r.text) out.push({ id: r.id, who: "you", text: r.text, at: r.created_at });
    } else if (r.role === "assistant" && r.text && r.text.trim()) {
      if (tutor) tutor.text = `${tutor.text}\n\n${r.text}`;
      else out.push((tutor = { id: r.id, who: "tutor", text: r.text, at: r.created_at }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The stream.

export type TurnEndKind =
  | "done"
  | "cut_short"
  | "declined"
  | "ended_early"
  | "stopped"
  | "conversation_full"
  | "over_call_max"
  | "refused"
  | "failed"
  | "unavailable"
  | "key_refused"
  | "out_of_time"
  | "tool_limit"
  | "round_limit"
  | "broken_history"
  | "store_failed";

export type StreamEnd = { kind: TurnEndKind | string; reason?: string; heldUsd?: number };
export type StreamLine =
  | { type: "thread"; thread: string }
  | { type: "text"; text: string }
  | { type: "saved"; memory: { id: string; kind: string; text: string } }
  | { type: "end"; end: StreamEnd };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One stream line, or null for anything not in the route's four shapes. */
export function readLine(raw: string): StreamLine | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  if (v.type === "thread" && typeof v.thread === "string") return { type: "thread", thread: v.thread };
  if (v.type === "text" && typeof v.text === "string") return { type: "text", text: v.text };
  if (v.type === "saved" && isObj(v.memory)) {
    const m = v.memory;
    if (typeof m.id === "string" && typeof m.kind === "string" && typeof m.text === "string") {
      return { type: "saved", memory: { id: m.id, kind: m.kind, text: m.text } };
    }
    return null;
  }
  if (v.type === "end" && isObj(v.end) && typeof v.end.kind === "string") {
    const e = v.end;
    return {
      type: "end",
      end: {
        kind: e.kind as string,
        ...(typeof e.reason === "string" ? { reason: e.reason } : {}),
        ...(typeof e.heldUsd === "number" && Number.isFinite(e.heldUsd) ? { heldUsd: e.heldUsd } : {}),
      },
    };
  }
  return null;
}

/** Splits a byte stream's text into whole lines; the last, unfinished line waits for the next chunk. */
export class LineSplitter {
  private rest = "";
  push(chunk: string): string[] {
    const parts = (this.rest + chunk).split("\n");
    this.rest = parts.pop() ?? "";
    return parts.filter((p) => p.trim() !== "");
  }
  /** What is left when the stream closes. */
  flush(): string[] {
    const r = this.rest;
    this.rest = "";
    return r.trim() ? [r] : [];
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Words.

export const CHAT_WORDS = {
  answering: "Tutor is answering…",
  ready: "Answer ready",
  stopped: "Stopped.",
  /** After the owner's Stop: the server never aborts for them, so the turn may still be stored (planner s1, 12-09). */
  stoppedMayFinish: "Stopped. The tutor may still finish this answer; reload to see it.",
  declined: "The tutor declined to answer that.",
  endedEarly: "The answer ended early. Ask again to carry on.",
  overCallMax: "Not sent: this answer could cost more than one answer is allowed to.",
  refusedOther: "The tutor couldn't start that answer. Try again later.",
  unavailable: "The tutor is unavailable just now. Try again in a minute.",
  keyRefused: "The tutor’s key was refused. Check the key in the deployment settings.",
  outOfTime: "The answer ran out of time. Ask again to carry on.",
  stepLimit: "The tutor reached its limit of steps for one answer. Try a narrower question.",
  brokenHistory: "This conversation can't be continued. Start a new one.",
  storeFailed: "This answer couldn't be saved.",
  // Refusals before a turn starts.
  signedOut: "You're signed out. Sign in again, then send your message.",
  badText: "A message can be 1 to 8,000 characters.",
  notTaken: "The tutor couldn't take that message. Try again.",
  /** No reply, or one that doesn't say whether the message was stored: the words are not put back. */
  unsure: "Something went wrong before the tutor replied. Reload to see whether your message was saved.",
  off: "The tutor is off.",
  archived: "This conversation is archived. Start a new one.",
  lost: "The connection dropped before the answer finished. Reload to see what was saved.",
} as const;

/** The line a finished turn shows under the answer, or null when it ended normally. */
export function endLine(end: StreamEnd): string | null {
  switch (end.kind) {
    case "done":
      return null;
    case "cut_short":
      return SPEND_WORDS.cutShort;
    case "declined":
      return CHAT_WORDS.declined;
    case "ended_early":
      return CHAT_WORDS.endedEarly;
    case "stopped":
      return CHAT_WORDS.stopped;
    case "conversation_full":
      return SPEND_WORDS.conversationFull;
    case "over_call_max":
      return CHAT_WORDS.overCallMax;
    case "refused":
      return refusedLine(end.reason);
    case "failed":
      return SPEND_WORDS.failed(end.heldUsd ?? 0);
    case "unavailable":
      return CHAT_WORDS.unavailable;
    case "key_refused":
      return CHAT_WORDS.keyRefused;
    case "out_of_time":
      return CHAT_WORDS.outOfTime;
    case "tool_limit":
    case "round_limit":
      return CHAT_WORDS.stepLimit;
    case "broken_history":
      return CHAT_WORDS.brokenHistory;
    case "store_failed":
      return CHAT_WORDS.storeFailed;
    default:
      return CHAT_WORDS.refusedOther;
  }
}

function refusedLine(reason: string | undefined): string {
  // The database's own per-request ceiling (chat_reserve), the same words as the route's check before it.
  if (reason === "over_call_max") return CHAT_WORDS.overCallMax;
  if (reason === "day_cap") return SPEND_WORDS.dayCap;
  if (reason === "month_cap" || reason === "month_guard") return SPEND_WORDS.monthCap;
  if (reason === "quiz_open") return SPEND_WORDS.quizOpen;
  return CHAT_WORDS.refusedOther;
}

/** The line a turn the route refused before streaming shows, from its status and reason code. */
/**
 * The turn route's refusals sent before it writes the owner's message (handle-turn.ts, every refusal up to and
 * including a refused append): only these put the words back in the box. A 502 may come after the append was sent,
 * and any other status, a lost connection or a Stop says nothing about what was stored, so the words stay out of the
 * box and the page offers a reload instead of a second send (planner s1, 12-09).
 */
export const NOTHING_STORED: ReadonlySet<number> = new Set([400, 401, 403, 404, 409, 413, 503]);

export function refusalLine(status: number, reason: string | null): string {
  if (!NOTHING_STORED.has(status)) return CHAT_WORDS.unsure;
  if (status === 401) return CHAT_WORDS.signedOut;
  if (status === 409 && reason === "archived") return CHAT_WORDS.archived;
  if (status === 409 && reason === "quiz_open") return SPEND_WORDS.quizOpen;
  if (status === 503) return CHAT_WORDS.off;
  if (status === 400 && reason === "bad_text") return CHAT_WORDS.badText;
  if (status === 413) return CHAT_WORDS.badText;
  return CHAT_WORDS.notTaken;
}

/** A row's time as the page prints it: the time alone today, else the date and time, New York. */
export function shownTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const tz = "America/New_York";
  const day = (x: Date) => x.toLocaleDateString("en-US", { timeZone: tz, year: "numeric", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return day(d) === day(now) ? time : `${day(d)}, ${time}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The quiz panel.

export type QuizState = "open" | "answered" | "graded" | "skipped";

/** What the page gives the quiz panel: the stored question and state, never the stored facts. */
/** A stored grade as the page shows it: each mark on its own with its reason; null where it wasn't graded. */
export interface GradeShown {
  id: string;
  marks: Record<MarkKey, number | null>;
  reasons: Record<MarkKey, string | null>;
  lesson: string | null;
  /** The lesson may be kept as a memory: the page offers Keep this lesson only then. */
  keepable: boolean;
}

export interface QuizShown {
  item: string;
  /** The quiz's conversation: the answer and grade routes take it. */
  thread: string;
  kind: "day" | "view" | "event";
  /** The day asked about (a day quiz), or the day it was asked (a view). */
  date: string;
  question: string;
  state: QuizState;
  answer: { text: string; confidence: number } | null;
  grade: GradeShown | null;
  /** A view quiz's memory, from its key (parseViewKey); null for any other quiz. */
  memory: string | null;
  /**
   * A graded view's memory now (the page's one read): retired or gone shows as such, with no button; null for any
   * other quiz.
   */
  memoryStatus: MemoryStatus | null;
  /**
   * An answered quiz's grade has something to judge against (grade-basis.ts, as the routes read it). false: the app's
   * record changed after the answer, so the page offers neither Grade it nor Archive. true in every other state.
   */
  gradable: boolean;
}

export const QUIZ_WORDS = {
  start: "Quiz me",
  goTo: "Go to the quiz",
  starting: "Picking a question…",
  busy: "Finish or wait for the current answer, then start the quiz.",
  noneLeft: "Nothing new to quiz you on yet: every day with a brief has been asked.",
  notQuizzable: "That day can’t be quizzed: its brief isn’t shown, or it was asked before.",
  hintDay: "Best answered before you read this day’s brief.",
  answerLabel: "Your answer",
  answerHint: "What moved, why, and what would prove you wrong.",
  confidenceLabel: "How sure are you of your answer, 0 to 100?",
  send: "Send my answer",
  skip: "Skip this quiz",
  skipped: "Skipped. This one won’t be asked again.",
  // A view is asked again about monthly while it is kept (planner 18:00Z 12-09), skipped or not.
  skippedView: "Skipped. The tutor will ask you about this view again in about a month.",
  answered: "Your answer is saved.",
  badAnswer: "Write an answer, and say how sure you are of it, 0 to 100.",
  notTaken: "That didn’t go through. Try again.",
  // An archived conversation can't be graded in, so its open quiz can only be skipped, which reopens chat (s1).
  archivedOpen: "This conversation is archived, so its quiz can’t be answered here. Skip it to use the tutor again.",
} as const;

/**
 * Why an answer has no grade yet, from the answer or grade route: a 200 reply with graded:false (the answer is
 * stored, and the page offers Grade it), or a refusal (nothing changed). Keys and codes only, never message text.
 */
export function gradeLine(r: { status: number; reason: string | null; resetsAt?: string | null; heldUsd?: number | null }): string {
  const { status, reason } = r;
  if (status === 200) {
    if (reason === "day_cap") return SPEND_WORDS.dayCap;
    if (reason === "month_cap" || reason === "month_guard") return SPEND_WORDS.monthCap;
    if (reason === "failed") return SPEND_WORDS.failed(r.heldUsd ?? 0);
    if (reason === "unavailable") return CHAT_WORDS.unavailable;
    if (reason === "key_refused") return CHAT_WORDS.keyRefused;
    if (reason === "bad_grade") return GRADE_WORDS.badGrade;
    if (reason === "declined") return GRADE_WORDS.declined;
    if (reason === "store_failed") return GRADE_WORDS.notSaved;
    if (reason === "over_call_max") return GRADE_WORDS.tooLarge;
    return GRADE_WORDS.cantGrade;
  }
  if (status === 401) return CHAT_WORDS.signedOut;
  if (status === 400) return QUIZ_WORDS.badAnswer;
  if (status === 409 && reason === "record_changed") return GRADE_WORDS.recordChanged;
  if (status === 409 && reason === "conversation_full") return GRADE_WORDS.tooLarge;
  if (status === 409 && reason === "over_call_max") return GRADE_WORDS.tooLarge;
  if (status === 409 && reason === "archived") return QUIZ_WORDS.archivedOpen;
  if (status === 503 && reason === "off") return CHAT_WORDS.off;
  if (status === 503 && reason === "key_refused") return CHAT_WORDS.keyRefused;
  if (status === 503) return CHAT_WORDS.unavailable;
  return QUIZ_WORDS.notTaken;
}

/** A quiz route's refusal as one line. */
export function quizRefusalLine(status: number, reason: string | null): string {
  if (status === 401) return CHAT_WORDS.signedOut;
  if (status === 503) return reason === "off" ? CHAT_WORDS.off : QUIZ_WORDS.notTaken;
  if (status === 409 && reason === "chat_busy") return QUIZ_WORDS.busy;
  if (status === 409 && reason === "none_left") return QUIZ_WORDS.noneLeft;
  if (status === 409 && (reason === "not_quizzable" || reason === "already_asked")) return QUIZ_WORDS.notQuizzable;
  if (status === 409 && reason === "quiz_open") return SPEND_WORDS.quizOpen;
  return QUIZ_WORDS.notTaken;
}

/** POST a quiz route: the JSON reply, or the refusal's status and reason. */
export async function postQuiz(path: string, body: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; reason: string | null }> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { ok: false, status: 0, reason: null };
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // no body
  }
  const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (res.ok && rec.ok === true) return { ok: true, data: rec };
  return { ok: false, status: res.status, reason: typeof rec.reason === "string" ? rec.reason : null };
}

/** The owner's one-way changes: Undo on a save, Retire on the memory page, Archive on a conversation. */
/** The tutor on a day page, for the owner only (planner 17:18Z 12-09). */
export const DAY_TUTOR_WORDS = {
  quiz: "Quiz me on this day",
  quizHint: "Best answered before you read the story: it asks what you think happened, and why.",
  quizOpen: "You have a quiz open. Finish or skip it first to take one on this day.",
  ask: "Ask about this day",
} as const;

export const MANAGE_WORDS = {
  savedAs: { view: "Saved as a view:", lesson: "Saved as a lesson:", profile: "Saved about you:" } as Record<string, string>,
  savedOther: "Saved:",
  undo: "Undo",
  undone: "Undone",
  retire: "Retire",
  retireLine: "Retiring can’t be undone. The tutor won’t use this again.",
  retireConfirm: "Retire it",
  archive: "Archive this conversation",
  archiveLine: "Archiving can’t be undone. The conversation stays readable.",
  archiveConfirm: "Archive it",
  keep: "Keep it",
  failed: "That didn’t go through. Try again.",
  quizUnfinished: "Finish or skip this quiz before archiving it.",
} as const;

/** A manage route's refusal as one line. */
export function manageRefusalLine(status: number, reason: string | null = null): string {
  if (status === 401) return CHAT_WORDS.signedOut;
  return reason === "quiz_unfinished" ? MANAGE_WORDS.quizUnfinished : MANAGE_WORDS.failed;
}
