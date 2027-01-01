import { describe, expect, it } from "vitest";
import industries from "@/fixtures/industries.json";
import library from "@/fixtures/library.json";
import { hrefFor } from "@/lib/entities";
import { longDate } from "@/lib/format";
import type { Fund } from "@/lib/industries";
import type { LibraryBoard, LibraryVersion } from "@/lib/library";
import {
  HINT, KIND_ORDER, MAX_QUERY, PER_KIND, announce, cleanQuery, dayItems, find, fundItems, matches, principleItems, termItems, type Found, type Item,
} from "@/lib/search";
import { GLOSSARY, glossaryEntries } from "@/lib/glossary";
import { stored } from "../stored";

const funds = industries.industry_board[0]!.board.funds as unknown as Fund[];
const versions = library.library_versions as unknown as LibraryVersion[];
const board = library.library_board[0]!.board as unknown as LibraryBoard;
const keys = (items: Item[]) => items.map((i) => i.key);
const days = (q: string, dates: string[]) => keys(dayItems(dates).filter((i) => matches(i, q)));

describe("the query", () => {
  it("is text only, trimmed, and at most 100 characters", () => {
    expect(cleanQuery("  oil  ")).toBe("oil");
    expect(cleanQuery("x".repeat(150))).toHaveLength(MAX_QUERY);
    expect(cleanQuery(["oil", "gold"])).toBe("oil");
    expect(cleanQuery(undefined)).toBe("");
    expect(cleanQuery(7)).toBe("");
  });

  it("matches nothing when empty, and a pattern-like query is only text", () => {
    const [d] = dayItems(["2024-12-03"]);
    expect(matches(d!, "")).toBe(false);
    expect(matches(d!, "   ")).toBe(false);
    expect(() => matches(d!, "(.*")).not.toThrow();
    expect(matches(d!, "(.*")).toBe(false);
    expect(matches(d!, ".*")).toBe(false);
  });

  it("ignores case, accents and curly quotes", () => {
    const item = { text: "Café d’Or Équipe" };
    expect(matches(item, "CAFE d'or")).toBe(true);
    expect(matches(item, "equipe")).toBe(true);
  });
});

describe("days, written out from the ISO date's parts", () => {
  const DEC = ["2024-12-30", "2024-12-13", "2024-12-03", "2024-12-02", "2023-12-02", "2024-03-12"];

  it("“dec 3” finds December 3 only: not Dec 2, Dec 13 or Dec 30, nor the 3 in 2023", () => {
    expect(days("dec 3", DEC)).toEqual(["2024-12-03"]);
    expect(days("3 december", DEC)).toEqual(["2024-12-03"]);
    expect(days("December 3, 2024", DEC)).toEqual(["2024-12-03"]);
  });

  it("an ISO date, a month of one, a year, a weekday", () => {
    expect(days("2024-12-03", DEC)).toEqual(["2024-12-03"]);
    expect(days("2024-12", DEC)).toEqual(["2024-12-30", "2024-12-13", "2024-12-03", "2024-12-02"]);
    expect(days("2023", DEC)).toEqual(["2023-12-02"]);
    expect(days("fri", DEC)).toEqual(["2024-12-13"]);
    // The month of an ISO date never matches by its parts: "12" alone is the 12th, not December.
    expect(days("12", DEC)).toEqual(["2024-03-12"]);
  });

  it("the title is the long date as the pages write it, the ISO date beside it; never a shifted day", () => {
    const [d] = dayItems(["2024-12-03"]);
    expect(d!.title).toBe(longDate("2024-12-03"));
    expect(d!.title).toBe("Tuesday, December 3, 2024");
    expect(d!.context).toBe("2024-12-03");
    expect(d!.href).toBe(hrefFor({ kind: "day", date: "2024-12-03" }));
    expect(dayItems(["not a date", "2024-1-3"])).toEqual([]);
  });
});

describe("principles", () => {
  it("current versions only: a superseded version is never a result", () => {
    const v1 = { ...versions[0]!, version: 1, superseded_by: 2, statement: "An old wording about copper." };
    const v2 = { ...versions[0]!, version: 2, superseded_by: null, statement: "A new wording about zinc." };
    const items = principleItems([v1, v2], null);
    expect(items.map((i) => i.title)).toEqual(["A new wording about zinc."]);
    expect(items.filter((i) => matches(i, "copper"))).toEqual([]);
  });

  it("the stored statement as title, without a leading “Claim: ”; its theme's label beside it; no id shown", () => {
    const v = versions[0]!;
    const statement = stored(v.statement, `library_versions ${v.id}.statement`);
    const items = principleItems(versions, board);
    const item = items.find((i) => i.key === v.id)!;
    expect(item.title).toBe(statement.replace(/^Claim: /, ""));
    expect(item.context).toBe(stored(board.entries.find((e) => e.id === v.id)?.theme?.label, `${v.id} theme.label`));
    expect(item.href).toBe(hrefFor({ kind: "principle", id: v.id }));
    for (const i of items) expect(`${i.title} ${i.context}`).not.toContain(i.key);
    expect(principleItems([{ ...v, statement: "Claim: Copper leads." }], null)[0]!.title).toBe("Copper leads.");
  });
});

