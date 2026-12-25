import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { SONNET_5_5, type ModelPrice } from "./spend";

/** The SDK's types the turn loop needs, re-exported so no other module imports the SDK. */
export type TutorClient = Anthropic;
export type ApiTool = Anthropic.Messages.Tool;
export type ApiReply = Anthropic.Messages.Message;
export type ApiBlock = Anthropic.Messages.ContentBlock;
export type ApiTextBlock = Anthropic.Messages.TextBlock;
export type ApiToolUseBlock = Anthropic.Messages.ToolUseBlock;
export type ApiToolResult = Anthropic.Messages.ToolResultBlockParam;
export type ApiMessageParam = Anthropic.Messages.MessageParam;
export type ApiJsonFormat = Anthropic.Messages.JSONOutputFormat;
export type ApiStreamParams = Anthropic.Messages.MessageStreamParams;

/**
 * A structured-output format for a zod schema, as output_config.format takes it: the SDK's own schema conversion
 * (helpers/zod, which drops what the API can't enforce, such as numeric bounds), WITHOUT the helper's parse function.
 * With parse attached, the SDK's stream parses the reply itself at message_stop (lib/parser.js, maybeParseMessage) and
 * throws on a reply that isn't the schema's JSON, so a request the model finished would read as a failure and its
 * reservation would never be settled. Without it the reply's text comes back as text, the request is settled like
 * any other, and the caller checks the text against its own schema (grade.ts storedGrade).
 */
export function jsonFormat(schema: z.ZodType): ApiJsonFormat {
  const f = zodOutputFormat(schema);
  return { type: f.type, schema: f.schema };
}

/**
 * The statuses that prove a request never reached the model (reviewer, 15:29Z 12-09): only these, and only when the
 * API answered with one before any stream event, release a reservation. Every other status (500, 502, 503, 504, an
 * unknown one) and every error with no status (a timeout, a lost connection, an error event inside the stream) is
 * held: a hold costs at most one estimate of today's cap; a wrong release breaks the cap.
 */
export const RELEASE_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404, 408, 413, 429, 529]);

/** The HTTP status of an API error, or null when there is none (then it is never a release). */
export function apiStatus(e: unknown): number | null {
  return e instanceof Anthropic.APIError && typeof e.status === "number" ? e.status : null;
}

/**
 * The statuses with which the API refuses the key itself (a wrong, revoked or unpermitted key): 401 and 403. Trying
 * again can't help, so the owner is told to check the key, never to wait. Both are on RELEASE_STATUSES too.
 */
export function keyRefusedStatus(e: unknown): 401 | 403 | null {
  const status = apiStatus(e);
  return status === 401 || status === 403 ? status : null;
}

/**
 * What a failed request does to its reservation: "released" only for an API error with a status on the list, raised
 * before any stream event; "held" for everything else. Pure, so each case is tested directly.
 */
export function failureOutcome(e: unknown, streamStarted: boolean): "released" | "held" {
  const status = apiStatus(e);
  return status !== null && !streamStarted && RELEASE_STATUSES.has(status) ? "released" : "held";
}

// The only module that reads the tutor's API key, and the only one that makes
// an Anthropic client. Every option the SDK would otherwise take from the
// environment is passed here, so a stray variable on the server changes nothing
// (SDK 1.18.0, client.js):
//   L104  baseURL defaults to ANTHROPIC_BASE_URL       -> passed explicitly
//   L128  with a credential passed in code, ANTHROPIC_API_KEY and
//         ANTHROPIC_AUTH_TOKEN are not read, and the profile and
//         credential-file chain (L230) is never started  -> apiKey passed
//   L156  an explicit baseURL is never replaced by a profile's base_url
//   L161  ANTHROPIC_LOG sets the log level             -> logLevel "off"
//   L170  maxRetries defaults to 2                     -> 0: one request, no retry
//   L178  ANTHROPIC_CUSTOM_HEADERS is read whatever the options, and merged
//         after the auth headers (L1045-1046), so it could replace the key
//         -> outbound headers are rebuilt from an allowlist below
//   L469-474  the SDK sends the key as "Authorization: Bearer <key>"; the
//         guard sends exactly that, with this module's key, and no x-api-key
//   internal/tracing.js L96-103: ANTHROPIC_OPEN_TELEMETRY*  -> openTelemetry false
// The SDK's own default (L144) and this file's API_BASE are the same host.

