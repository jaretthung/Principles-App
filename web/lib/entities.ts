/**
 * Where each thing a page names is shown: the one source of every cross-page link. Fed only by ids the data stores
 * (a date, a ticker, a driver id, a claim id), never by matching words in prose.
 *
 * - day: its day page.
 * - fund: its row in the Returns table on /industries. The query tells the server which row to mark and lets it say
 *   which board's date the row is from; the hash scrolls to it.
 * - driver: the industries page's By driver view on that driver.
 * - principle: its detail on the principles page.
 */
import type { Driver } from "./industries";

export type Entity =
  | { kind: "day"; date: string }
  | { kind: "fund"; ticker: string }
  | { kind: "driver"; id: Driver }
  | { kind: "principle"; id: string };

/** The id of a fund's row on /industries, which the fund's links scroll to. */
export const fundRowId = (ticker: string) => `fund-${ticker}`;

/** A ticker as the board stores one: what the industries page accepts in its `fund` query. */
export const isTicker = (s: string) => /^[A-Z0-9][A-Z0-9.\-]{0,11}$/.test(s);

export function hrefFor(e: Entity): string {
  switch (e.kind) {
    case "day":
      return `/days/${e.date}`;
    case "fund":
      return `/industries?fund=${encodeURIComponent(e.ticker)}#${fundRowId(e.ticker)}`;
    case "driver":
      return `/industries?driver=${e.id}#driver-title`;
    case "principle":
      return `/principles?claim=${encodeURIComponent(e.id)}`;
  }
}
