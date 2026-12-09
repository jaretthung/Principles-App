import "server-only";
/**
 * What a day page offers the owner from the tutor, decided on the server (planner 17:18Z 12-09):
 *   ask   "Ask about this day": a new conversation about the day, at /tutor?day=<date>
 *   quiz  "Quiz me on this day": only when the day's written brief is shown (so there is a record to grade against)
 *         and the day hasn't been asked or skipped before. While another quiz is open, the page says so and links it
 *         instead, since a second can't start.
 * Nothing at all for anyone but the owner, or where the tutor can't answer (not here, or off): the same state the
 * tutor page reads, and the start route's own rule, so a button never leads to a refusal it could have known.
 * A failed read offers no quiz; the ask link doesn't depend on it.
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

export async function dayOffer(
  deps: { env: Env; reader: Reader | null; store: () => Promise<RpcClient & QuizClient> },
  date: string,
  writtenShown: boolean,
): Promise<DayOffer | null> {
  const r = deps.reader;
  if (!r) return null;
  const owner = r.kind === "user" && r.access === "owner" && !r.guest;
  if (tutorPageState(deps.env, { fixtures: r.kind === "fixtures", owner }) !== "ready") return null;
  const ask = `/tutor?day=${date}`;
  if (!writtenShown) return { ask, quiz: null };
  try {
    const db = await deps.store();
    const [asked, open] = await Promise.all([askedKeys(db, "day"), openQuiz(db)]);
    if (asked.has(date) || !open.ok) return { ask, quiz: null };
    if (open.open) return { ask, quiz: open.thread ? { state: "open", thread: open.thread } : null };
    return { ask, quiz: { state: "offer" } };
  } catch (e) {
    if (e instanceof TutorDbError) return { ask, quiz: null };
    throw e;
  }
}
