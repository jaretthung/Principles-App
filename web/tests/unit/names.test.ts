import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardIs, instrumentInfo, NAMES_NOTE, packName, pageNames } from "@/lib/names";
import type { FactsPack } from "@/lib/card-facts";
import type { Card } from "@/lib/types";

/** The names file as build wrote it, read from disk: these tests hold its shape, not the page's reading of it. */
const file = JSON.parse(readFileSync("data/instruments.json", "utf8")) as { read: string; instruments: Record<string, unknown>[] };

describe("the names file's shape", () => {
  it("has a read date and one row per ticker, each with a name, a kind and a source, and no field the page doesn't know", () => {
    expect(file.read).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Set(file.instruments.map((r) => r.ticker)).size).toBe(file.instruments.length);
    const known = ["ticker", "name", "kind", "source", "listed", "sector", "sub_industry", "stands_for", "short_name"];
    for (const r of file.instruments) {
      for (const k of ["ticker", "name", "kind", "source"]) expect(r[k], `${String(r.ticker)} ${k}`).toEqual(expect.stringMatching(/\S/));
      expect(Object.keys(r).filter((k) => !known.includes(k)), String(r.ticker)).toEqual([]);
      // Optional fields are left out when there is nothing to say, never empty.
      for (const v of Object.values(r)) expect(v, String(r.ticker)).toEqual(expect.stringMatching(/\S/));
      // A stock has its listed name and its sector; a fund or an index says what it stands for.
      for (const k of r.kind === "stock" ? ["listed", "sector"] : ["stands_for"]) expect(r, String(r.ticker)).toHaveProperty(k);
    }
  });
});

describe("the name printed for an instrument", () => {
  const pack = (names: Record<string, unknown>) => ({ display: { names } });

  it("no name in the pack: the file's, with its industry and sector", () => {
    expect(instrumentInfo("NVDA", {})).toMatchObject({ name: "Nvidia", company: true, industry: "Semiconductors", sector: "Information Technology", standsFor: null });
    expect(instrumentInfo("XLV", null)).toMatchObject({ name: "Health Care Select Sector", company: false, industry: null, sector: null, standsFor: "Health Care", listedAs: null });
  });

  it("the pack's name is the listed one: the file's tidied name", () => {
    expect(instrumentInfo("SJM", pack({ SJM: "J.M. Smucker Company (The)" }))?.name).toBe("J.M. Smucker Company");
  });

  it("the pack's name is the tidied one already: the same company, with its industry and sector", () => {
    expect(instrumentInfo("SJM", pack({ SJM: "J.M. Smucker Company" })))
      .toMatchObject({ name: "J.M. Smucker Company", industry: "Packaged Foods & Meats", sector: "Consumer Staples" });
  });

  it("a held-back name and a display name that differ: the held-back one, which the run stored for that ticker", () => {
    expect(packName("NVDA", { held_back_names: { NVDA: "Held Name" }, ...pack({ NVDA: "Display Name" }) })).toBe("Held Name");
  });

  it("the pack's name is another: the pack's, and nothing from the file, which is about the company as listed now", () => {
    expect(instrumentInfo("NVDA", pack({ NVDA: "Old Name Corp" }))).toEqual({ name: "Old Name Corp", company: true, industry: null, sector: null, standsFor: null, listedAs: null });
  });

  it("a ticker stored as its own name is no name", () => {
    expect(packName("AAPL", { held_back_names: { AAPL: "AAPL" } })).toBeNull();
    expect(instrumentInfo("AAPL", { held_back_names: { AAPL: "AAPL" } })?.name).toBe("Apple Inc.");
  });

  it("the pack's own label for a market is another name for the same fund: its tag is dropped, and the fund's listed name is kept beside it", () => {
    expect(instrumentInfo("GLD", pack({ GLD: "Gold (GLD)" }))).toMatchObject({ name: "Gold", standsFor: "Gold", listedAs: "SPDR Gold Shares" });
    // A label that only spells the name out is the name.
    expect(instrumentInfo("VIX", pack({ VIX: "VIX (CBOE Volatility Index)" }))).toMatchObject({ name: "CBOE Volatility Index", listedAs: null });
  });

  it("a short name where there is one; a company named by its ticker has no name to add", () => {
    expect(instrumentInfo("TSM", {})?.name).toBe("Taiwan Semiconductor Manufacturing");
    expect(instrumentInfo("IBM", {})).toMatchObject({ name: null, industry: "IT Consulting & Other Services" });
  });

  it("an instrument in neither: nothing", () => {
    expect(instrumentInfo("ZZZZ", {})).toBeNull();
    expect(instrumentInfo(null, {})).toBeNull();
    // Not a row, whatever an object inherits.
    expect(instrumentInfo("constructor", {})).toBeNull();
  });

  it("the note says when they were read, and that an older day may differ", () => {
    expect(NAMES_NOTE).toBe("Names and industries as listed on Dec 25, 2026. On an older day the company may have had another name or business.");
  });
});

