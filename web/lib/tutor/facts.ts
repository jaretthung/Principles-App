/**
 * A quiz's facts and its question, from a day's data pack, with no model call (planner P1).
 *
 * FACT_FIELDS is an allowlist (build's check of the pack, 12-08 22:21Z): what moved and the calendar's numbers, never
 * what the statistics or the writer concluded. In particular never a card's check or label, cause_candidates,
 * past_cases, similar_trigger, news, a written brief, or a source URL.
 */
import { isTicker } from "../entities";
import { longDate, pct, z } from "../format";
import type { DataPack, Verdict } from "../types";
import { withUnits } from "../events";

export interface FactMove {
  ticker: string;
  return: number | null;
  z: number | null;
}

export interface FactEvent {
  name: string;
  time_et: string | null;
  actual: number | string | null;
  expected: number | string | null;
  prior: number | string | null;
  unit: string | null;
}

export interface QuizFacts {
  date: string;
  chance: Verdict | null;
  glance: FactMove[];
  /** The day's flagged instruments (cards), each with its own move from glance or movers_by_rarity. */
  movers: FactMove[];
  events: FactEvent[];
}

const VERDICTS: readonly Verdict[] = ["quiet", "busy", "unusual"];
const fin = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const val = (x: unknown): number | string | null => (typeof x === "number" ? fin(x) : typeof x === "string" ? x.slice(0, 40) : null);
const str = (x: unknown, max = 80): string | null => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null);

export const MAX_MOVERS = 6;
export const MAX_EVENTS = 6;

export function quizFacts(pack: DataPack): QuizFacts {
  const rows = new Map<string, FactMove>();
  for (const r of [...(pack.movers_by_rarity ?? []), ...(pack.glance ?? [])]) {
    if (r && typeof r.ticker === "string" && isTicker(r.ticker)) rows.set(r.ticker, { ticker: r.ticker, return: fin(r.return), z: fin(r.z) });
  }
  const glance = (pack.glance ?? [])
    .filter((r) => typeof r?.ticker === "string" && isTicker(r.ticker))
    .map((r) => ({ ticker: r.ticker, return: fin(r.return), z: fin(r.z) }));

  const movers: FactMove[] = [];
  for (const c of pack.cards ?? []) {
    const t = c.ticker ?? (isTicker(c.subject) ? c.subject : null);
    const row = t ? rows.get(t) : undefined;
    if (row && !movers.some((m) => m.ticker === row.ticker)) movers.push(row);
    if (movers.length >= MAX_MOVERS) break;
  }

  const events: FactEvent[] = [];
  for (const e of (pack.events_today ?? []) as unknown as Record<string, unknown>[]) {
    const name = str(e?.name);
    if (!name) continue;
    events.push({ name, time_et: str(e.time_et, 16), actual: val(e.actual), expected: val(e.expected), prior: val(e.prior), unit: str(e.unit, 16) });
    if (events.length >= MAX_EVENTS) break;
  }

  const verdict = pack.chance?.verdict;
  return { date: pack.date, chance: VERDICTS.includes(verdict) ? verdict : null, glance, movers, events };
}

const moveText = (m: FactMove) => `${m.ticker} ${pct(m.return)}${m.z === null ? "" : ` (z ${z(m.z)})`}`;

function figure(v: number | string | null, unit: string | null): string | null {
  if (v === null) return null;
  return typeof v === "number" ? withUnits(v, unit) : v;
}

function eventText(e: FactEvent): string {
  const actual = figure(e.actual, e.unit);
  const expected = figure(e.expected, e.unit);
  const head = e.time_et ? `${e.name} at ${e.time_et} ET` : e.name;
  if (actual && expected) return `${head}: ${actual} against ${expected} expected`;
  if (actual) return `${head}: ${actual}`;
  return head;
}

export const QUIZ_PROMPTS = [
  "What moved, and why?",
  "Which principle, if any, does it fit?",
  "How confident are you, from 0 to 100?",
  "What would prove you wrong?",
] as const;

/** The question shown and stored by quiz_ask: the facts in words, then the four prompts. */
export function quizQuestion(f: QuizFacts): string {
  const lines = [`${longDate(f.date)}.${f.chance ? ` The app called the day ${f.chance}.` : ""}`];
  if (f.movers.length) lines.push(`Flagged moves: ${f.movers.map(moveText).join("; ")}.`);
  const broad = f.glance.filter((g) => !f.movers.some((m) => m.ticker === g.ticker)).slice(0, 6);
  if (broad.length) lines.push(`The broad markets: ${broad.map(moveText).join("; ")}.`);
  if (f.events.length) lines.push(`Data out that day: ${f.events.map(eventText).join("; ")}.`);
  lines.push(...QUIZ_PROMPTS);
  return lines.join("\n");
}
