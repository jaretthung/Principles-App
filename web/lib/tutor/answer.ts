import "server-only";
/**
 * POST /tutor/api/quiz/answer {thread, answer, confidence} and POST /tutor/api/quiz/grade {thread} (planner 18:00Z
 * 12-09, plan B as approved).
 *
 * Answer, each step refusing before the next can store or spend:
 *   1. the turn route's steps 1–5: where, request shape, the body, the owner, the tutor on (handle-turn.ts)
 *   2. the thread's quiz (readQuiz): none → 404; the thread archived → 409; the quiz must be open (409 with its state)
 *   3. what the grade judges against (grade-basis.ts, which the page reads the same way). Nothing to judge against
 *      (a day with no brief, a full-grade day whose record has since lost its cause, a view whose stored facts aren't
 *      a view's) is 409 record_changed, and nothing is stored or asked.
 *   4. the exact grade request's tokens counted, then the size and call ceilings (gateRequest); neither stores
 *   5. quiz_answer: the answer is stored
 *   6. chat_reserve(thread, estimate, 'grade', item). Refused → the answer stays stored and the page offers Grade it
 *   7. one streamed request (no tools, effort medium, adaptive thinking, structured output), settled by request.ts
 *   8. the reply checked against the item's grade shape (storedGrade); then quiz_grade, with keepable worked out here
 *   9. 200 {ok:true, graded}: the page reads the quiz again and shows the grade, or why there isn't one.
 *
 * Grade is the retry: steps 1–4 and 6–9 for a quiz already answered, with the stored answer, and no quiz_answer.
 *
 * Two grades of one answer can race (two tabs): both may reach the model, and quiz_grade stores one. already_graded
 * is then a success: the stored grade is the one shown. So is a reserve refused because the other request's grade is
 * already stored (not_gradable, with the grade there when read again).
 */
import { z } from "zod";
import type { Brief } from "../types";
import {
  quizAnswer,
  quizGrade,
  readQuiz,
  readThread,
  tutorDb,
  TutorDbError,
  type QuizClient,
  type QuizRead,
  type RpcClient,
  type TableClient,
} from "./db";
import { gradeBasis } from "./grade-basis";
import {
  GRADE_DAY_REASONING_SYSTEM,
  GRADE_SYSTEM,
  GRADE_VIEW_SYSTEM,
  gradeMessage,
  gradeSchemaFor,
  storedGrade,
  viewGradeMessage,
} from "./grade";
import { checkOwner, checkRequest, readJsonBody, refusalResponse, siteOrigin, type OwnerClient } from "./guard";
import { lessonKeepable } from "./keepable";
import { apiStatus, jsonFormat, keyRefusedStatus, type ApiTextBlock, type TutorModel, type TutorOff } from "./model";
import { sendAndSettle } from "./request";
import { gateRequest, LIMITS } from "./spend";
import { tutorPageState } from "./state";

type Env = Readonly<Record<string, string | undefined>>;
export type AnswerRouteClient = RpcClient & QuizClient & TableClient & OwnerClient;

export interface AnswerDeps {
  env: Env;
  fixtures: boolean;
  supabase: () => Promise<AnswerRouteClient>;
  model: () => TutorModel | TutorOff;
  /** One day's brief, as the day page reads it. */
  brief: (date: string) => Promise<Brief | null>;
  now?: () => number;
  /** One word for the server log: never content, never a key. */
  log?: (event: string) => void;
}

export const ANSWER_MAX_CHARS = 4_000;
/** The grade request's effort: more than a chat reply's, since the marks are stored and shown back. */
export const GRADE_EFFORT = "medium" as const;

