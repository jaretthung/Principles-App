import "server-only";
import { siteOrigin } from "./guard";
import { modelConfigured } from "./model";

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
