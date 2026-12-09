import "server-only";
/**
 * The quiz's two routes that make no model call: POST /tutor/api/quiz/start and POST /tutor/api/quiz/skip.
 *
 * Both take the turn route's guards (handle-turn.ts steps 1, 2 and 4): where, request shape, the owner. Start also
 * needs the tutor on, since a quiz it can't grade is no use; skip doesn't, so the owner can always unlock the chat.
 *
 * The picker (planner 16:08Z and 18:00Z 12-09), from the route's own reads only, never the body; first that applies:
 *   1. a view memory whose check-by date has come, oldest check-by first, that has never been quizzed, or whose
 *      latest quiz (by asked time) was graded or skipped at least VIEW_RECHECK_DAYS ago: the owner's own commitments,
 *      checked again about monthly while they keep them. Its key is viewKey(memory, today), so it is never one that
 *      already exists;
 *   2. the newest day whose written brief the page shows, not asked or skipped before.
 * Start with {day} skips the picker and asks that day, under the same rules, or refuses. A subject quiz_ask still
 * calls already_asked (a race) is logged and passed over once for the next. The question is a template from facts
 * only (facts.ts): 0 model calls.
 */
import { z } from "zod";
import { etToday } from "../et";
import type { Brief, BriefSummary } from "../types";
import { askedKeys, dueViews, gradedItems, quizAsk, quizSkip, TutorDbError, viewItems, type AskArgs, type QuizClient, type RpcClient, type ViewHistoryClient, type ViewItemRow } from "./db";
import { dayOut } from "./day-tools";
import { quizFacts, quizQuestion, quizTitle, viewFacts, viewQuestion, viewTitle } from "./facts";
import { noStoredCause } from "./grade";
import { checkOwner, checkRequest, readJsonBody, refusalResponse, siteOrigin, type OwnerClient } from "./guard";
import { isRealDate } from "./handle-turn";
import { modelConfigured } from "./model";
import { tutorPageState } from "./state";
import { parseViewKey, viewKey } from "./view-key";

type Env = Readonly<Record<string, string | undefined>>;
export type QuizRouteClient = RpcClient & QuizClient & ViewHistoryClient & OwnerClient;

export interface QuizDeps {
  env: Env;
  fixtures: boolean;
  supabase: () => Promise<QuizRouteClient>;
  /** The app's day list (newest first) and one day's brief, as the pages read them. */
  dayList: () => Promise<readonly BriefSummary[] | null>;
  brief: (date: string) => Promise<Brief | null>;
  now?: () => number;
  log?: (event: string) => void;
}

/** The picker reads at most this many days' briefs looking for one it can ask. */
export const DAY_READS_MAX = 12;
/** A kept view is asked again once its latest quiz, graded or skipped, is at least this many days old (New York). */
export const VIEW_RECHECK_DAYS = 30;

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const refuse = (status: number, reason: string) => json(status, { ok: false, reason });
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/** Steps 1, 2 and 4 of the turn route, and the parsed body. */
async function guarded<T>(req: Request, deps: QuizDeps, body: z.ZodType<T>): Promise<Response | { sb: QuizRouteClient; body: T }> {
  if (tutorPageState(deps.env, { fixtures: deps.fixtures, owner: true }) === "not_here") return refuse(404, "not_here");
  const shape = checkRequest(req, siteOrigin(deps.env));
  if (shape) return refusalResponse(shape);
  const read = await readJsonBody(req);
  if ("status" in read) return refusalResponse(read);
  const parsed = body.safeParse(read.body);
  if (!parsed.success) return refuse(400, "bad_body");
  const sb = await deps.supabase();
  const owner = await checkOwner(sb);
  if ("status" in owner) return refusalResponse(owner);
  return { sb, body: parsed.data };
}

/** A day the quiz may ask: its written brief is shown on the page, so there is a stored record to grade against. */
async function dayAsk(deps: QuizDeps, date: string): Promise<AskArgs | null> {
  const b = await deps.brief(date);
  if (!b) return null;
  const out = dayOut(b);
  if (out.written !== "shown") return null;
  const facts = quizFacts(b.data_pack);
  // Reasoning-only when the app records no cause for the day: there is then no mechanism or direction to grade against.
  return { kind: "day", key: date, date, question: quizQuestion(facts), title: quizTitle(date), reasoningOnly: noStoredCause(out), facts: { ...facts } };
}