describe("funds", () => {
  it("the stored label as title, the ticker and its group beside it, linked to its row", () => {
    const xle = funds.find((f) => f.ticker === "XLE")!;
    const item = fundItems(funds).find((i) => i.key === "XLE")!;
    expect(item.title).toBe(stored(xle.label, "XLE label"));
    expect(item.context).toBe("XLE, Sectors");
    expect(item.href).toBe(hrefFor({ kind: "fund", ticker: "XLE" }));
    // By ticker, label or stored name.
    expect(keys(find(fundItems(funds), "xle").shown)).toEqual(["XLE"]);
    expect(keys(find(fundItems(funds), "select sector energy").shown)).toEqual(["XLE"]);
  });
});

describe("order and the cap", () => {
  const items = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({
    kind: "fund", key: `K${i}`, title: i === n - 1 ? "Oil" : `Fund ${i} oil`, context: "", href: "/", text: i === n - 1 ? "Oil" : `Fund ${i} oil`,
  }));

  it("titles that begin with the query come first, then the stored order", () => {
    expect(keys(find(items(4), "oil").shown)).toEqual(["K3", "K0", "K1", "K2"]);
  });

  it(`at most ${PER_KIND} shown; past it, “more” without a number`, () => {
    const f = find(items(PER_KIND + 5), "oil");
    expect(f.shown).toHaveLength(PER_KIND);
    expect(f.more).toBe(true);
    const g = find(items(PER_KIND), "oil");
    expect(g.shown).toHaveLength(PER_KIND);
    expect(g.more).toBe(false);
  });
});

describe("what the live region says", () => {
  const ok = (n: number, more = false): Found => ({ state: "ok", shown: Array.from({ length: n }, () => ({}) as Item), more });

  it("the number shown, never more, naming the query", () => {
    expect(announce("oil", { day: ok(0), card: ok(0), principle: ok(2), fund: ok(1), term: ok(0) })).toBe("3 results for “oil”.");
    expect(announce("xle", { day: ok(0), card: ok(0), principle: ok(0), fund: ok(1), term: ok(0) })).toBe("1 result for “xle”.");
    expect(announce("zzz", { day: ok(0), card: ok(0), principle: ok(0), fund: ok(0), term: ok(0) })).toBe("No results for “zzz”.");
  });

  it("when a kind is capped: the shown count, and the line with no number", () => {
    expect(announce("2024", { day: ok(PER_KIND, true), card: ok(0), principle: ok(0), fund: ok(0), term: ok(0) }))
      .toBe(`${PER_KIND} results for “2024”. More match; add a word to narrow.`);
  });

  it("what a kind says besides its results is said too, after the count", () => {
    expect(announce("nike", { day: ok(0), card: { ...ok(0), notes: ["No card on the days stored: Nike (NKE)."] } as Found, principle: ok(0), fund: ok(0), term: ok(0) }))
      .toBe("No results for “nike”. No card on the days stored: Nike (NKE).");
  });

  it("a kind that wasn't read is said, and “no results” is never claimed for it", () => {
    expect(announce("oil", { day: ok(0), card: ok(0), principle: { state: "unread" }, fund: ok(0), term: ok(0) }))
      .toBe("No results for “oil” in what could be searched. Principles couldn’t be searched.");
    expect(announce("oil", { day: ok(1), card: ok(0), principle: ok(0), fund: { state: "unread" }, term: ok(0) }))
      .toBe("1 result for “oil”. Funds couldn’t be searched.");
  });
});

describe("terms", () => {
  const terms = termItems(glossaryEntries());

  it("every glossary entry, in the glossary's order, each linking to its entry", () => {
    expect(terms.map((t) => t.key)).toEqual(glossaryEntries().map((e) => e.id));
    for (const t of terms) {
      expect(t.kind).toBe("term");
      expect(t.href).toBe(`/glossary#${t.key}`);
      expect(t.title).toBe(GLOSSARY.get(t.key)!.name);
      expect(t.context).toBe(GLOSSARY.get(t.key)!.short);
    }
  });

  it("found by name and by another name a reader may know it by, not by its meaning", () => {
    expect(find(terms, "robust").shown.map((t) => t.key)).toContain("robust-z");
    const aliased = glossaryEntries().find((e) => (e.aliases ?? []).length > 0)!;
    expect(find(terms, aliased.aliases![0]!).shown.map((t) => t.key)).toContain(aliased.id);
    // "luck" is in the p-value's meaning, not its name: the meaning is not searched.
    expect(GLOSSARY.get("p-value")!.short).toMatch(/luck/);
    expect(find(terms, "luck").shown.map((t) => t.key)).not.toContain("p-value");
  });

  it("the hint says terms are searched by name, and which cards are found", () => {
    expect(HINT).toMatch(/terms by name/);
    expect(HINT).toMatch(/Cards about the whole market aren’t searched\.$/);
    expect(HINT).not.toMatch(/pair/);
    expect(KIND_ORDER).toEqual(["day", "card", "principle", "fund", "term"]);
  });
});
