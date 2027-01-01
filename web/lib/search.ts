/**
 * Search: what a reader can find by typing, from stored text only. Nothing here reads data or computes a figure; the
 * page (app/search/page.tsx) hands in what the existing readers returned, and every result links through hrefFor
 * (lib/entities.ts), so there is one source of each link.
 *
 * Matching: case, accents and curly quotes aside, every word of the query must match a word of the result's text: a
 * word of digits only must equal it ("3" is the 3rd, never the 30th, and never the 3 in 2023), any other word must
 * begin it ("infl" finds "inflation"); an ISO date is one word. Dates are written out by the existing helpers, so "dec 3",
 * "3 december", "2024-12" and "2024-12-03" find a day, and nothing turns a date into an instant in the server's zone.
 * No fuzziness and no score: results whose title begins with the query come first, then the stored order.
 */
import { hrefFor } from "./entities";
import { longDate, mediumDate } from "./format";
import { GROUP_TEXT, type Fund } from "./industries";
import { claimsByTheme, type LibraryBoard, type LibraryVersion } from "./library";
import type { GlossaryEntry } from "./glossary";

/** A query is cut to this many characters: it is echoed only as text, never into a pattern. */
export const MAX_QUERY = 100;
/** At most this many results of each kind are shown; past it, one line says more match, with no number. */
export const PER_KIND = 20;

/** An open set: releases and others can join later without changing a page that lists them by kind. */
export type ResultKind = "day" | "card" | "principle" | "fund" | "term";
export const KIND_ORDER: readonly ResultKind[] = ["day", "card", "principle", "fund", "term"];
export const KIND_HEAD: Record<ResultKind, string> = { day: "Days", card: "Cards", principle: "Principles", fund: "Funds", term: "Terms" };
/** The line under a kind's results when more match than are shown: no number, by ruling. */
export const MORE_TEXT: Record<ResultKind, string> = {
  day: "More days match; add a word to narrow.",
  // No word narrows one stock's cards.
  card: "Only the newest cards are shown.",
  principle: "More principles match; add a word to narrow.",
  fund: "More funds match; add a word to narrow.",
  term: "More terms match; add a word to narrow.",
};
/** In place of a kind whose source could not be read: never "no results" for what wasn't searched. */
export const UNREAD_TEXT: Record<ResultKind, string> = {
  day: "Days can’t be searched right now.",
  card: "Cards can’t be searched right now.",
  principle: "Principles can’t be searched right now.",
  fund: "Funds can’t be searched right now.",
  term: "Terms can’t be searched right now.",
};
export const HINT =
  "Search days by date, cards by stock or fund, principles by what they say, funds by name or ticker, and terms by name. Cards about the whole market aren’t searched.";
/** Under the Cards heading: what a card in the list says, and no more. */
export const CARDS_LEAD = "Days a stock or fund had a card, alone or in a pair, and what flagged it.";
/** At most this many stocks and funds are looked up for one query; where more match, only a ticker typed exactly is. */
export const MAX_NAMES = 5;
export const MORE_NAMES = `More than ${MAX_NAMES} stocks or funds match by name; add a word to see their cards.`;
/** Under a name's own cards where the read of those about pairs failed or came too late. */
export const PAIRS_UNREAD = "Cards about pairs could not be read.";
export const noCardText = (names: readonly string[]) => `No card on the days stored: ${names.join(", ")}.`;

/** One thing a reader can find: its stored title, one quiet stored line beside it, where it goes, and what is searched. */
export interface Item { kind: ResultKind; key: string; title: string; context: string; href: string; text: string }

/** A query as the page uses it: text only, trimmed, at most MAX_QUERY characters. */
export function cleanQuery(q: unknown): string {
  const s = Array.isArray(q) ? q[0] : q;
  return typeof s === "string" ? s.trim().slice(0, MAX_QUERY).trim() : "";
}

/** Lower case, accents dropped, curly quotes straightened. */
export function normalise(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();
}

/**
 * The words of a text or a query: runs of letters and digits, and digits joined by hyphens kept whole, so an ISO date
 * is one word: "2024-12" begins "2024-12-03", and "2024-12-03" never matches March 12 by its parts.
 */
export const words = (s: string): string[] => normalise(s).match(/\p{N}+(?:-\p{N}+)+|[\p{L}\p{N}]+/gu) ?? [];

const DIGITS = /^\p{N}+$/u;
/** Whether one query word matches one word of the text: digits must be equal, anything else must begin it. */
const wordMatches = (q: string, t: string) => (DIGITS.test(q) ? q === t : t.startsWith(q));

/** Whether every word of the query matches some word of the item's text. An empty query matches nothing. */
export function matches(item: Pick<Item, "text">, query: string): boolean {
  const qs = words(query);
  if (qs.length === 0) return false;
  const ts = words(item.text);
  return qs.every((q) => ts.some((t) => wordMatches(q, t)));
}

