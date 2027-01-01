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
 * It says how each market went against the usual, and never how the reader's answer did: the two words stand side by
 * side, and the reader compares them.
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

/** The steps are written for one case. Said above the rows when this result is not it. */
export const TURNED = "This result came in the other way, so the usual directions below are the reverse.";
export const IN_LINE = "This result was neither that nor its opposite, so little change is usual.";
/** Before each step then, so that none can be read alone as what was usual that day; true of a step without a direction too. */
export const LEAD = { written: "", opposite: "On the opposite result: ", neither: "In the case above: " } as const;
/** The same on the event's panel, where each step gives this result's own direction: under the rule, once. */
export const PANEL_CASE = {
  written: "This result came in that way.",
  opposite: "This result came in the other way, so each step that has a usual direction gives this result’s first.",
  neither: IN_LINE,
} as const;
/** Under the list of steps, where they stand in one. */
export const TURNED_LIST = "This result came in the other way, so the usual directions above are the reverse of these.";

export type StepCase = keyof typeof LEAD;
/**
 * Which case this result is, of the one the steps are written for: read from each step's stored sign beside the usual
 * direction code gave it. Null when a step with a direction has no sign, or two of them disagree: the page cannot know.
 */
function caseOf(steps: ChainStep[]): StepCase | null {
  const cases = new Set(steps.filter((s) => s.instrument && isPick(s.expected) && s.expected !== NO_WAY).map((s) =>
    s.expected === "little change" ? "neither" : !s.sign ? null : (s.sign > 0) === (s.expected === "up") ? "written" : "opposite"));
  return cases.size === 1 ? [...cases][0]! : null;
}

/** The case of an event's result: one answer for its practice page and for its panel. */
export const caseFor = (r: EventReading): StepCase | null => caseOf(askedSteps(r));

/** A step as stored. One that begins with a small letter goes on from the step before it, so it takes that one in front. */
const stepText = (steps: ChainStep[], i: number): string =>
  i > 0 && /^\p{Ll}/u.test(steps[i]!.text) ? `${stepText(steps, i - 1)} ${steps[i]!.text}` : steps[i]!.text;

/** A step as it is printed: behind its lead where it is written for another result, and as stored where it is not. */
export const saidStep = (steps: ChainStep[], i: number, which: StepCase | null): string =>
  which && LEAD[which] ? LEAD[which] + stepText(steps, i) : steps[i]!.text;

const sentence = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

/** How a market went that day, from code's own verdict, and the size of its move. Null where there is no move. */
function howText(s: ChainStep, r: EventReading): string | null {
  if (typeof s.observed?.move !== "number") return null;
  const size = swingsText(s.observed), moved = size ? `Moved ${size}.` : null;
  if (s.expected === NO_WAY) return moved;
  const flat = plainNumber(r.flatSwings), times = swingsText(s.observed, "")?.trim();
  switch (s.verdict) {
    case "fits": return sentence(`Went the usual way${size ? `: ${size}` : ""}`);
    case "against": return sentence(`Went the other way${size ? `: ${size}` : ""}`);
    // 0.49 prints as 0.5: "under 0.5 times (0.5 times)" would contradict itself.
    case "flat": return sentence(`Moved by under ${flat} times its usual daily swing${times && times !== `${flat} times` ? ` (${times})` : ""}`);
    // Code gives its own reason for a step it did not judge ("in line: no move expected either way").
    default: return [sentence(capFirst(stepVerdictText(s, r.guard, r.flatSwings))), moved].filter(Boolean).join(" ");
  }
}

/** Screen B: each market once, with the reader's word, the usual one, the day's move and the stored step that says why. */
export function shownOf(e: EventExplainer, r: EventReading, section: EventExplainers, picks: Record<string, StepPick>, reason: string, called: Called): Shown {
  const asked = askedSteps(r);
  const chain = e.chain!;
  const pending = rowState(e) === "pending";
  const which = caseFor(r);
  const step = (s: ChainStep) => (which ? LEAD[which] : "") + stepText(r.steps, r.steps.indexOf(s));
  const markets = asked.map((s): ShownMarket => {
    const moved = pending ? null : s.observed ?? null;
    return {
      instrument: s.instrument!, label: labelOf(s, called),
      you: PICKS.find(([v]) => v === picks[s.instrument!])![1],
      usually: capFirst(s.expected!),
      day: moved ? moveText(moved) : pending ? "No move yet" : "No move stored",
      how: pending ? null : howText(s, r),
      why: which && step(s),
    };
  });
  const turned = asked.some((s) => s.sign && (s.expected === "up" || s.expected === "down") && (s.sign > 0) !== (s.expected === "up"));
  const tag = basisTag(r, e);
  const general = which ? r.steps.filter((s) => !s.instrument).map((s) => sentence(s.text)) : [];
  return {
    markets, reason,
    rule: [`If ${chain.if} (${chain.note ?? "usually, not always"}):`, ...general].join(" "),
    turned: asked.some((s) => s.expected === "little change") ? IN_LINE : turned ? (which ? TURNED : TURNED_LIST) : null,
    basis: tag && `This result is ${tag}.`,
    sized: !pending && asked.some((s) => swingsText(s.observed) !== null),
    held: heldMarkets(r, called),
    notAsked: which ? r.steps.filter((s) => s.instrument && !asked.includes(s)).map(step) : [],
    steps: which ? [] : r.steps.map((s) => s.text),
    caveat: `${capFirst(chain.caveat ?? section.caveat)}.`,
    pending: pending ? PENDING_TEXT : null,
    shared: sharedText(e, section.items),
  };
}
