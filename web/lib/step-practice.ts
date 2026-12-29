import "server-only";
/**
 * "Name the usual moves": the reader says which way a result like this usually pushes each market, and only then sees
 * the usual direction and the day's move beside it. Everything it is set against is already in the pack, and is read
 * by the event panel's own function (lib/events.ts readEvent), so an accepted consensus that turns the steps, the size
 * guard and held-back prices read the same on both pages. No model, nothing stored.
 *
 * The steps are a list of markets, each with its own usual direction: code judges each one alone, its sign times the
 * reading against its own move (explainers.py _chain), and no step refers to another. So the page says which markets
 * went the usual way that day and which did not, never where a chain broke.
 *
 * It says two gaps, and never right or wrong: between the reader's answer and the usual direction, and between the usual
 * direction and the day's move. Only the first is the reader's.
 */
import { nameWithTicker, type Called } from "./names";
import { PENDING_TEXT, basisTag, capFirst, heldBackMovesText, moveText, plainNumber, rowState, sharedText, stepVerdictText, swingsText, type EventReading } from "./events";
import { PICKS, REASON_LIMIT, pickField, type AskedMarket, type Shown, type ShownMarket, type StepPick } from "./step-picks";
import type { ChainStep, DataPack, EventExplainer, EventExplainers } from "./types";

const WORDS = new Set<string>(PICKS.map(([v]) => v));
const isPick = (v: unknown): v is StepPick => typeof v === "string" && WORDS.has(v);
const NO_WAY = "no fixed direction";
/** An event is offered with at least this many markets that have a usual direction: one alone is the same question each time. */
export const DIRECTED_MIN = 2;

/** Why an event is not offered, in the page's words. */
export const NOT_OFFERED = {
  withheld: "This event did not pass the checks, so there is nothing to name.",
  incomplete: "Some of this day’s data did not arrive, so its moves are not set against anything.",
  guard: "This day’s moves are not judged against this event, so there is nothing to set your answer beside.",
  reading: "This result could not be read against anything, so there is no usual direction to name.",
  few: "Fewer than two markets have a usual direction on this result, so there is too little to name.",
} as const;
export type NotOffered = keyof typeof NOT_OFFERED;

/**
 * The steps asked about: each market once, in the stored order, where code stored a usual direction for this result.
 * "No fixed direction" is one of the answers. A market whose price is held back is not asked at all.
 */
const askedSteps = (r: EventReading): ChainStep[] => {
  const seen = new Set<string>();
  return r.steps.filter((s) => {
    if (!s.instrument || s.held_back === true || !isPick(s.expected) || seen.has(s.instrument)) return false;
    seen.add(s.instrument);
    return true;
  });
};

/**
 * Why the event is not offered, or null when it is. A day whose completeness was not recorded is offered, with the
 * page's own notice; only a day known to miss data is not (the planner's rulings, 2026-12-26).
 */
export function notOffered(e: EventExplainer, r: EventReading, pack: { completeness?: DataPack["completeness"] }): NotOffered | null {
  if (rowState(e) === "withheld") return "withheld";
  if (pack.completeness?.complete === false) return "incomplete";
  if (r.guard?.fired) return "guard";
  const directed = askedSteps(r).filter((s) => s.expected !== NO_WAY).length;
  if (!r.direction?.label || !e.chain || directed === 0) return "reading";
  return directed < DIRECTED_MIN ? "few" : null;
}

const labelOf = (s: ChainStep, called: Called) => nameWithTicker(s.instrument!, called(s.instrument!, s.instrument_name));

/** What screen A may know of the markets: their names, and whether each is a price or a yield. Nothing else. */
export const askedMarkets = (r: EventReading, called: Called): AskedMarket[] =>
  askedSteps(r).map((s) => ({ instrument: s.instrument!, label: labelOf(s, called), kind: s.kind === "yield" ? "yield" : "price" }));

/** The markets left out because their price is held back, by name; null when there are none. */
export const heldMarkets = (r: EventReading, called: Called): string | null =>
  heldBackMovesText(r.steps.filter((s) => s.instrument && s.held_back === true), called);

