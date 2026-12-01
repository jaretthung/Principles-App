/**
 * Past cases (analyst/schema/past_cases.md): single past days like today's
 * move, each with its price path. One case each, never a rate or a forecast.
 *
 * Pure: the words for every state, and the chart's geometry, so the unit
 * tests read them directly and the server renders the chart with no script.
 */
import type { CaseEvent, CaseWindow, PastCase } from "./types";
import { NA, delta, longDate, mediumDate, num, pct } from "./format";

/** A case's id in the URL (?case=): ticker and day, e.g. "TXN-2018-01-24". */
export const caseKey = (c: Pick<PastCase, "ticker" | "date">) => `${c.ticker}-${c.date}`;

/** The case the URL asks for, else the first (the analyst lists own cases first, largest move first). */
export function selectedIndex(items: PastCase[], param: string | null | undefined): number {
  const i = param ? items.findIndex((c) => caseKey(c) === param) : -1;
  return i >= 0 ? i : 0;
}

export function relationText(c: Pick<PastCase, "relation" | "group">): string {
  switch (c.relation) {
    case "own": return "same stock";
    case "industry_peer": return c.group ? `industry peer, ${c.group}` : "industry peer";
    case "sector_peer": return c.group ? `sector peer, ${c.group}` : "sector peer";
    case "fund_stand_in": return c.group ? `a large holding of the ${c.group} fund` : "a large holding of the fund";
    default: return c.relation;
  }
}

/** How far back the event data reaches: an older case with no event is "not known", never "none". */
export const EVENT_HISTORY_DAYS = 730;

const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

export type EventLine =
  | { kind: "event"; text: string; eps?: string }
  | { kind: "none"; text: string }
  | { kind: "unknown"; text: string };

const money = (x: number) => (x < 0 ? `−$${num(-x, 2)}` : `$${num(x, 2)}`);
const DIRECTION_TEXT: Record<string, string> = { beat: "beat", missed: "missed", inline: "in line" };

/** What was on the case's day, from the pack. `asOf` is the pack's day. */
export function eventLine(event: CaseEvent | null, caseDate: string, asOf: string): EventLine {
  if (!event) {
    return daysBetween(caseDate, asOf) > EVENT_HISTORY_DAYS
      ? { kind: "unknown", text: "Not known: the event data does not reach back that far." }
      : { kind: "none", text: "No scheduled event or company result stored for that day." };
  }
  const when = event.time_et ? ` (${event.time_et} ET)` : "";
  const line: EventLine = { kind: "event", text: `${event.name}${when}` };
  if (typeof event.eps_actual === "number" && typeof event.eps_estimate === "number") {
    const dir = event.direction ? DIRECTION_TEXT[event.direction] ?? event.direction : null;
    const source = event.estimate_source ? ` (${event.estimate_source})` : "";
    line.eps = `EPS ${money(event.eps_actual)} against ${money(event.eps_estimate)} expected${dir ? `: ${dir}` : ""}${source}`;
  }
  return line;
}

const swingsText = (x: number | null) => (x === null ? "not known yet" : `${delta(x, 1)} usual daily swings`);

/** What happened next, in usual daily swings, and in words. */
export function outcomeLines(c: PastCase): { h: number; text: string }[] {
  return ([[1, c.outcome.swings_1], [5, c.outcome.swings_5], [20, c.outcome.swings_20]] as const).map(([h, v]) => ({
    h, text: swingsText(v ?? null),
  }));
}

export function outcomeWords(c: PastCase): string {
  if (c.outcome.pending) return "What came next is not known yet: the case is too recent.";
  if (c.outcome.follow) return "Over the next 5 sessions it kept going the same way.";
  if (c.outcome.give_back) return "Over the next 5 sessions it gave the move back.";
  return "Over the next 5 sessions it neither kept going nor gave the move back.";
}

/** The day's move: "fell 8.50% (10.9 usual daily swings)"; on a market day, net of its benchmark too. */
export function moveLine(c: PastCase): string {
  const r = c.move.return;
  const verb = r < 0 ? "fell" : "rose";
  const base = `${verb} ${pct(Math.abs(r), { sign: false })} (${num(Math.abs(c.move.z), 1)} usual daily swings)`;
  if (c.market_day && c.move.benchmark && typeof c.move.net_return === "number") {
    return `${base}; the whole market moved hard that day, so net of ${c.move.benchmark} it was ${pct(c.move.net_return)}`;
  }
  return base;
}