/** Why a stored answer has no grade yet; the page words each, and offers Grade it again. */
export type NotGraded =
  | { reason: "day_cap" | "month_cap" | "month_guard"; resetsAt: string | null }
  /**
   * chat_reserve refused the estimate as over the per-request ceiling (the database's own check of call_max_usd, the
   * same one the route made before it): trying again can't help, so the page offers no Grade it.
   */
  | { reason: "over_call_max" }
  /** A reserve refusal this code doesn't know, or quiz_grade refusing the grade. */
  | { reason: "cant_grade" }
  /** The request never reached the model; nothing is held. */
  | { reason: "unavailable" }
  /** The API refused the key (401 or 403); nothing is held, and trying again can't help. */
  | { reason: "key_refused" }
  /** It may have reached the model: up to heldUsd is held against today's limit. */
  | { reason: "failed"; heldUsd: number }
  /** The reply wasn't a grade of the item's shape (or was cut short). */
  | { reason: "bad_grade" }
  /** The model declined to grade. */
  | { reason: "declined" }
  | { reason: "store_failed" };
export type GradeOutcome = { graded: true } | ({ graded: false } & NotGraded);

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const refuse = (status: number, reason: string, extra: Record<string, unknown> = {}) => json(status, { ok: false, reason, ...extra });
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const answerBody = z.object({ thread: uuid, answer: z.string(), confidence: z.number().int().min(0).max(100) }).strict();
const gradeBody = z.object({ thread: uuid }).strict();

/** The outcome as the reply carries it. */
function outcomeBody(o: GradeOutcome): Record<string, unknown> {
  if (o.graded) return { ok: true, graded: true };
  const extra: Record<string, unknown> = {};
  if ("resetsAt" in o) extra.resets_at = o.resetsAt;
  if ("heldUsd" in o) extra.held_usd = o.heldUsd;
  return { ok: true, graded: false, reason: o.reason, ...extra };
}

type Ready = { sb: AnswerRouteClient; model: TutorModel; callMaxUsd: number; quiz: QuizRead };

/** Steps 1–2: guards, owner, the tutor on, and the thread's quiz, not archived. */
async function ready<T extends { thread: string }>(
  req: Request,
  deps: AnswerDeps,
  shape: z.ZodType<T>,
): Promise<Response | (Ready & { body: T })> {
  if (tutorPageState(deps.env, { fixtures: deps.fixtures, owner: true }) === "not_here") return refuse(404, "not_here");
  const bad = checkRequest(req, siteOrigin(deps.env));
  if (bad) return refusalResponse(bad);
  const read = await readJsonBody(req);
  if ("status" in read) return refusalResponse(read);
  const parsed = shape.safeParse(read.body);
  if (!parsed.success) return refuse(400, "bad_body");
  const sb = await deps.supabase();
  const owner = await checkOwner(sb);
  if ("status" in owner) return refusalResponse(owner);
  if (tutorPageState(deps.env, { fixtures: false, owner: true }) === "off") return refuse(503, "off");
  const model = deps.model();
  if (model.off) return refuse(503, "off");
  const limits = await tutorDb(sb).limits();
  if (!limits.ok) return refuse(503, "off");
  if (limits.model !== model.model) {
    deps.log?.("model_mismatch");
    return refuse(503, "off");
  }
  const quiz = await readQuiz(sb, parsed.data.thread);
  if (!quiz) return refuse(404, "unknown_quiz");
  const t = await readThread(sb, parsed.data.thread);
  if (!t) return refuse(404, "unknown_quiz");
  if (t.thread.archived_at !== null) return refuse(409, "archived");
  return { sb, model, callMaxUsd: limits.call_max_usd, quiz, body: parsed.data };
}

/** The grade request for an item and an answer, or null when the record it would judge against has changed. */
async function gradeRequest(
  deps: AnswerDeps,
  model: TutorModel,
  quiz: QuizRead,
  answer: string,
  confidence: number,
) {
  const { item } = quiz;
  const basis = await gradeBasis(item, deps.brief);
  if (!basis) return null;
  const system = basis.kind === "view" ? GRADE_VIEW_SYSTEM : item.reasoning_only ? GRADE_DAY_REASONING_SYSTEM : GRADE_SYSTEM;
  const message =
    basis.kind === "view"
      ? viewGradeMessage({ facts: basis.facts, answer, confidence })
      : gradeMessage({ question: item.question, day: basis.day, answer, confidence });
  return {
    model: model.model,
    max_tokens: LIMITS.maxTokens,
    system,
    thinking: { type: "adaptive" as const },
    output_config: { effort: GRADE_EFFORT, format: jsonFormat(gradeSchemaFor(item.reasoning_only)) },
    messages: [{ role: "user" as const, content: message }],
  };
}
type GradeParams = NonNullable<Awaited<ReturnType<typeof gradeRequest>>>;

