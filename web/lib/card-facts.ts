/**
 * The facts of a card's own move, from figures the pack already holds, with nothing explained.
 *
 * Today's move is only ever a stored return, never worked out from the chart: chart.closes keep four digits, so the
 * last two of them give another figure (TXN on 2026-11-24: a fall of 11.26% against the stored 11.25%). The longer windows are
 * worked out from those closes, which is why they are given to one place and as "about". The closes are adjusted for
 * dividends and splits, so nothing here is a price in dollars.
 */
import type { Benchmark, CalendarEvent, Card, Completeness, DataPack } from "./types";
import { spyGapText } from "./benchmark";
import { FEATURES } from "./context";
import { num } from "./format";
import { countedOn } from "./provenance";
import { glanceRow, spansOf, type Spans } from "./spans";

const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

export interface FactsPack {
  date: string; glance?: unknown; sector_table?: unknown; display?: unknown; macro_glance?: unknown; movers_by_rarity?: unknown; index_drivers?: unknown;
  benchmark?: Benchmark | null;
  /** The day's measures, for how many stocks rose, and how many were counted (breadthOf). */
  features?: unknown; completeness?: Completeness | null;
  /** Tickers whose price is held back today (lib/events.ts, heldToday). A day stored before the pack left them out can still carry their figures. */
  held?: ReadonlySet<string>;
  /** The day's two closes and its events, for when in the day the move came (lib/when-moved.ts). */
  session?: DataPack["session"]; events_today?: CalendarEvent[]; events_prior?: CalendarEvent[]; events_next?: CalendarEvent[];
}

const rowOf = (rows: unknown, ticker: string) =>
  (Array.isArray(rows) ? rows : []).map(rec).find((r) => r.ticker === ticker);

/** The pack's own row for the VIX, whatever state it is in; none on a day stored before the pack had `display`. */
const vixRow = (pack: FactsPack) => glanceRow(pack, "VIX");
/** The VIX's change covers more than one session (a close is missing in between): not the day's own move. */
const overSessions = (row: Record<string, unknown> | undefined) => (fin(row?.spans) ?? 1) > 1;

/** That the card's own change covers more than one session, in the pack's words: the card's, or the VIX's own row. */
export const cardSpans = (card: Card, pack?: FactsPack): Spans | null =>
  spansOf(card) ?? (card.ticker === "VIX" && pack ? spansOf(vixRow(pack)) : null);

/** A ticker's stored return for the pack's day: the card's own first, then the pack's tables. */
export function todayOf(card: Card): number | null {
  const d = rec(card.lead.detail);
  const own = card.lead.subject === card.ticker && (card.check === "size" || card.check === "own_way")
    ? fin(d.return) ?? fin(d.actual) : null;
  if (own !== null) return own;
  const split = fin(card.split?.return);
  if (split !== null) return split;
  // The past cases' own window for today, in percent to two places: stored with the pack, not from the chart.
  const t = card.past_cases?.today;
  const at = t ? t.offsets.indexOf(0) : -1;
  const p = at >= 0 ? fin(t!.pct[at]) : null;
  return p === null ? null : p / 100;
}

/** A stock's sector as the pack prints it: its row among the movers or the index's drivers, or its peer group. */
function sectorOf(card: Card, pack: FactsPack): string | null {
  const own = [pack.movers_by_rarity, pack.index_drivers].map((rows) => str(rowOf(rows, card.ticker ?? "")?.sector)).find(Boolean);
  const c = card.cause_candidates;
  return own ?? (c?.peers_by === "sector" ? str(c.peer_group) : null) ?? str(rowOf(pack.sector_table, card.split?.sector_fund ?? "")?.sector);
}

/** A company card's industry and sector in the pack's words, each null if it gives none; null when the card isn't a company's. */
export function companyParts(card: Card, pack: FactsPack): { industry: string | null; sector: string | null } | null {
  const c = card.cause_candidates;
  if (!card.ticker || !(c?.peers_by === "industry" || c?.peers_by === "sector" || card.split?.ticker === card.ticker)) return null;
  return { industry: c?.peers_by === "industry" ? str(c.peer_group) : null, sector: sectorOf(card, pack) };
}

/** "Company in Semiconductors, Information Technology", or null with neither. */
export function companyText(industry: string | null, sector: string | null): string | null {
  const parts = [industry, sector].filter((p, i, all): p is string => !!p && all.indexOf(p) === i);
  return parts.length ? `Company in ${parts.join(", ")}` : null;
}

