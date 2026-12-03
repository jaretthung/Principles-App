/**
 * Release surprises on the events band (analyst/schema/surprises.md, surprises/1 and /2): each of today's releases
 * against its naive proxy, sized in its own typical surprises, on one scale shared by every release row.
 *
 * Today's numbers come from `surprises.items` (what the brief and the checks used). `display.surprise_history`
 * gives only the faint ticks: the series' earlier sized releases, today's own row left out. Nothing is computed
 * here beyond formatting, clamping the drawing and choosing a colour; the page never converts a unit.
 */
import { delta, num } from "./format";
import { capFirst, plainNumber, withUnits } from "./events";

/** The drawn scale: ±4 typical surprises; past it the dot sits at the end with a break (the strip's glyph). */
export const SIZE_SCALE = 4;
/** The axis's half-width: just past the scale, so a dot at the end stays whole. */
export const SIZE_DRAWN = 4.3;
/** A dot is coloured only at one typical surprise or more (the strip's rule). */
export const SIZE_COLOURED = 1;

export interface SurpriseItem {
  event_key: string;
  series: string;
  name: string;
  units: string;
  /** surprises/2: the unit `surprise` and `typical` are in ("% points" for a % series). Absent before 2026-12-03. */
  surprise_units?: string | null;
  stat?: string | null;
  proxy_rule?: string | null;
  observed?: string | null;
  released?: string | null;
  first_print: number | null;
  previous?: number | null;
  proxy: number | null;
  surprise: number | null;
  direction?: string | null;
  typical?: number | null;
  size: number | null;
  n_history?: number | null;
  /** Why `size` is null, in the reader's words, printed as stored (2026-12-03 on; null when sized, absent before). */
  size_reason?: string | null;
}

export interface SurpriseMissing {
  event_key?: string | null;
  series: string;
  name: string;
  reason: string;
  /** surprises/2: not_fetched | fetch_failed | no_release_vintage | no_proxy. Branch on this, never on `reason`. */
  kind?: string | null;
}

interface HistoryRelease { released?: string | null; observed?: string | null; size?: number | null }
interface HistorySeries { event_key?: string; releases?: HistoryRelease[] }
interface History { min_earlier?: number | null; series?: Record<string, HistorySeries> }

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The day's surprises section, when the pack has one (packs before stage 1 have none). */
export function surprisesOf(pack: object): {
  items: SurpriseItem[]; missing: SurpriseMissing[]; history: History | null;
} {
  const { surprises, display } = pack as { surprises?: unknown; display?: unknown };
  const s = record(surprises);
  const items = (Array.isArray(s.items) ? s.items : []).filter((i): i is SurpriseItem =>
    !!i && typeof i === "object" && typeof (i as SurpriseItem).event_key === "string" && typeof (i as SurpriseItem).series === "string");
  const missing = (Array.isArray(s.missing) ? s.missing : []).filter((m): m is SurpriseMissing =>
    !!m && typeof m === "object" && typeof (m as SurpriseMissing).series === "string");
  const h = record(record(display).surprise_history);
  return { items, missing, history: Object.keys(h).length > 0 ? (h as History) : null };
}

/** A number in a release's units, as the band prints it: "0.39%", "260 thousand", "246,000 claims". */
const inUnits = (v: number | null | undefined, units: string) => withUnits(v, units);

/**
 * The surprise in the unit the pack names (surprises/2), unsigned: the direction word says which way.
 * "% points" follows its number without a space, as "%" does ("0.19% points"); nothing is converted.
 */
export function surpriseText(v: number, unit: string): string {
  const n = plainNumber(Math.abs(v));
  if (unit === "%" || unit.startsWith("% ")) return `${n}${unit}`;
  return withUnits(Math.abs(v), unit);
}

/** "+4.2 typical", "−0.3 typical": the stored size, one decimal, signed. */
export const sizeText = (size: number) => `${delta(size, 1)} typical`;

export type SurpriseRow =
  | {
    kind: "item";
    series: string;
    name: string;
    /** "Core CPI, m/m 0.39%, proxy 0.2%: 0.19% points above the proxy". */
    text: string;
    /** The size badge; null when the release has no size. */
    badge: string | null;
    /** Where today's dot sits, 0–100 across the track; null: not sized. */
    x: number | null;
    beyond: -1 | 0 | 1;
    tone: "up" | "down" | "neutral";
    /** The earlier releases' sizes, as x positions; today's own row is left out. Empty without a history. */
    ticks: number[];
    /** Why there is no size, when there is none: "not sized: 6 earlier releases, 12 needed", or "not sized" when too few
     *  earlier releases is not the reason (or can't be shown to be). */
    unsized: string | null;
    sentence: string;
  }
  | { kind: "missing"; series: string; name: string; text: string; sentence: string };

const at = (v: number) => 50 + (Math.max(-SIZE_SCALE, Math.min(SIZE_SCALE, v)) / SIZE_DRAWN) * 50;

/** Why a series has no number tonight: keyed on `kind` (surprises/2), on the reason's prefix before it. */
export function missingText(m: SurpriseMissing): string {
  const failed = m.kind ? m.kind === "fetch_failed" : /^fetch failed\b/i.test(m.reason);
  return failed ? "not available tonight" : m.reason;
}