/** Step 4: the request's tokens counted, then the ceilings. A Response when the request can't be made. */
async function gate(r: Ready, params: GradeParams, log: (e: string) => void): Promise<Response | { estimateUsd: number }> {
  let inputTokens: number;
  try {
    const { model, system, thinking, output_config, messages } = params;
    inputTokens = (await r.model.client.messages.countTokens({ model, system, thinking, output_config, messages })).input_tokens;
  } catch (e) {
    log("count_failed");
    const status = apiStatus(e);
    if (status !== null) log(`api_status:${status}`);
    const refused = keyRefusedStatus(e);
    if (refused !== null) {
      log(`model_refused:${refused}`);
      return refuse(503, "key_refused");
    }
    return refuse(503, "unavailable");
  }
  const g = gateRequest(inputTokens, r.callMaxUsd, r.model.price, LIMITS.maxTokens);
  if (!g.ok) return g.reason === "conversation_full" ? refuse(409, "conversation_full") : refuse(409, "over_call_max", { estimate_usd: g.estimateUsd });
  return { estimateUsd: g.estimateUsd };
}

/** Whether this answer has a grade now, read again after a refusal. A read that fails counts as no, logged. */
async function gradedSince(sb: Ready["sb"], thread: string, answerId: string, log: (e: string) => void): Promise<boolean> {
  try {
    const q = await readQuiz(sb, thread);
    return q?.state === "graded" && q.grade?.answer_id === answerId;
  } catch {
    log("reread_failed");
    return false;
  }
}