/**
 * What the card is about, in the words the pack holds, or null: "Health Care sector fund", "Company in Semiconductors,
 * Information Technology". Names, and what the pack leaves out, are lib/names.ts.
 */
export function whatItIs(card: Card, pack: FactsPack): string | null {
  const t = card.ticker;
  if (!t) return null;
  const sector = str(rowOf(pack.sector_table, t)?.sector);
  if (sector) return `${sector} sector fund`;
  const company = companyParts(card, pack);
  if (company) return companyText(company.industry, company.sector);
  const name = str(rec(rec(pack.display).names)[t]);
  return name && name !== t ? name : null;
}

/** `z`: the move in the instrument's own usual daily swings, null where the day does not hold it or it is not to be shown. */
export interface Fact { key: string; name: string; ticker: string | null; value: number; z: number | null }

/** A fund's or a stock's size for the day in the pack's own tables: one score, stored in each table the ticker is in. */
const tableZ = (pack: FactsPack, t: string): number | null =>
  [pack.glance, pack.sector_table, pack.movers_by_rarity].map((rows) => fin(rowOf(rows, t)?.z)).find((v) => v !== null) ?? null;

/**
 * The card's own move in its usual daily swings. A size card's flag is that very figure (lead.z), so it takes no other.
 * On every other kind lead.z is about something else, its volume, its streak, the part its driver leaves over: the
 * move's is in the day's tables, or, for a ticker in none of them, with the past cases. Those divide by the same swing,
 * the prior year's, but leave its median day in, up to about 0.1 apart (ACN on 2024-10-11: 4.66 against 4.61), so they
 * come last: a page never gives two figures for one move. A change over more than one session has none.
 */
function ownZ(card: Card, pack: FactsPack): number | null {
  if (card.ticker === "VIX" || cardSpans(card, pack)) return null;
  if (card.check === "size") return card.lead.subject === card.ticker ? fin(card.lead.z) : null;
  const t = card.past_cases?.today, at = t ? t.offsets.indexOf(0) : -1;
  return tableZ(pack, card.ticker!) ?? (at >= 0 ? fin(t!.swings[at]) : null);
}

/** Plain names for funds the sector table does not name. */
const FUND_NAMES: Record<string, string> = { SOXX: "Chip stocks", SPY: "S&P 500", TLT: "Long Treasuries" };

/**
 * The card's own move, the S&P 500 fund's and its sector fund's, on the day: a pair card gives both its legs, a card
 * about the whole market the S&P 500 alone. Never from `split`, whose market and sector figures are shares of the
 * stock's own move, not what those funds did. Without its own move a card has no row: the others would read as its.
 * Each has its size in its own usual swings, but on two cards: the VIX's, whose other figure is in points, and a pair's.
 * Nor has the S&P 500 fund's on a day it parted from its index: that size is the fund's own price's, not the market's.
 */
export function beside(card: Card, pack: FactsPack): Fact[] {
  const out: Fact[] = [];
  const sized = (t: string) => (card.ticker === "VIX" ? null : tableZ(pack, t));
  const get = (t: string) => (pack.held?.has(t) ? null : fin(rowOf(pack.glance, t)?.return) ?? fin(rowOf(pack.sector_table, t)?.return));
  if (card.ticker) {
    const v = card.ticker === "VIX" && overSessions(vixRow(pack)) ? null : todayOf(card);
    if (v === null) return [];
    out.push({ key: "own", name: "This day", ticker: card.ticker, value: v, z: ownZ(card, pack) });
  } else if (card.check === "broken_pair") {
    const d = rec(card.lead.detail);
    for (const k of ["a", "b"] as const) {
      const t = str(d[k]), v = fin(d[`return_${k}`]);
      if (t && v !== null) out.push({ key: k, name: FUND_NAMES[t] ?? t, ticker: t, value: v, z: null });
    }
    return out;
  }
  const spy = card.ticker === "SPY" ? null : get("SPY");
  if (spy !== null) out.push({ key: "SPY", name: "S&P 500", ticker: "SPY", value: spy, z: spyGapText(pack.benchmark, pack.date) ? null : sized("SPY") });
  // Its own fund, or, when the pack holds no return for that one (IGV, for the software stocks), its sector's.
  const own = card.split?.sector_fund, sector = own ? sectorOf(card, pack) : null;
  const f = own && get(own) !== null ? own
    : str((Array.isArray(pack.sector_table) ? pack.sector_table : []).map(rec).find((r) => sector !== null && r.sector === sector)?.ticker);
  const v = f && f !== card.ticker ? get(f) : null;
  if (f && v !== null) out.push({ key: f, name: str(rowOf(pack.sector_table, f)?.sector) ?? FUND_NAMES[f] ?? f, ticker: f, value: v, z: sized(f) });
  return out;
}

