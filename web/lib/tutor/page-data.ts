import "server-only";
/**
 * What /tutor reads for the owner, once per page view, through the owner's cookie client: the conversation list, the
 * conversation asked for, and whether a quiz is open. Named columns only (THREAD_COLUMNS, MESSAGE_COLUMNS). Tool and
 * context rows are read with the thread but never leave the server: only shownMessages' text does.
 *
 * Two reads only in one state each (planner 19:43Z 12-09): an answered, ungraded day quiz reads its day's brief, the
 * same read the grade route makes, so the page can tell whether a grade is still possible; a graded view quiz reads
 * its memory's status, so a retired view shows as retired.
 */
import type { Brief } from "../types";
import { isRealDate } from "./handle-turn";
import { shownMessages, type QuizShown, type ShownMessage } from "./chat-view";
import {
  activeMemories,
  listThreads,
  memoryStatus,
  openQuiz,
  readQuiz,
  readThread,
  TutorDbError,
  type MemoryClient,
  type MemoryRow,
  type MemoryStatusClient,
  type QuizClient,
  type QuizRead,
  type RpcClient,
  type TableClient,
} from "./db";
import { gradeBasis } from "./grade-basis";
import { parseViewKey } from "./view-key";

export interface ThreadItem {
  id: string;
  title: string;
  created_at: string;
  archived: boolean;
}

export interface TutorView {
  threads: ThreadItem[];
  /** The conversation asked for; null for a new one. */
  current: { id: string; title: string; archived: boolean; messages: ShownMessage[] } | null;
  /** A thread id was asked for that isn't one of the owner's. */
  missing: boolean;
  /** A new conversation about this day (?day=), when the date is real. */
  day: string | null;
  /** The open quiz's conversation, while one waits for an answer or a skip. */
  quizThread: string | null;
  /** The quiz the current conversation holds; such a conversation is the quiz, with no chat. */
  quiz: QuizShown | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A read failed only because a tutor table or function isn't there: migration 1700 isn't applied yet (db.ts,
 * NOT_THERE, matched on the code alone). The pages say the tutor isn't set up yet, with nothing to press and no
 * advice to reload, since a reload can't help. Any other failed read stays null: "couldn't read ... Reload".
 */
export const NOT_SET_UP = "not_set_up" as const;
export const NOT_SET_UP_LINE = "The tutor isn’t set up yet.";

/**
 * Says on the server which read found nothing there, once per page view (the page stops at the first failed read).
 * After 1700 is applied, PGRST202 or 42883 can also mean an argument's name or type drifted between the app and the
 * SQL: the page says "isn't set up yet", which is safe, and this line names the cause in the deployment's logs. The
 * code and the read's name only: never a user, a database message or anything from a conversation.
 */
export function logNotSetUp(e: TutorDbError, log: (line: string) => void = console.warn): void {
  log(`tutor not set up: ${e.notThereCode} on ${e.fn}`);
}

/** What a failed read means for the page: not set up, or couldn't read. Anything that isn't a TutorDbError throws. */
function failed(e: unknown, log?: (line: string) => void): typeof NOT_SET_UP | null {
  if (!(e instanceof TutorDbError)) throw e;
  if (!e.notSetUp) return null;
  logNotSetUp(e, log);
  return NOT_SET_UP;
}

/**
 * What /tutor/memory reads: the owner's active memories, NOT_SET_UP, or null when the app couldn't read them. As the
 * page always has, any other failure is null too.
 */
export async function readMemories(db: MemoryClient, log?: (line: string) => void): Promise<MemoryRow[] | typeof NOT_SET_UP | null> {
  try {
    return await activeMemories(db, null);
  } catch (e) {
    return e instanceof TutorDbError ? failed(e, log) : null;
  }
}

/** Whether an answered quiz can still be graded. A failed brief read isn't proof it can't: the route then decides. */
async function stillGradable(q: QuizRead, brief: (date: string) => Promise<Brief | null>): Promise<boolean> {
  if (q.state !== "answered") return true;
  try {
    return (await gradeBasis(q.item, brief)) !== null;
  } catch {
    return true;
  }
}

/** The page's reads, NOT_SET_UP, or null when the app couldn't read them (the page says so; nothing is half shown). */
export async function readTutorView(
  db: RpcClient & TableClient & QuizClient & MemoryStatusClient,
  ask: { thread?: string | null; day?: string | null },
  deps: { brief: (date: string) => Promise<Brief | null>; log?: (line: string) => void },
): Promise<TutorView | typeof NOT_SET_UP | null> {
  try {
    const [list, quiz] = await Promise.all([listThreads(db), openQuiz(db)]);
    const threads = list.map((t) => ({ id: t.id, title: t.title, created_at: t.created_at, archived: t.archived_at !== null }));
    const quizThread = quiz.ok && quiz.open ? (quiz.thread ?? null) : null;
    const wanted = ask.thread && UUID.test(ask.thread) ? ask.thread : null;
    let current: TutorView["current"] = null;
    let quizShown: QuizShown | null = null;
    let missing = Boolean(ask.thread) && wanted === null;
    if (wanted) {
      const [t, q] = await Promise.all([readThread(db, wanted), readQuiz(db, wanted)]);
      if (t) {
        current = { id: t.thread.id, title: t.thread.title, archived: t.thread.archived_at !== null, messages: shownMessages(t.rows) };
        if (q) {
          const g = q.grade;
          const memory = q.item.subject_kind === "view" ? parseViewKey(q.item.subject_key).memoryId : null;
          quizShown = {
            item: q.item.id,
            thread: q.item.thread_id,
            kind: q.item.subject_kind,
            date: q.item.subject_date,
            question: q.item.question,
            state: q.state,
            answer: q.answer ? { text: q.answer.answer, confidence: q.answer.confidence } : null,
            grade: g
              ? {
                  id: g.id,
                  marks: { mechanism: g.mechanism, direction: g.direction, evidence: g.evidence, alternative: g.alternative, calibration: g.calibration },
                  reasons: {
                    mechanism: g.mechanism_reason,
                    direction: g.direction_reason,
                    evidence: g.evidence_reason,
                    alternative: g.alternative_reason,
                    calibration: g.calibration_reason,
                  },
                  lesson: g.lesson,
                  keepable: g.lesson_keepable && g.lesson !== null,
                }
              : null,
            // Anything that needs a view quiz's memory reads it from the key, whatever form the key takes.
            memory,
            memoryStatus: q.state === "graded" && memory ? await memoryStatus(db, memory) : null,
            gradable: await stillGradable(q, deps.brief),
          };
        }
      } else missing = true;
    }
    const day = current === null && ask.day && isRealDate(ask.day) ? ask.day : null;
    return { threads, current, missing, day, quizThread, quiz: quizShown };
  } catch (e) {
    return failed(e, deps.log);
  }
}