/** Steps 6–8: reserve, the one request, the grade stored. Never throws for a store error: it is an outcome. */
async function grade(
  r: Ready,
  params: GradeParams,
  estimateUsd: number,
  answerId: string,
  startedAt: number,
  now: () => number,
  log: (e: string) => void,
): Promise<GradeOutcome> {
  const db = tutorDb(r.sb);
  const item = r.quiz.item;
  let reservation: string;
  try {
    const res = await db.reserve(item.thread_id, estimateUsd, "grade", item.id);
    if (!res.ok) {
      if (res.reason === "day_cap" || res.reason === "month_cap" || res.reason === "month_guard") {
        return { graded: false, reason: res.reason, resetsAt: res.resetsAt };
      }
      if (res.reason === "over_call_max") return { graded: false, reason: "over_call_max" };
      // chat_reserve also refuses an answer that already has a grade. A second request whose reserve comes after the
      // first one stored its grade lands here: that is the same success as quiz_grade's already_graded.
      if (res.reason === "not_gradable" && (await gradedSince(r.sb, item.thread_id, answerId, log))) {
        log("reserve_refused:already_graded");
        return { graded: true };
      }
      log(`reserve_refused:${res.reason}`);
      return { graded: false, reason: "cant_grade" };
    }
    reservation = res.reservation;
  } catch {
    log("reserve_failed");
    return { graded: false, reason: "store_failed" };
  }

  const sent = await sendAndSettle({
    db,
    client: r.model.client,
    price: r.model.price,
    params,
    reservation,
    estimateUsd,
    remainingMs: startedAt + LIMITS.deadlineMs - now(),
    round: 1,
    log,
  });
  if (sent.kind === "failed") return { graded: false, reason: "failed", heldUsd: sent.heldUsd };
  if (sent.kind !== "reply") return { graded: false, reason: sent.kind };
  const final = sent.final;
  if (final.stop_reason === "refusal") return { graded: false, reason: "declined" };
  if (final.stop_reason !== "end_turn") {
    log(`grade_stop:${String(final.stop_reason).slice(0, 24)}`);
    return { graded: false, reason: "bad_grade" };
  }

  const text = final.content
    .filter((b): b is ApiTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const g = storedGrade(raw, item.reasoning_only);
  if (!g) {
    log("grade_shape");
    return { graded: false, reason: "bad_grade" };
  }

  // The reply is paid for and settled: nothing in working out keepable may lose it. A check that throws (anything it
  // doesn't expect) stores the grade with its lesson not keepable, logged once by the error's name.
  let keepable = false;
  try {
    keepable = lessonKeepable(g.lesson);
  } catch (e) {
    log(`keepable_failed:${(e instanceof Error ? e.name : typeof e).slice(0, 24)}`);
  }

  try {
    const s = await quizGrade(r.sb, {
      answer: answerId,
      marks: { mechanism: g.mechanism, direction: g.direction, evidence: g.evidence, alternative: g.alternative, calibration: g.calibration },
      reasons: g.reasons,
      lesson: g.lesson,
      keepable,
      model: final.model,
    });
    if (s.ok) {
      if (s.lesson_dropped) log("lesson_dropped");
      for (const k of s.reasons_dropped) log(`reason_dropped:${k}`);
      return { graded: true };
    }
    // Another request graded this answer first: its grade is the one stored and shown.
    if (s.reason === "already_graded") return { graded: true };
    log(`grade_refused:${s.reason}`);
    return { graded: false, reason: "cant_grade" };
  } catch {
    log("grade_failed");
    return { graded: false, reason: "store_failed" };
  }
}

export async function handleQuizAnswer(req: Request, deps: AnswerDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const startedAt = now();
  try {
    const r = await ready(req, deps, answerBody);
    if (r instanceof Response) return r;
    const answer = r.body.answer.trim();
    if (answer.length === 0 || [...answer].length > ANSWER_MAX_CHARS) return refuse(400, "bad_answer");
    if (r.quiz.state !== "open") return refuse(409, r.quiz.state === "answered" ? "already_answered" : r.quiz.state === "graded" ? "already_graded" : "skipped");

    const params = await gradeRequest(deps, r.model, r.quiz, answer, r.body.confidence);
    if (!params) return refuse(409, "record_changed");
    const g = await gate(r, params, log);
    if (g instanceof Response) return g;

    const a = await quizAnswer(r.sb, r.quiz.item.id, answer, r.body.confidence);
    if (!a.ok) {
      if (a.reason === "unknown_item") return refuse(404, a.reason);
      if (a.reason === "bad_args") return refuse(400, "bad_answer");
      return refuse(a.reason === "not_owner" ? 403 : 409, a.reason);
    }
    return json(200, outcomeBody(await grade(r, params, g.estimateUsd, a.answer, startedAt, now, log)));
  } catch (e) {
    if (e instanceof TutorDbError) {
      log(`db:${e.fn}`);
      return refuse(502, "store_failed");
    }
    throw e;
  }
}

export async function handleQuizGrade(req: Request, deps: AnswerDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const startedAt = now();
  try {
    const r = await ready(req, deps, gradeBody);
    if (r instanceof Response) return r;
    if (r.quiz.state === "graded") return json(200, outcomeBody({ graded: true }));
    if (r.quiz.state !== "answered" || !r.quiz.answer) return refuse(409, r.quiz.state === "skipped" ? "skipped" : "not_answered");
    const { answer } = r.quiz;

    const params = await gradeRequest(deps, r.model, r.quiz, answer.answer, answer.confidence);
    if (!params) return refuse(409, "record_changed");
    const g = await gate(r, params, log);
    if (g instanceof Response) return g;
    return json(200, outcomeBody(await grade(r, params, g.estimateUsd, answer.id, startedAt, now, log)));
  } catch (e) {
    if (e instanceof TutorDbError) {
      log(`db:${e.fn}`);
      return refuse(502, "store_failed");
    }
    throw e;
  }
}
