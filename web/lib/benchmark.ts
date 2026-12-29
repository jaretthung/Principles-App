/**
 * A fund's gap with its index, as the pack's benchmark check measured it. A fund can be checked two ways, against its
 * index rebuilt from members and against the level FRED publishes, so one gap can be there twice.
 */
import type { Benchmark, BenchmarkComparison, BenchmarkGap } from "./types";
import { andList, movedBy, pct, pctSign } from "./format";

export interface Measured { c: BenchmarkComparison; g: BenchmarkGap }

const day = (g: BenchmarkGap) => g.date.slice(0, 10);
const stateToday = (c: BenchmarkComparison) => c.state_today ?? c.state;

/** "rebuilt from its members", with the share of the index that was rebuilt when it prints as less than all of it. */
function membersText({ c, g }: Measured): string {
  const w = c.weight_covered?.[day(g)];
  const share = typeof w === "number" ? pct(w, { digits: 0, sign: false }) : "100%";
  return share === "100%" ? "rebuilt from its members" : `rebuilt from its members, ${share} of the index weight`;
}

const printed = ({ c, g }: Measured) => [c.fund, day(g), pct(g.fund_return), pct(g.index_return), pct(g.gap)].join("|");

/** The gaps in their order, with those that print the same figures for one fund and day together. */
export function sameFigures(rows: Measured[]): Measured[][] {
  const groups = new Map<string, Measured[]>();
  for (const r of rows) groups.set(printed(r), [...(groups.get(printed(r)) ?? []), r]);
  return [...groups.values()];
}

/**
 * "SPY closed 0.63% above the S&P 500 (SPY −0.31%, S&P 500 −0.94%, rebuilt from its members)". Above or below as the
 * gap prints: one that prints as 0.00% closed "level with" the index, with no figure. The rows all print the same.
 */
export function gapSentence(rows: Measured[]): string {
  const { c, g } = rows[0]!;
  const dir = pctSign(g.gap);
  const side = g.gap === null ? "apart from" : dir > 0 ? "above" : dir < 0 ? "below" : "level with";
  const size = g.gap === null || dir === 0 ? "" : `${pct(Math.abs(g.gap), { sign: false })} `;
  const hows = rows.map((r) => (r.c.against === "members" ? membersText(r) : `as published by FRED (${r.c.against})`));
  const how = hows.length > 1 && hows[0]!.includes(", ") ? `${hows[0]}, and ${andList(hows.slice(1))}` : andList(hows);
  return `${c.fund} closed ${size}${side} the ${c.index} (${c.fund} ${pct(g.fund_return)}, ${c.index} ${pct(g.index_return)}, ${how})`;
}

/**
 * For a card that shows SPY's return: that SPY parted from its index on the pack's own day, and what the index did.
 * Null when it didn't, and when the two checks disagree on whether it did. With two different figures it gives neither:
 * the day's notice has both. A figure only one check could give names that check.
 */
export function spyGapText(benchmark: Benchmark | null | undefined, date: string): string | null {
  const checks = (benchmark?.comparisons ?? []).filter((c) => c.fund === "SPY");
  const rows = checks.flatMap((c) => c.gaps.filter((g) => day(g) === date).map((g) => ({ c, g })));
  // A check without a gap that day matched, unless it says it could not be made.
  if (rows.length === 0 || checks.some((c) => stateToday(c) !== "unchecked" && !rows.some((r) => r.c === c))) return null;
  const { c, g } = rows[0]!;
  const parted = "SPY parted from its index this day";
  if (sameFigures(rows).length > 1 || typeof g.index_return !== "number") return `${parted}.`;
  const source = rows.length > 1 ? "" : ` (${c.against === "members" ? membersText(rows[0]!) : "as published by FRED"})`;
  return `${parted}: the ${c.index} itself ${movedBy(g.index_return)}${source}.`;
}