/** The reason as it was typed: a browser posts each line break as two characters, which its own limit counts as one. */
export function reasonOf(form: FormData): string {
  const reason = form.get("reason");
  return typeof reason === "string" ? reason.replace(/\r\n/g, "\n").slice(0, REASON_LIMIT) : "";
}

/** The posted form, read against the markets the event asks about. A field that is not one of them is ignored. */
export function readCall(form: FormData, asked: readonly AskedMarket[]): { picks: Record<string, StepPick>; missing: AskedMarket[]; reason: string } {
  const picks: Record<string, StepPick> = {};
  const missing: AskedMarket[] = [];
  for (const m of asked) {
    const v = form.get(pickField(m.instrument));
    if (isPick(v)) picks[m.instrument] = v;
    else missing.push(m);
  }
  return { picks, missing, reason: reasonOf(form).trim() };
}

export const SAME = "Your answer and the usual direction are the same.";
export const DIFFER = "Your answer and the usual direction differ.";
export const NO_DIRECTION =
  "This market has no usual direction on a result like this, so the day’s move is not set against one. It is asked because saying so is part of the answer.";
export const TURNED = "This result came in the other way, so the usual directions above are the reverse of these.";
export const IN_LINE = "This result was neither that nor its opposite, so little change is usual.";

/** Which markets went the usual way that day, and which did not: said of the markets, never of the reader's answer. */
function dayGroups(asked: ChainStep[], r: EventReading, called: Called): Shown["groups"] {
  const names = (keep: (s: ChainStep) => boolean) => asked.filter(keep).map((s) => labelOf(s, called));
  const directed = (v: string) => names((s) => s.expected !== NO_WAY && s.verdict === v);
  const none = asked.filter((s) => s.expected !== NO_WAY && !["fits", "against", "flat"].includes(s.verdict ?? ""));
  return [
    { words: "Went the usual way", markets: directed("fits") },
    { words: "Went the other way", markets: directed("against") },
    { words: `Moved by under ${plainNumber(r.flatSwings)} times its usual daily swing`, markets: directed("flat") },
    // Code gives its own reason for a step it did not judge ("in line: no move expected either way").
    ...[...new Set(none.map((s) => stepVerdictText(s, r.guard, r.flatSwings)))].map((words) => ({
      words: capFirst(words), markets: none.filter((s) => stepVerdictText(s, r.guard, r.flatSwings) === words).map((s) => labelOf(s, called)),
    })),
    { words: "Has no usual direction", markets: names((s) => s.expected === NO_WAY) },
  ].filter((g) => g.markets.length > 0);
}

/** Screen B: each market's three facts, the reader's words, how the markets went, and the usual steps in general. */
export function shownOf(e: EventExplainer, r: EventReading, section: EventExplainers, picks: Record<string, StepPick>, reason: string, called: Called): Shown {
  const asked = askedSteps(r);
  const chain = e.chain!;
  const pending = rowState(e) === "pending";
  const markets = asked.map((s): ShownMarket => {
    const you = picks[s.instrument!]!;
    const moved = pending ? null : s.observed ?? null;
    return {
      instrument: s.instrument!, label: labelOf(s, called),
      you: PICKS.find(([v]) => v === you)![1],
      usually: capFirst(s.expected!),
      day: moved ? moveText(moved) : pending ? "No move yet" : "No move stored",
      swings: swingsText(moved),
      notes: [you === s.expected ? SAME : DIFFER, ...(s.expected === NO_WAY ? [NO_DIRECTION] : [])],
    };
  });
  const turned = asked.some((s) => s.sign && (s.expected === "up" || s.expected === "down") && (s.sign > 0) !== (s.expected === "up"));
  const tag = basisTag(r, e);
  return {
    markets, reason,
    groupsHead: `How the markets went that day${tag ? `, ${tag}` : ""}`,
    groups: pending ? [] : dayGroups(asked, r, called),
    rule: `If ${chain.if} (${chain.note ?? "usually, not always"}):`,
    steps: r.steps.map((s) => s.text),
    turned: turned ? TURNED : asked.some((s) => s.expected === "little change") ? IN_LINE : null,
    caveat: `${capFirst(chain.caveat ?? section.caveat)}.`,
    pending: pending ? PENDING_TEXT : null,
    shared: sharedText(e, section.items),
  };
}