export const API_BASE = "https://api.anthropic.com";
/** The API version the pinned SDK sends (client.js L1043); a unit test checks they match. */
export const ANTHROPIC_VERSION = "2026-10-21";
/** How long the SDK waits for a response to start; the route's own deadline is shorter in practice. */
export const CLIENT_TIMEOUT_MS = 50_000;

export type TutorModel = {
  readonly off: false;
  readonly client: Anthropic;
  readonly model: string;
  readonly price: ModelPrice;
};
export type TutorOff = { readonly off: true; readonly reason: "no_key" | "bad_fake_url" };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Where requests go. Always the API, except in a local test run: TUTOR_FAKE_URL
 * set, VERCEL unset, and the URL a plain http address on this machine.
 */
export function apiBase(env: Env): string | null {
  const fake = env.TUTOR_FAKE_URL;
  if (!fake || env.VERCEL) return API_BASE;
  let u: URL;
  try {
    u = new URL(fake);
  } catch {
    return null;
  }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "http:" || !loopback || u.username || u.password || u.pathname !== "/" || u.search || u.hash) {
    return null;
  }
  return u.origin;
}

/** The user agent every tutor request carries, set here so no environment variable can change it. */
export const USER_AGENT = "principles-app-tutor";

/**
 * Rebuilds a request's headers from nothing: accept, anthropic-version, the key
 * (as the SDK sends it), user-agent and, with a body, content-type are set here,
 * and nothing the SDK or the environment put there passes (fetch computes
 * content-length from the body). So ANTHROPIC_CUSTOM_HEADERS, an x-api-key or a
 * cookie never reaches the wire. An anthropic-beta header is refused, loudly: the tutor uses no beta,
 * so one means a feature was asked for that this guard doesn't know.
 * A request for any other origin (compared as parsed URL origins, never as
 * strings) is refused before it leaves, and redirects are an error, so a 3xx
 * can't carry the key elsewhere. Everything else in `init` (method, body,
 * signal, duplex) passes unchanged.
 */
export function guardedFetch(key: string, base: string, inner: typeof fetch = fetch): typeof fetch {
  const origin = new URL(base).origin;
  return async (input, init) => {
    if (input instanceof Request) throw new Error("tutor: unexpected request shape");
    const url = new URL(String(input));
    if (url.origin !== origin) throw new Error("tutor: request to an unexpected host");
    const given = new Headers(init?.headers);
    if (given.has("anthropic-beta")) throw new Error("tutor: a beta header was asked for; the tutor uses none");
    const out = new Headers();
    out.set("accept", "application/json");
    out.set("anthropic-version", ANTHROPIC_VERSION);
    out.set("authorization", `Bearer ${key}`);
    out.set("user-agent", USER_AGENT);
    if (init?.body != null) out.set("content-type", "application/json");
    return inner(url.toString(), { ...init, headers: out, redirect: "error" });
  };
}

/**
 * The key variable's name, for the owner's "not set up yet" line (lib/tutor/state.ts). Only its name leaves this
 * file, which stays the one place that names it and the one place that reads its value.
 */
export const KEY_VARIABLE = "ANTHROPIC_API_KEY";

/** Whether a model call could be made here, without making a client: the key is set and the base is good. */
export function modelConfigured(env: Env = process.env): { off: false } | TutorOff {
  if (!env[KEY_VARIABLE]) return { off: true, reason: "no_key" };
  if (apiBase(env) == null) return { off: true, reason: "bad_fake_url" };
  return { off: false };
}

/** The tutor's model, or why the tutor is off. Takes the environment so tests can pass one. */
export function tutorModel(env: Env = process.env, inner: typeof fetch = fetch): TutorModel | TutorOff {
  const ready = modelConfigured(env);
  if (ready.off) return ready;
  const key = env[KEY_VARIABLE] as string;
  const base = apiBase(env) as string;
  const client = new Anthropic({
    apiKey: key,
    baseURL: base,
    maxRetries: 0,
    timeout: CLIENT_TIMEOUT_MS,
    logLevel: "off",
    openTelemetry: false,
    webhookKey: null,
    fetch: guardedFetch(key, base, inner),
  });
  return { off: false, client, model: SONNET_5_5.model, price: SONNET_5_5 };
}