/** Whether the item's title begins with the query, read as words: these come first. */
function titleLeads(item: Item, query: string): boolean {
  const qs = words(query);
  const ts = words(item.title);
  return qs.length > 0 && qs.length <= ts.length && qs.every((q, i) => (i === qs.length - 1 ? wordMatches(q, ts[i]!) : q === ts[i]));
}

/** What a kind's search found: the results shown, whether more matched, and what else there is to say of the search. */
export type Found = { state: "ok"; shown: Item[]; more: boolean; notes?: string[]; partly?: true } | { state: "unread" };

/** Whether every kind was read, and whole: only then is "no results" said of everything. */
export const allRead = (found: Record<ResultKind, Found>): boolean => KIND_ORDER.every((k) => { const f = found[k]; return f.state === "ok" && !f.partly; });

/** Search one kind's items, in their stored order, title-leading matches first; at most PER_KIND. */
export function find(items: readonly Item[], query: string): Extract<Found, { state: "ok" }> {
  const hit = items.filter((i) => matches(i, query));
  const lead = hit.filter((i) => titleLeads(i, query));
  const rest = hit.filter((i) => !titleLeads(i, query));
  const all = [...lead, ...rest];
  return { state: "ok", shown: all.slice(0, PER_KIND), more: all.length > PER_KIND };
}

/** Days, newest first as the list stores them: the long date as title, its ISO date beside it. */
export function dayItems(dates: readonly string[]): Item[] {
  return dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).map((date) => ({
    kind: "day", key: date, title: longDate(date), context: date,
    href: hrefFor({ kind: "day", date }),
    text: `${date} ${longDate(date)} ${mediumDate(date)}`,
  }));
}

/**
 * Principles: current versions only (a superseded one would land the reader on a page that doesn't show it), in the
 * library's own order by theme. The statement as stored, without the "Claim: " the store may begin it with; the
 * theme's label beside it.
 */
export function principleItems(versions: readonly LibraryVersion[], board: LibraryBoard | null): Item[] {
  const current = versions.filter((v) => v.superseded_by === null || v.superseded_by === undefined);
  return claimsByTheme(current, board).flatMap(({ theme, claims }) => claims.map(({ v }) => {
    const statement = v.statement.replace(/^Claim: /, "");
    return {
      kind: "principle" as const, key: v.id, title: statement, context: theme.label,
      href: hrefFor({ kind: "principle", id: v.id }),
      text: `${statement} ${theme.label}`,
    };
  }));
}

/** Funds, in the board's order: the stored label as title; the ticker and its group beside it. */
export function fundItems(funds: readonly Fund[]): Item[] {
  return funds.map((f) => {
    const group = GROUP_TEXT[f.group] ?? f.group;
    return {
      kind: "fund" as const, key: f.ticker, title: f.label, context: `${f.ticker}, ${group}`,
      href: hrefFor({ kind: "fund", ticker: f.ticker }),
      text: `${f.label} ${f.name ?? ""} ${f.ticker} ${group}`,
    };
  });
}

/**
 * Terms, in the glossary's order (alphabetical): the name as title, its plain meaning beside it, the name and the other
 * names a reader may know it by searched. The meaning itself is not searched: "price" would find half the glossary.
 */
export function termItems(entries: readonly GlossaryEntry[]): Item[] {
  return entries.map((e) => ({
    kind: "term" as const, key: e.id, title: e.name, context: e.short,
    href: hrefFor({ kind: "term", id: e.id }),
    text: [e.name, ...(e.aliases ?? [])].join(" "),
  }));
}

/**
 * What the live region says once the results for the query on screen have landed: the number shown, never more than
 * the page lists, plus the no-number line when a kind is capped. A kind that wasn't read is said, so "no results"
 * is never claimed for it. The query is named, so two queries with as many results are each announced.
 */
export function announce(query: string, found: Record<ResultKind, Found>): string {
  const read = (k: ResultKind) => { const f = found[k]; return f.state === "ok" ? [f] : []; };
  const ok = KIND_ORDER.flatMap(read);
  const shown = ok.reduce((n, f) => n + f.shown.length, 0);
  const unread = KIND_ORDER.filter((k) => found[k].state === "unread");
  const head = shown === 0
    ? `No results for “${query}”${allRead(found) ? "" : " in what could be searched"}.`
    : `${shown} result${shown === 1 ? "" : "s"} for “${query}”.`;
  const more = [
    KIND_ORDER.some((k) => k !== "card" && read(k).some((f) => f.more)) ? " More match; add a word to narrow." : "",
    read("card").some((f) => f.more) ? ` ${MORE_TEXT.card}` : "",
    ...ok.flatMap((f) => f.notes ?? []).map((n) => ` ${n}`),
  ].join("");
  const gone = unread.length ? ` ${unread.map((k) => KIND_HEAD[k]).join(" and ")} couldn’t be searched.` : "";
  return `${head}${more}${gone}`;
}
