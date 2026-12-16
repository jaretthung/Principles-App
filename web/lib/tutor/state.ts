import "server-only";
import { siteOrigin } from "./guard";
import { KEY_VARIABLE, modelConfigured } from "./model";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * What /tutor shows, decided on the server before anything is read:
 *   not_here   a Vercel preview or development deployment, no usable SITE_URL, or the fixtures copy: the routes would
 *              refuse every request here (403), so nothing is offered and nothing can be spent
 *   not_owner  a signed-in invited reader: the tutor is the owner's alone
 *   off        no key, CHAT=off, or a model this app has no price for
 *   ready      the owner, on the production site, with the tutor on
 * Checked in that order, so a preview (which has no key either) says it isn't available here, never that it's off.
 */
export type TutorPageState = "not_here" | "not_owner" | "off" | "ready";

export function tutorPageState(env: Env, who: { fixtures: boolean; owner: boolean }): TutorPageState {
  const vercel = env.VERCEL_ENV?.trim();
  if (who.fixtures || (vercel && vercel !== "production") || siteOrigin(env) == null) return "not_here";
  if (!who.owner) return "not_owner";
  if (env.CHAT?.trim().toLowerCase() === "off" || modelConfigured(env).off) return "off";
  return "ready";
}

/** The one line each state other than ready shows. */
export const TUTOR_LINES: Record<Exclude<TutorPageState, "ready">, string> = {
  not_here: "The tutor isn’t available here.",
  not_owner: "The tutor is only for the account owner.",
  off: "The tutor is off.",
};

/**
 * Why the tutor is off, for the owner's line only (the state stays "off": the routes refuse on it). CHAT=off is
 * checked first, as in tutorPageState, so a tutor switched off on purpose says so even with no key.
 */
export type TutorOffReason = "switched_off" | "no_key" | "other";
export function tutorOffReason(env: Env): TutorOffReason {
  if (env.CHAT?.trim().toLowerCase() === "off") return "switched_off";
  const m = modelConfigured(env);
  return m.off && m.reason === "no_key" ? "no_key" : "other";
}

/**
 * What the owner reads when the tutor is off: what to do, from the page itself. The variable's name is in the
 * repository already; no line includes or hints at its value. "other" (a test-only fake address that isn't usable)
 * keeps the plain line.
 */
export const TUTOR_OFF_LINES: Record<TutorOffReason, string> = {
  no_key: `The tutor isn’t set up yet. This site has no API key for it. Add ${KEY_VARIABLE} in the hosting settings (Production only), then redeploy.`,
  switched_off: "The tutor is switched off on this site.",
  other: TUTOR_LINES.off,
};

/** The one line a state other than ready shows: an off tutor says why. Only the owner's state is ever "off". */
export function tutorLine(state: Exclude<TutorPageState, "ready">, env: Env): string {
  return state === "off" ? TUTOR_OFF_LINES[tutorOffReason(env)] : TUTOR_LINES[state];
}
