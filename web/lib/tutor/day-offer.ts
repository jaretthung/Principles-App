import "server-only";
/**
 * What a day page offers the owner from the tutor, decided on the server (planner 17:18Z 12-09):
 *   ask   "Ask about this day": a new conversation about the day, at /tutor?day=<date>
 *   quiz  "Quiz me on this day": only when the day's written brief is shown (so there is a record to grade against)
 *         and the day hasn't been asked or skipped before. While another quiz is open, the page says so and links it
 *         instead, since a second can't start.
 * Nothing at all for anyone but the owner, or where the tutor can't answer (not here, or off): the same state the
 * tutor page reads, and the start route's own rule, so a button never leads to a refusal it could have known.
 * The state is read from settings and the signed-in reader only (no table or function), and anything short of
 * "ready" returns before a read. When ready, two reads decide the quiz, side by side: quiz_items (this owner's asked
 * keys) and chat_open_quiz(). Any failure, a missing table or function included, or no answer within DAY_OFFER_MS,
 * offers no quiz and never throws: this renders on the front door. The ask link needs no read and stays.
 */
import type { Reader } from "../auth";
import { askedKeys, openQuiz, TutorDbError, type QuizClient, type RpcClient } from "./db";
import { tutorPageState } from "./state";

type Env = Readonly<Record<string, string | undefined>>;

export type DayQuizOffer = { state: "offer" } | { state: "open"; thread: string };
export interface DayOffer {
  ask: string;
  quiz: DayQuizOffer | null;
}

/** How long a day page waits for the quiz reads before it renders without the quiz (planner 17:28Z 12-09). */
export const DAY_OFFER_MS = 800;

type Deps = { env: Env; reader: Reader | null; store: () => Promise<RpcClient & QuizClient>; capMs?: number };

/** Never rejects: on any unexpected error the day page shows nothing from the tutor. */
export async function dayOffer(deps: Deps, date: string, writtenShown: boolean): Promise<DayOffer | null> {
  try {
    return await decide(deps, date, writtenShown);
  } catch {
    console.warn(`[tutor] day ${date}: nothing offered (unexpected error)`);
    return null;
  }
}

async function decide(deps: Deps, date: string, writtenShown: boolean): Promise<DayOffer | null> {
  const r = deps.reader;
  if (!r) return null;
  const owner = r.kind === "user" && r.access === "owner" && !r.guest;
  if (tutorPageState(deps.env, { fixtures: r.kind === "fixtures", owner }) !== "ready") return null;
  const ask = `/tutor?day=${date}`;
  if (!writtenShown) return { ask, quiz: null };
  return { ask, quiz: await withinCap(quizOffer(deps.store, date), deps.capMs ?? DAY_OFFER_MS) };
}

async function quizOffer(store: () => Promise<RpcClient & QuizClient>, date: string): Promise<DayQuizOffer | null> {
  try {
    const db = await store();
    const [asked, open] = await Promise.all([askedKeys(db, "day"), openQuiz(db)]);
    if (asked.has(date) || !open.ok) return null;
    if (open.open) return open.thread ? { state: "open", thread: open.thread } : null;
    return { state: "offer" };
  } catch (e) {
    // The kind of failure only, never a row: a missing table or function before 1700, or anything else.
    console.warn(`[tutor] day ${date}: no quiz offered (${e instanceof TutorDbError ? e.message : "unexpected error"})`);
    return null;
  }
}

/** The answer, or null when it takes longer than ms; the late answer is dropped. */
async function withinCap<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}