const BREADTH = FEATURES.find((f) => f.key === "breadth_1d")!;
/**
 * How broad the day was: the day page's own measure, by its own name, and on a day some stocks had no close, of how
 * many. Not on a card that is itself about how many stocks rose, whose flag has its own figure for it.
 */
export function breadthOf(card: Card, pack: FactsPack): string | null {
  const v = fin(rec(pack.features)[BREADTH.key]);
  if (v === null || card.check === "under_surface") return null;
  const n = countedOn(pack.completeness);
  return `${BREADTH.label}: ${BREADTH.fmt(v)}${n ? `, counted on ${num(n.stocks, 0)} of ${num(n.members, 0)} stocks` : ""}.`;
}

export interface Lately { windows: { key: string; name: string; value: number }[]; fromHigh: number | null; fromLow: number | null; highOn: string | null; lowOn: string | null; line: { date: string; value: number }[] }
/** YEAR is today and the 252 closes before it, as the day page's own list of the year's highest closes counts it (decompose.py, edges). */
const QUARTER = 63, YEAR = 253;

/**
 * The longer windows, counted in stored closes and ending on the pack's day. One longer than the closes held is left
 * out, never shortened; so is one of a single day (the year's first session), which would be today's move again.
 */
export function lately(card: Card, packDate: string): Lately | null {
  const c = card.chart;
  // The VIX is an index in points: its percent moves over months read as a fund's return, so it has none.
  if (!c || !card.ticker || card.ticker === "VIX") return null;
  const n = c.closes.length;
  if (n !== c.dates.length || n < 6 || c.dates[n - 1] !== packDate || c.closes.some((v) => fin(v) === null || v <= 0)) return null;
  const last = c.closes[n - 1]!;
  const windows: Lately["windows"] = [];
  const add = (key: string, name: string, i: number) => { if (i >= 0 && i < n - 2) windows.push({ key, name, value: last / c.closes[i]! - 1 }); };
  add("5", "5 days", n - 1 - 5);
  add("21", "1 month", n - 1 - 21);
  add("63", "3 months", n - 1 - QUARTER);
  add("252", "1 year", n - YEAR);
  let y = n - 1;
  while (y >= 0 && c.dates[y]!.slice(0, 4) === packDate.slice(0, 4)) y--;
  add("ytd", "Since January 1", y);
  const year = n >= YEAR ? c.closes.slice(-YEAR) : null, high = year && Math.max(...year), low = year && Math.min(...year);
  // Closes are stored in four figures, so two days can hold the same one: the later is named. This day is named only when it
  // alone holds it, since the page can't tell which of two like closes was the higher.
  const on = (v: number | null) => {
    if (v === null || !year) return null;
    const i = year.lastIndexOf(v), before = year.lastIndexOf(v, -2);
    return c.dates[n - YEAR + (i === YEAR - 1 && before >= 0 ? before : i)]!;
  };
  const from = n - 1 - QUARTER;
  return {
    windows,
    fromHigh: high === null ? null : last / high - 1,
    fromLow: low === null ? null : last / low - 1,
    highOn: on(high),
    lowOn: on(low),
    line: from >= 0 ? c.closes.slice(from).map((v, i) => ({ date: c.dates[from + i]!, value: v / c.closes[from]! - 1 })) : [],
  };
}

export interface Other { id: string; name: string; change: number; z: number | null; unit: "pct" | "points" }
/** The same markets in the same order on every card, none chosen for how well it fits. */
export function otherMarkets(pack: FactsPack): Other[] {
  const out: Other[] = [];
  for (const [id, name] of [["TLT", "Long Treasuries"], ["UUP", "Dollar"], ["USO", "Oil"]] as const) {
    const r = rowOf(pack.glance, id), v = fin(r?.return);
    if (v !== null && !pack.held?.has(id)) out.push({ id, name, change: v, z: fin(r?.z), unit: "pct" });
  }
  // The older figure stands in only where the pack has no VIX row at all: one that is missing, from an earlier day, or
  // over more than one session is left out, and that figure is the same change without the mark that says so.
  const vix = vixRow(pack);
  const v = !vix ? fin(rec(pack.macro_glance).vix_change)
    : vix.missing || vix.stale === true || overSessions(vix) ? null : fin(vix.change);
  if (v !== null && !pack.held?.has("VIX")) out.push({ id: "VIX", name: "VIX", change: v, z: fin(vix?.z), unit: "points" });
  return out;
}
