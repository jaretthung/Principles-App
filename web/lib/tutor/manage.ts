import "server-only";
/**
 * The owner's two one-way changes, with no model call: POST /tutor/api/memory/retire {memory} (Undo on a save card,
 * Retire on the memory page) and POST /tutor/api/thread/archive {thread}. The turn route's guards first: where,
 * request shape, the owner. Neither needs the tutor on, so the owner can always tidy up.
 *
 * Archive refuses a conversation whose quiz is open or answered but not graded (409 quiz_unfinished, reviewer s1):
 * an open quiz closes chat everywhere, and its answer or grade still needs the thread.
 *
 * The trigger's own refusal (the quiz changed between the check and the write) is the same 409 quiz_unfinished.
 *
 * Replies: 200 {ok:true, changed} where changed is false when 0 rows changed (done already, or not the owner's): the
 * page refreshes and says nothing. 503 unread when the write failed.
 */
import { z } from "zod";
import { archiveThread, keepLesson, readQuiz, retireMemory, TutorDbError, type ManageClient, type QuizClient, type RpcClient } from "./db";
import { checkOwner, checkRequest, readJsonBody, refusalResponse, siteOrigin, type OwnerClient } from "./guard";
import { tutorPageState } from "./state";

type Env = Readonly<Record<string, string | undefined>>;
export type ManageRouteClient = ManageClient & QuizClient & RpcClient & OwnerClient;

export interface ManageDeps {
  env: Env;
  fixtures: boolean;
  supabase: () => Promise<ManageRouteClient>;
  now?: () => number;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const refuse = (status: number, reason: string) => json(status, { ok: false, reason });
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

async function handle<K extends string>(
  req: Request,
  deps: ManageDeps,
  key: K,
  write: (sb: ManageRouteClient, id: string) => Promise<boolean | Response>,
): Promise<Response> {
  if (tutorPageState(deps.env, { fixtures: deps.fixtures, owner: true }) === "not_here") return refuse(404, "not_here");
  const shape = checkRequest(req, siteOrigin(deps.env));
  if (shape) return refusalResponse(shape);
  const read = await readJsonBody(req);
  if ("status" in read) return refusalResponse(read);
  const parsed = z.object({ [key]: uuid } as Record<K, typeof uuid>).strict().safeParse(read.body);
  if (!parsed.success) return refuse(400, "bad_body");
  const sb = await deps.supabase();
  const owner = await checkOwner(sb);
  if ("status" in owner) return refusalResponse(owner);
  try {
    const changed = await write(sb, (parsed.data as Record<K, string>)[key]);
    return changed instanceof Response ? changed : json(200, { ok: true, changed });
  } catch (e) {
    if (e instanceof TutorDbError) return refuse(503, "unread");
    throw e;
  }
}

export const handleRetire = (req: Request, deps: ManageDeps) => handle(req, deps, "memory", (sb, id) => retireMemory(sb, id));

export const handleArchive = (req: Request, deps: ManageDeps) =>
  handle(req, deps, "thread", async (sb, id) => {
    const quiz = await readQuiz(sb, id);
    if (quiz && (quiz.state === "open" || quiz.state === "answered")) return refuse(409, "quiz_unfinished");
    const done = await archiveThread(sb, id, new Date((deps.now ?? Date.now)()).toISOString());
    return done === "quiz_unfinished" ? refuse(409, "quiz_unfinished") : done;
  });

/**
 * POST /tutor/api/quiz/keep {grade}: keeps a graded quiz's lesson as a memory (chat_keep_lesson). The page shows Keep
 * it only when the grade's lesson_keepable is true; the function checks again. Kept already (another tab, a double
 * click) is a success: the lesson is kept either way.
 */
export const handleKeep = (req: Request, deps: ManageDeps) =>
  handle(req, deps, "grade", async (sb, id) => {
    const r = await keepLesson(sb, id);
    if (r.ok || r.reason === "already_kept") return json(200, { ok: true, kept: true });
    if (r.reason === "unknown_grade") return refuse(404, r.reason);
    return refuse(r.reason === "not_owner" ? 403 : 409, r.reason);
  });