export const caseTitle = (c: PastCase) => `${c.ticker}, ${longDate(c.date)}`;
export const caseShort = (c: PastCase) => `${c.ticker} ${mediumDate(c.date)}`;

// ---------- Research slot: case_studies, read by (ticker, day) ----------

/** A researched past case, as the page may select it (never the model, usage or cost columns). */
export interface CaseStudy {
  ticker: string;
  day: string;
  research: unknown;
  sources: unknown;
  ok: boolean | null;
  research_version?: string | null;
  researched_at?: string | null;
  hindsight?: boolean | null;
}

export type CauseState =
  | { state: "pack"; cause: unknown }
  | { state: "researched"; study: CaseStudy }
  | { state: "failed" }
  | { state: "none" };

/** Which cause to show: the pack's own wins; a study shows only when its checks passed. */
export function causeState(c: PastCase, study: CaseStudy | null | undefined): CauseState {
  if (c.cause !== null && c.cause !== undefined) return { state: "pack", cause: c.cause };
  if (!study) return { state: "none" };
  return study.ok === true ? { state: "researched", study } : { state: "failed" };
}

export const CAUSE_STATE_TEXT = {
  none: "Not researched yet.",
  failed: "Researched, but the write-up did not pass the checks, so it is not shown.",
  researched: "Researched later, with hindsight.",
} as const;

// ---------- The aligned chart: sessions −5…+20, % (or usual swings) from the day before ----------

export type Unit = "pct" | "swings";

/**
 * The plot is drawn in a 1000 × 1000 box stretched to its container
 * (preserveAspectRatio="none", strokes that don't scale), so its labels can be
 * HTML at the page's own type size on any width, placed by percentage.
 */
export const PLOT = 1000;

export interface Scale {
  x: (offset: number) => number;
  y: (v: number) => number;
  ticks: number[];
  xTicks: number[];
  minX: number;
  maxX: number;
}

/** Round step for about five ticks across a span. */
function niceStep(span: number): number {
  const raw = span / 5;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

const values = (w: CaseWindow, unit: Unit) => (unit === "pct" ? w.pct : w.swings);

/** One scale for every line in a unit, so lines are compared on the same axes. */
export function scaleFor(windows: CaseWindow[], unit: Unit, extra: (number | null)[][] = []): Scale {
  const all = [...windows.flatMap((w) => values(w, unit)), ...extra.flat()].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  let lo = Math.min(0, ...all);
  let hi = Math.max(0, ...all);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Number(t.toFixed(6)));
  const offs = windows.flatMap((w) => w.offsets);
  const minX = Math.min(-5, ...offs);
  const maxX = Math.max(20, ...offs);
  const xTicks: number[] = [];
  for (let t = Math.ceil(minX / 5) * 5; t <= maxX; t += 5) xTicks.push(t);
  return {
    x: (o) => ((o - minX) / (maxX - minX)) * PLOT,
    y: (v) => ((hi - v) / (hi - lo)) * PLOT,
    ticks, xTicks, minX, maxX,
  };
}

/** An SVG path through a window's values; a gap where a value is missing. */
export function pathOf(offsets: number[], vals: (number | null)[], s: Scale): string {
  let d = "";
  let pen = false;
  offsets.forEach((o, i) => {
    const v = vals[i];
    if (typeof v !== "number" || !Number.isFinite(v)) { pen = false; return; }
    d += `${pen ? "L" : "M"}${s.x(o).toFixed(1)},${s.y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** The last drawn point of a window, for its end dot. */
export function endOf(offsets: number[], vals: (number | null)[]): { o: number; v: number } | null {
  for (let i = vals.length - 1; i >= 0; i--) {
    const v = vals[i];
    if (typeof v === "number" && Number.isFinite(v)) return { o: offsets[i]!, v };
  }
  return null;
}

export function tickText(v: number, unit: Unit): string {
  const body = v === 0 ? "0" : delta(v, Number.isInteger(v) ? 0 : 1);
  return unit === "pct" ? `${body}%` : body;
}

/** "the day", "−5", "+10": sessions from the case's day. */
export const sessionText = (o: number) => (o === 0 ? "the day" : delta(o, 0));

/** A value at a session for the numbers table. */
export function valueText(v: number | null | undefined, unit: Unit): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NA;
  const body = Number(v.toFixed(2)) === 0 ? "0.00" : delta(v, 2);
  return unit === "pct" ? `${body}%` : body;
}
