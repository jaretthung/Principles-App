/**
 * Where each thing a page names is shown: the one source of every cross-page link. Fed only by ids the data stores
 * (a date, a ticker, a driver id, a claim id), never by matching words in prose.
 *
 * - day: its day page.
 * - card: that card, open on its day page.
 * - fund: its row in the Returns table on /industries. The query tells the server which row to mark and lets it say
 *   which board's date the row is from; `from`, the day the link sits on, lets it say when that is not the day the
 *   reader came from (an equality test, no date arithmetic). The hash scrolls to the row.
 * - driver: the industries page's By driver view on that driver; `from`, the day the link sits on, as for a fund.
 * - principle: its detail on the principles page.
 * - term: its entry on /glossary.
 */
import type { Driver } from "./industries";
import { glossaryHref } from "./glossary";

export type Entity =
  | { kind: "day"; date: string }
  | { kind: "card"; date: string; id: string }
  | { kind: "fund"; ticker: string; from?: string }
  | { kind: "driver"; id: Driver; from?: string }
  | { kind: "principle"; id: string }
  | { kind: "term"; id: string };

/** The id of a fund's row on /industries, which the fund's links scroll to. */
export const fundRowId = (ticker: string) => `fund-${ticker}`;

/** A date as the pages write one, YYYY-MM-DD: what the industries page accepts in its `from` query. */
export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** A ticker as the board stores one: what the industries page accepts in its `fund` query. */
export const isTicker = (s: string) => /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(s);

export function hrefFor(e: Entity): string {
  switch (e.kind) {
    case "day":
      return `/days/${e.date}`;
    case "card":
      return `/days/${e.date}?card=${encodeURIComponent(e.id)}`;
    case "fund":
      return `/industries?fund=${encodeURIComponent(e.ticker)}${e.from ? `&from=${e.from}` : ""}#${fundRowId(e.ticker)}`;
    case "driver":
      return `/industries?driver=${e.id}${e.from ? `&from=${e.from}` : ""}#driver-title`;
    case "principle":
      return `/principles?claim=${encodeURIComponent(e.id)}`;
    case "term":
      return glossaryHref(e.id);
  }
}