/** The picker's candidates, in order, read lazily: a view first, then days, newest first. */
async function* candidates(sb: QuizRouteClient, deps: QuizDeps, today: string): AsyncGenerator<AskArgs> {
  // Due views come oldest check-by first, at most DUE_VIEWS_MAX of them; if every one read is still waiting out a
  // recent quiz, any past the cap aren't reached this time and the picker goes on to days.
  const views = await dueViews(sb, today);
  if (views.length) {
    // Each view's latest quiz, by asked time, whatever form its key takes; and every key, so none is offered twice.
    const history = await viewItems(sb);
    const keys = new Set(history.map((i) => i.subject_key));
    const latest = new Map<string, ViewItemRow>();
    for (const i of history) {
      const m = parseViewKey(i.subject_key).memoryId;
      const l = latest.get(m);
      if (!l || Date.parse(i.asked_at) > Date.parse(l.asked_at)) latest.set(m, i);
    }
    const old = (i: ViewItemRow) => dayNumber(today) - dayNumber(etToday(Date.parse(i.asked_at))) >= VIEW_RECHECK_DAYS;
    // Only an old, unskipped latest quiz needs its grade looked up.
    const graded = await gradedItems(sb, views.flatMap((v) => {
      const l = latest.get(v.id);
      return l && l.skipped_at === null && old(l) ? [l.id] : [];
    }));
    for (const v of views) {
      // Only once its check-by date has come, and never with none, so the question's "was" is always true (v6).
      if (!v.check_by || v.check_by > today) continue;
      const l = latest.get(v.id);
      if (l && !((l.skipped_at !== null || graded.has(l.id)) && old(l))) continue;
      const key = viewKey(v.id, today);
      if (keys.has(key)) continue;
      yield { kind: "view", key, date: today, question: viewQuestion(v), title: viewTitle(v), reasoningOnly: true, facts: viewFacts(v) };
    }
  }
  const askedDays = await askedKeys(sb, "day");
  const days = (await deps.dayList()) ?? [];
  let reads = 0;
  for (const d of days) {
    if (askedDays.has(d.date)) continue;
    if (++reads > DAY_READS_MAX) return;
    const a = await dayAsk(deps, d.date);
    if (a) yield a;
  }
}

const startBody = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();

export async function handleQuizStart(req: Request, deps: QuizDeps): Promise<Response> {
  const g = await guarded(req, deps, startBody);
  if (g instanceof Response) return g;
  const { sb, body } = g;
  if (tutorPageState(deps.env, { fixtures: false, owner: true }) === "off" || modelConfigured(deps.env).off) return refuse(503, "off");
  if (body.day !== undefined && !isRealDate(body.day)) return refuse(400, "bad_day");
  const today = etToday((deps.now ?? Date.now)());

  try {
    const ask = async (a: AskArgs): Promise<Response | "next"> => {
      const r = await quizAsk(sb, a);
      if (r.ok) return json(200, { ok: true, item: r.item, thread: r.thread });
      if (r.reason === "already_asked") return "next";
      return refuse(r.reason === "not_owner" ? 403 : 409, r.reason);
    };

    if (body.day !== undefined) {
      if ((await askedKeys(sb, "day")).has(body.day)) return refuse(409, "already_asked");
      const a = await dayAsk(deps, body.day);
      if (!a) return refuse(409, "not_quizzable");
      const r = await ask(a);
      return r === "next" ? refuse(409, "already_asked") : r;
    }

    // A subject quiz_ask still finds asked (a race with another tab) is passed over once, and logged.
    let passed = false;
    for await (const a of candidates(sb, deps, today)) {
      const r = await ask(a);
      if (r !== "next") return r;
      if (passed) return refuse(409, "already_asked");
      passed = true;
      deps.log?.(`quiz_already_asked:${a.kind}`);
    }
    return refuse(409, "none_left");
  } catch (e) {
    if (e instanceof TutorDbError) return refuse(503, "unread");
    throw e;
  }
}

const skipBody = z.object({ item: uuid }).strict();

export async function handleQuizSkip(req: Request, deps: QuizDeps): Promise<Response> {
  const g = await guarded(req, deps, skipBody);
  if (g instanceof Response) return g;
  try {
    const r = await quizSkip(g.sb, g.body.item);
    if (r.ok) return json(200, { ok: true });
    if (r.reason === "unknown_item") return refuse(404, r.reason);
    return refuse(r.reason === "not_owner" ? 403 : 409, r.reason);
  } catch (e) {
    if (e instanceof TutorDbError) return refuse(503, "unread");
    throw e;
  }
}
