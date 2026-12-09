import "server-only";
/**
 * The owner's two one-way changes, with no model call: POST /tutor/api/memory/retire {memory} (Undo on a save card,
 * Retire on the memory page) and POST /tutor/api/thread/archive {thread}. The turn route's guards first: where,
 * request shape, the owner. Neither needs the tutor on, so the owner can always tidy up.
 *
 * Replies: 200 {ok:true, changed} where changed is false when 0 rows changed (done already, or not the owner's): the
 * page refreshes and says nothing. 503 unread when the write failed.
 */
import { z } from "zod";
import { archiveThread, retireMemory, TutorDbError, type ManageClient } from "./db";
import { checkOwner, checkRequest, readJsonBody, refusalResponse, siteOrigin, type OwnerClient } from "./guard";
import { tutorPageState } from "./state";

type Env = Readonly<Record<string, string | undefined>>;
export type ManageRouteClient = ManageClient & OwnerClient;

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

async function handle<K extends string>(req: Request, deps: ManageDeps, key: K, write: (sb: ManageRouteClient, id: string) => Promise<boolean>): Promise<Response> {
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
    return json(200, { ok: true, changed: await write(sb, (parsed.data as Record<K, string>)[key]) });
  } catch (e) {
    if (e instanceof TutorDbError) return refuse(503, "unread");
    throw e;
  }
}

export const handleRetire = (req: Request, deps: ManageDeps) => handle(req, deps, "memory", (sb, id) => retireMemory(sb, id));

export const handleArchive = (req: Request, deps: ManageDeps) =>
  handle(req, deps, "thread", (sb, id) => archiveThread(sb, id, new Date((deps.now ?? Date.now)()).toISOString()));
