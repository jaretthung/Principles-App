import "server-only";
import file from "@/data/instruments.json";
import { companyParts, companyText, whatItIs, type FactsPack } from "./card-facts";
import { mediumDate } from "./format";
import { heldBackNameMap } from "./provenance";
import type { Card } from "./types";

/*
 * What each instrument is called and what it is, from data/instruments.json, which only the analyst's export writes.
 * Read on the server alone: the file is about 100 KB and a page prints a handful of its rows, so it never goes to the
 * browser. It holds today's listing. A day's own pack comes first, because a company can have had another name then.
 */

interface Row {
  ticker: string; name: string; kind: string; source: string;
  listed?: string; sector?: string; sub_industry?: string; stands_for?: string; short_name?: string;
}

const ROWS = new Map((file.instruments as Row[]).map((r) => [r.ticker, r]));

/** Printed once on a page that shows a name from the file. */
export const NAMES_NOTE =
  `Names and industries as listed on ${mediumDate(file.read)}. On an older day the company may have had another name or business.`;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const own = (names: unknown, t: string): string | null => {
  const r = rec(names);
  const v = Object.hasOwn(r, t) ? r[t] : null;
  return typeof v === "string" && v.trim() && v.trim() !== t ? v.trim() : null;
};

/** The pack's own name for a ticker, or null: the run's held-back names first, then its display names. A ticker is no name. */
export function packName(ticker: string, pack: unknown): string | null {
  const p = rec(pack);
  return own(p.held_back_names, ticker) ?? own(rec(p.display).names, ticker);
}

export interface InstrumentInfo {
  name: string | null; company: boolean; industry: string | null; sector: string | null; standsFor: string | null;
  /** A fund's listed name, where the name printed is the pack's own label for it ("Gold" for SPDR Gold Shares). */
  listedAs: string | null;
}

/**
 * The name to print, and what the instrument is. The pack's name wins unless it is the listed one, which the file has
 * tidied. A company the pack calls something else gets nothing more from the file: that row is about the company as it
 * is listed now. A fund's name in the pack is only another label for the same fund. Null when neither knows the ticker.
 */
export function instrumentInfo(ticker: string | null | undefined, pack: unknown): InstrumentInfo | null {
  if (!ticker) return null;
  const row = ROWS.get(ticker);
  const stored = packName(ticker, pack);
  const none = { industry: null, sector: null, standsFor: null, listedAs: null };
  if (stored && (!row || (row.kind === "stock" && stored !== row.listed && stored !== row.name))) return { name: stored, company: row?.kind === "stock", ...none };
  if (!row) return null;
  const named = row.short_name ?? row.name;
  if (row.kind === "stock") return { ...none, name: named === ticker ? null : named, company: true, industry: row.sub_industry ?? null, sector: row.sector ?? null };
  const tag = ` (${ticker})`;
  const label = stored && !stored.includes(row.name) ? (stored.endsWith(tag) ? stored.slice(0, -tag.length) : stored) : null;
  return { ...none, name: label ?? named, company: false, standsFor: row.stands_for ?? null, listedAs: label ? row.name : null };
}

/** The name for a ticker beside which a row of the pack stores one of its own: that row's, else the day's, else the file's. */
export type Called = (ticker: string, stored?: string | null) => string | null;
export const calledOn = (pack: unknown): Called => (ticker, stored) =>
  instrumentInfo(ticker, own({ [ticker]: stored }, ticker) ? { held_back_names: { [ticker]: stored } } : pack)?.name ?? null;

/** For a running sentence: "US dollar (UUP)". A yield's code names a data series, not a ticker, so it stays out. */
export const nameWithTicker = (ticker: string, name: string | null): string =>
  !name ? ticker : ROWS.has(ticker) ? `${name} (${ticker})` : name;

/** A ticker as the page writes it on this day: "Analog Devices (ADI)", or the ticker alone where no name is held. */
export type Named = (ticker: string) => string;
export const namedOn = (pack: unknown): Named => {
  const called = calledOn(pack);
  return (ticker) => nameWithTicker(ticker, called(ticker));
};

/** The name printed for each ticker on this day, for the lines that take a map (lib/provenance.ts, named). */
export function pageNames(pack: { held_back_names?: unknown; display?: unknown }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [t, v] of Object.entries(heldBackNameMap(pack))) if (typeof v === "string") out[t] = v;
  for (const t of ROWS.keys()) {
    const name = instrumentInfo(t, pack)?.name;
    if (name) out[t] = name;
  }
  return out;
}

/** Whether the names file holds this ticker. */
export const isListed = (ticker: string): boolean => ROWS.has(ticker);
/** Every instrument in the file, with the words a reader may look for it by: its ticker, its name, what it stands for. */
export const listedWords = (): { ticker: string; text: string }[] =>
  [...ROWS.values()].map((r) => ({ ticker: r.ticker, text: [r.ticker, r.name, r.short_name, r.stands_for].filter(Boolean).join(" ") }));

export interface CardIs { name: string | null; what: string | null; listedAs: string | null }

/**
 * What a card is about: its name, then its business or what it stands for. The pack's own words come first. The file's
 * industry fills in only where the pack's sector is the file's too, or the pack gives none: another sector on that day
 * means the company was filed under another business then.
 */
export function cardIs(card: Card, pack: FactsPack): CardIs {
  if (card.subject.includes("|")) {
    // Both sides the same kind of name: what each stands for, or, where one stands for nothing or both for the same
    // thing, what each is listed as.
    const tickers = card.subject.split("|");
    const sides = tickers.map((t) => instrumentInfo(t, pack));
    const listed = sides.map((s, i) => s?.listedAs ?? s?.name ?? tickers[i]!).join(" and ");
    const stands = new Set(sides.map((s) => s?.standsFor));
    return stands.size === sides.length && !stands.has(null) && !stands.has(undefined)
      ? { name: [...stands].join(" and "), what: null, listedAs: listed }
      : { name: listed, what: null, listedAs: null };
  }
  const info = instrumentInfo(card.ticker ?? card.subject, pack);
  const parts = companyParts(card, pack);
  if (parts || info?.company) {
    const sector = parts?.sector ?? info?.sector ?? null;
    const industry = parts?.industry ?? (sector === info?.sector ? info?.industry ?? null : null);
    return { name: info?.name ?? null, what: companyText(industry, sector), listedAs: null };
  }
  const own = whatItIs(card, pack);
  const what = own?.endsWith("sector fund") ? own : info?.standsFor && info.standsFor !== info.name ? `Stands for: ${info.standsFor}` : null;
  return { name: info?.name ?? null, what, listedAs: info?.listedAs ?? null };
}