describe("what a card says it is about", () => {
  const card = (over: Record<string, unknown>) => ({ subject: "X", ticker: "X", check: "size", lead: { subject: "X", detail: {} }, members: [], ...over }) as unknown as Card;
  const pack = (over: Record<string, unknown> = {}) => ({ date: "2026-11-24", ...over }) as FactsPack;
  const stock = (t: string, over: Record<string, unknown> = {}) => card({ subject: t, ticker: t, split: { ticker: t }, ...over });

  it("a company: its name, and its industry from the file beside the pack's sector", () => {
    const sector = { cause_candidates: { peers_by: "sector", peer_group: "Industrials" } };
    expect(cardIs(stock("KTOS", sector), pack())).toEqual({ name: "Kratos Defense & Security Solutions", what: "Company in Aerospace & Defense, Industrials", listedAs: null });
    // With nothing in the pack, a company of the file is still one.
    expect(cardIs(card({ subject: "KTOS", ticker: "KTOS" }), pack()).what).toBe("Company in Aerospace & Defense, Industrials");
  });

  it("the pack's own industry wins; another sector on that day takes no industry from the file", () => {
    expect(cardIs(stock("KTOS", { cause_candidates: { peers_by: "industry", peer_group: "Drones" }, split: { ticker: "KTOS", sector_fund: "XLI" } }),
      pack({ sector_table: [{ ticker: "XLI", sector: "Industrials" }] })).what).toBe("Company in Drones, Industrials");
    expect(cardIs(stock("KTOS", { cause_candidates: { peers_by: "sector", peer_group: "Information Technology" } }), pack()).what).toBe("Company in Information Technology");
  });

  it("a company the pack calls something else keeps the pack's name and the pack's sector only", () => {
    expect(cardIs(stock("KTOS", { cause_candidates: { peers_by: "sector", peer_group: "Industrials" } }), pack({ display: { names: { KTOS: "Wireless Facilities" } } })))
      .toEqual({ name: "Wireless Facilities", what: "Company in Industrials", listedAs: null });
  });

  it("a fund: its name and what it stands for, said once; a sector fund in the pack's words", () => {
    const names = { display: { names: { GLD: "Gold (GLD)", TLT: "iShares 20+ Year Treasury Bond" } } };
    expect(cardIs(card({ subject: "GLD", ticker: "GLD" }), pack(names))).toEqual({ name: "Gold", what: null, listedAs: "SPDR Gold Shares" });
    expect(cardIs(card({ subject: "TLT", ticker: "TLT" }), pack(names))).toEqual({ name: "iShares 20+ Year Treasury Bond", what: "Stands for: Long Treasuries", listedAs: null });
    expect(cardIs(card({ subject: "XLRE", ticker: "XLRE" }), pack({ sector_table: [{ ticker: "XLRE", sector: "Real Estate" }] })))
      .toEqual({ name: "Real Estate Select Sector", what: "Real Estate sector fund", listedAs: null });
  });

  it("the fear gauge, which has no ticker, and a pair, which has two", () => {
    expect(cardIs(card({ subject: "VIX", ticker: null }), pack())).toEqual({ name: "CBOE Volatility Index", what: "Stands for: Expected S&P 500 volatility", listedAs: null });
    const pair = (subject: string) => cardIs(card({ subject, ticker: null }), pack({ display: { names: { SPY: "S&P 500 (SPY)" } } }));
    expect(pair("SPY|TLT")).toEqual({ name: "S&P 500 and Long Treasuries", what: null, listedAs: "SPDR S&P 500 ETF and iShares 20+ Year Treasury Bond" });
    // Never one of each, and never the same words twice.
    expect(pair("SPY|NVDA")).toEqual({ name: "SPDR S&P 500 ETF and Nvidia", what: null, listedAs: null });
    expect(pair("NVDA|AMD")).toEqual({ name: "Nvidia and Advanced Micro Devices", what: null, listedAs: null });
    expect(pair("SOXX|SMH")).toEqual({ name: "iShares Semiconductor ETF and VanEck Semiconductor ETF", what: null, listedAs: null });
    expect(pair("SPY|ZZZZ").name).toBe("SPDR S&P 500 ETF and ZZZZ");
  });

  it("a card about no instrument, or one neither knows, says nothing", () => {
    for (const s of ["topic:chips", "event:CPI", "market:breadth", "ZZZZ"]) {
      expect(cardIs(card({ subject: s, ticker: s === "ZZZZ" ? s : null }), pack())).toEqual({ name: null, what: null, listedAs: null });
    }
  });
});

describe("the names for the held-back lines", () => {
  it("the day's own name, tidied, else the file's; a ticker with no name in either stays out", () => {
    const names = pageNames({ held_back_names: { AAPL: "AAPL", SJM: "J.M. Smucker Company (The)", QQQQ: "Another Fund" }, display: { names: { GLD: "Gold (GLD)" } } });
    expect(names).toMatchObject({ AAPL: "Apple Inc.", SJM: "J.M. Smucker Company", QQQQ: "Another Fund", GLD: "Gold", MSFT: "Microsoft" });
    expect(names).not.toHaveProperty("IBM");
  });
});