/** One series of a release, as a row of the band. */
export function surpriseRow(i: SurpriseItem, history: History | null): SurpriseRow {
  const units = str(i.units) ?? "";
  const first = inUnits(i.first_print, units);
  const proxy = inUnits(i.proxy, units);
  const dir = str(i.direction);
  // The difference only in the unit the pack names (surprises/2); before it, no difference at all.
  const unit = str(i.surprise_units);
  const diff = unit && finite(i.surprise) && i.surprise !== 0 ? surpriseText(i.surprise, unit) : null;
  const reading = diff && dir ? `${diff} ${dir}` : dir;
  const text = `${i.name} ${first}, stand-in ${proxy}${reading ? `: ${reading}` : ""}`;

  const series = history?.series?.[i.series];
  const ticks = (series?.releases ?? [])
    .filter((r) => finite(r.size) && !(r.released && i.released && r.released === i.released))
    .map((r) => at(r.size as number));
  const sized = finite(i.size);
  const n = finite(i.n_history) ? i.n_history : null;
  const min = finite(history?.min_earlier) ? history!.min_earlier! : null;
  // The pack's own reason when it gives one, as stored. Before it, the count and the minimum only when they are why: a
  // size is also missing when the typical surprise is 0 with a long history (a level series printed to 0.1), and
  // "40 earlier releases, 12 needed" would read as nonsense.
  const reason = str(i.size_reason)?.replace(/\.$/, "") ?? null;
  const unsized = sized ? null
    : reason ? `not sized: ${reason}`
    : n !== null && min !== null && n < min
      ? `not sized: ${num(n, 0)} earlier ${n === 1 ? "release" : "releases"}, ${num(min, 0)} needed`
      : "not sized";
  const size = sized ? (i.size as number) : null;
  const beyond: -1 | 0 | 1 = size === null || Math.abs(size) <= SIZE_SCALE ? 0 : size < 0 ? -1 : 1;
  const tone = size === null || Math.abs(size) < SIZE_COLOURED ? "neutral" : size > 0 ? "up" : "down";

  const said = [`${i.name}: ${first} against a stand-in of ${proxy}`];
  if (diff && dir) said.push(`${diff} ${dir}`);
  else if (dir) said.push(dir);
  const sizeSaid = size === null ? capFirst(unsized!) : `${num(Math.abs(size), 1)} typical surprises${beyond ? ", past the drawn scale" : ""}`;
  return {
    kind: "item", series: i.series, name: i.name, text, badge: size === null ? null : sizeText(size),
    x: size === null ? null : at(size), beyond, tone, ticks, unsized,
    sentence: `${said.join(", ")}. ${sizeSaid}.`,
  };
}

/** A release's series, in the pack's order: today's items, then the series with no number tonight. */
export function surpriseRows(eventKey: string, s: ReturnType<typeof surprisesOf>): SurpriseRow[] {
  const rows: SurpriseRow[] = s.items.filter((i) => i.event_key === eventKey).map((i) => surpriseRow(i, s.history));
  for (const m of s.missing.filter((x) => x.event_key === eventKey)) {
    const text = `${m.name}: ${missingText(m)}`;
    rows.push({ kind: "missing", series: m.series, name: m.name, text, sentence: `${text}.` });
  }
  return rows;
}

/** Whether any row of the band draws earlier releases: the legend's tick sentence goes only with ticks. */
export const anyTicks = (rows: SurpriseRow[]) => rows.some((r) => r.kind === "item" && r.ticks.length > 0);
/** Whether any row draws anything (a dot or ticks): the legend explains the drawing, so it goes only with one. */
export const anyDrawn = (rows: SurpriseRow[]) => rows.some((r) => r.kind === "item" && (r.x !== null || r.ticks.length > 0));

/** The band's legend, in the strip's words. */
/**
 * What a release is read against, after "a": the figure's one name, "simple stand-in", and never a forecast (the
 * planner's rule; the stored note on new days says the same words, on old days "naive proxy, …").
 */
export const STAND_IN_NOTE = "simple stand-in, not a consensus forecast";
/** Follows the word "Surprise", which opens the glossary entry: "Surprise is measured against …". */
export const SURPRISE_BASIS = `is measured against a ${STAND_IN_NOTE}.`;
/** The basis, then how the dots read: only where a dot or tick is drawn. */
export const SURPRISE_LEGEND = `${SURPRISE_BASIS} Dot: today, in typical surprises `
  + "(1 = one typical surprise); blue above the stand-in, orange below, at 1 or more.";
/** Whether any series row prints a figure against the stand-in, drawn or not. */
export const anyItem = (rows: SurpriseRow[]) => rows.some((r) => r.kind === "item");
export const TICKS_LEGEND = "Ticks: earlier releases.";

/**
 * The fixed sentence for a release read against a consensus whose stored direction differs from the proxy's
 * (comparing two stored labels, the planner's rule D). Null when they agree or either is not a direction.
 */
const DIRECTIONS = ["above", "below", "inline"];
export function basesDisagree(consensusWord: string | null | undefined, proxyWord: string | null | undefined): boolean {
  return !!consensusWord && !!proxyWord && DIRECTIONS.includes(consensusWord) && DIRECTIONS.includes(proxyWord)
    && consensusWord !== proxyWord;
}
export const DISAGREE_TEXT = "The consensus and the stand-in read this release different ways.";

