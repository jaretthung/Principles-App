import "server-only";

// The checks every tutor route makes before it reads a body or asks who is signed in, in this order:
//   POST only (405, with Allow: POST), JSON only (415), and the browser's Origin must be this site's own
//   origin, from SITE_URL on the server (403). Then: signed in (401), and the owner (403).
// Nothing here reads the request's Host or forwarded headers, which a request can set to anything.

type Env = Readonly<Record<string, string | undefined>>;

export type Refusal = { readonly status: 400 | 401 | 403 | 405 | 413 | 415; readonly reason: string };

/** The largest body a tutor route reads: an 8,000-character question is at most 32 KB of UTF-8, plus its JSON. */
export const MAX_BODY_BYTES = 64 * 1024;

/** This site's origin from SITE_URL: https, or http on this machine for development. Null when it can't be read. */
export function siteOrigin(env: Env = process.env): string | null {
  const raw = env.SITE_URL?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
  if (u.username || u.password) return null;
  return u.origin;
}

/** The request-shape checks, before any body is read. Null when the request may go on. */
export function checkRequest(req: { method: string; headers: Headers }, origin: string | null): Refusal | null {
  if (req.method !== "POST") return { status: 405, reason: "method" };
  const type = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return { status: 415, reason: "content_type" };
  if (origin == null) return { status: 403, reason: "no_site_origin" };
  if (req.headers.get("origin") !== origin) return { status: 403, reason: "origin" };
  return null;
}

/**
 * The body as JSON, reading at most MAX_BODY_BYTES (413 past that, before any parsing; a declared content-length
 * over the cap is refused without reading), or 400 when it isn't a JSON object.
 */
export async function readJsonBody(req: { headers: Headers; body: ReadableStream<Uint8Array> | null }, max = MAX_BODY_BYTES):
  Promise<{ body: Record<string, unknown> } | Refusal> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return { status: 413, reason: "too_large" };
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return { status: 413, reason: "too_large" };
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { status: 400, reason: "bad_json" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { status: 400, reason: "bad_json" };
  return { body: parsed as Record<string, unknown> };
}

/** The part of a Supabase client the owner check uses. */
export interface OwnerClient {
  auth: { getUser(): Promise<{ data: { user: { id: string; is_anonymous?: boolean } | null }; error: unknown }> };
  rpc(fn: "my_access"): PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * Signed in, verified with the Auth server (getUser, not the cookie's claims alone), not anonymous, and the owner
 * by my_access(). The user's id, or the refusal.
 */
export async function checkOwner(db: OwnerClient): Promise<{ userId: string } | Refusal> {
  let user: { id: string; is_anonymous?: boolean } | null = null;
  try {
    const { data, error } = await db.auth.getUser();
    user = error ? null : data.user;
  } catch {
    user = null;
  }
  if (!user || user.is_anonymous === true) return { status: 401, reason: "signed_out" };
  let access: unknown = null;
  try {
    const { data, error } = await db.rpc("my_access");
    access = error ? null : data;
  } catch {
    access = null;
  }
  return access === "owner" ? { userId: user.id } : { status: 403, reason: "not_owner" };
}

/** A refusal as the route answers it: JSON, never cached, and Allow on a 405. */
export function refusalResponse(r: Refusal): Response {
  const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
  if (r.status === 405) headers.allow = "POST";
  return new Response(JSON.stringify({ ok: false, reason: r.reason }), { status: r.status, headers });
}
