import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import { CARD_REF_SLOTS, STOCK_CARDS_SELECT, stockCardsFromRows, type StockCard } from "@/lib/card-refs";
import { CHECK_LABELS } from "@/lib/describe";
import { mediumDate } from "@/lib/format";
import { MAX_NAMES, MORE_NAMES, PER_KIND, announce, type Found } from "@/lib/search";
import type { Brief } from "@/lib/types";

/* The days one stock or fund had a card: found by name in search, and listed at the end of a card's answer. A date and
   what flagged it, and never a cause, a title, a size or a direction: each of those cards still asks its question. */

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
type Read = (ticker: string, days: number, except?: string) => Promise<StockCard[]>;
const store = vi.hoisted(() => ({ read: null as unknown, asked: [] as string[] }));
vi.mock("@/lib/briefs", async (orig) => {
  const own = await orig<typeof import("@/lib/briefs")>();
  return { ...own, briefCardsOf: (...a: Parameters<Read>) => { store.asked.push(a[0]); return ((store.read as Read | null) ?? own.briefCardsOf)(...a); } };
});
const { everyDayHref, findCards, otherDays, tickersFor, OTHER_DAYS_MS, OTHER_DAYS_SHOWN, SEARCH_CARDS_MS } = await import("@/lib/stock-cards");
const { DayView } = await import("@/components/DayView");
const { default: SearchPage } = await import("@/app/search/page");

const briefs = fixtures.briefs as unknown as Brief[];
const cards = briefs.flatMap((b) => b.data_pack.cards.map((c) => ({ date: b.date, c })));
const card = (ticker: string, date: string, check = "size"): StockCard => ({ ticker, date, check, id: `${check}-${ticker.toLowerCase()}` });
const ok = (f: Found) => { if (f.state !== "ok") throw new Error("unread"); return f; };
const dates = (n: number) => Array.from({ length: n }, (_, i) => `2024-01-${String(31 - i).padStart(2, "0")}`);
const never = () => new Promise<StockCard[]>(() => {});

let warn: ReturnType<typeof vi.spyOn>, error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
  store.read = null; store.asked = [];
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { warn.mockRestore(); error.mockRestore(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("which stocks and funds a query names", () => {
  it("by the start of a word in the name, what a fund stands for, or the ticker, in any case", () => {
    for (const [q, t] of [["intel", "INTC"], ["Johnson & J", "JNJ"], ["3m", "MMM"], ["intc", "INTC"], ["brk.b", "BRK-B"], ["russell", "IWM"]] as const) {
      expect(tickersFor(q).tickers, q).toContain(t);
      expect(tickersFor(q).more, q).toBe(false);
    }
    expect(tickersFor("dec 3")).toEqual({ tickers: [], more: false });
  });

  it("a ticker typed exactly is taken however many names match too, and is the first; the rest are then not guessed at", () => {
    for (const t of ["T", "V", "A"]) expect(tickersFor(t.toLowerCase()), t).toEqual({ tickers: [t], more: true });
    expect(tickersFor("energy")).toEqual({ tickers: [], more: true });
    expect(tickersFor("ma").tickers[0]).toBe("MA");
  });

  it("only the names file's own tickers are ever asked for, whatever is typed", async () => {
    const listed = /^[A-Z0-9]+(-[A-Z]+)?$/;
    for (const q of ['intel"}],[{"ticker":"SPY', "intel)", "{intel}", "[intel],", "intel' or 1=1", '"', "%", "cs.[]", "INTC,JNJ", "a".repeat(100)]) {
      store.asked = [];
      store.read = async () => [];
      await findCards(q);
      for (const t of store.asked) expect(t, q).toMatch(listed);
      expect(store.asked.length, q).toBeLessThanOrEqual(MAX_NAMES);
    }
    store.asked = [];
    await findCards("intel)");
    expect(store.asked).toEqual(["INTC"]);
  });
});

describe("cards in search", () => {
  it("every stored card about one stock or fund is found by its ticker, and shows its date and what flagged it, and nothing else of it", async () => {
    const single = cards.filter(({ c }) => c.ticker);
    expect(single).toHaveLength(23);
    for (const { date, c } of single) {
      const item = ok(await findCards(c.ticker!)).shown.find((i) => i.key === `${date} ${c.id}`)!;
      expect(item.href).toBe(`/days/${date}?card=${c.id}`);
      expect(item.title, c.id).toMatch(new RegExp(`^.+ \\(${c.ticker}\\), ${mediumDate(date)}$`));
      expect(item.context, c.id).toBe(CHECK_LABELS[c.check]);
      expect(Object.keys(item).sort()).toEqual(["context", "href", "key", "kind", "text", "title"]);
      expect(item.text).toBe("");
    }
    // Nor is anything else of a card asked of the database.
    const fields = STOCK_CARDS_SELECT.split(",").slice(1).map((f) => /^[ctk](\d):data_pack->cards->\1->>(id|ticker|check)$/.exec(f)?.[2]);
    expect(fields).toHaveLength(3 * CARD_REF_SLOTS);
    expect(fields).not.toContain(undefined);
  });

  it("a card about a pair is found by neither side", async () => {
    for (const q of ["spy", "tlt"]) expect(ok(await findCards(q)).shown, q).toEqual([]);
  });

  it("newest first across the names, twenty at most, and says so without telling the reader to add a word", async () => {
    store.read = async (t: string) => (t === "GOOGL" ? dates(PER_KIND).map((d) => card(t, d)) : [card(t, "2025-02-03")]);
    const f = ok(await findCards("alphabet"));
    expect(store.asked.sort()).toEqual(["GOOG", "GOOGL"]);
    expect(f.shown).toHaveLength(PER_KIND);
    expect(f.shown[0]!.key).toBe("2025-02-03 size-goog");
    expect(f.more).toBe(true);
    const none: Found = { state: "ok", shown: [], more: false };
    expect(announce("alphabet", { day: none, card: f, principle: none, fund: none, term: none }))
      .toBe("20 results for “alphabet”. Only the newest cards are shown.");
  });

  it("the ticker typed exactly keeps its cards, however many newer ones a name it also matches has", async () => {
    store.read = async (t: string, days: number) => (t === "MET" ? dates(6) : t === "META" ? dates(21).map((d) => d.replace("2024", "2025")) : []).slice(0, days).map((d) => card(t, d));
    const f = ok(await findCards("met"));
    expect(store.asked).toEqual(["MET", "META", "MTD"]); // Mettler-Toledo too: it has none
    const of = f.shown.map((i) => i.key.split("-").at(-1));
    expect(of).toEqual([...Array(6).fill("met"), ...Array(14).fill("meta")]);
    expect(f.shown.map((i) => i.key).slice(0, 7)).toEqual([...dates(6).map((d) => `${d} size-met`), "2025-01-31 size-meta"]);
    expect(f.more).toBe(true);
  });

  it("one line for all the names without a card, and one where too many names match", async () => {
    store.read = async (t: string) => (t === "GOOG" ? [card(t, "2025-02-03")] : []);
    expect(ok(await findCards("alphabet")).notes).toEqual(["No card on the days stored: Alphabet Inc. (Class A) (GOOGL)."]);
    store.read = async () => [];
    expect(ok(await findCards("alphabet")).notes).toEqual(["No card on the days stored: Alphabet Inc. (Class A) (GOOGL), Alphabet Inc. (Class C) (GOOG)."]);
    store.asked = [];
    expect(ok(await findCards("energy")).notes).toEqual([MORE_NAMES]);
    expect(store.asked).toEqual([]);
    expect(ok(await findCards("zzzz"))).toEqual({ state: "ok", shown: [], more: false, notes: [] });
  });

  it("a read that fails for one name, or answers none in three seconds, is unread, and “no card” is never said of it", async () => {
    store.read = async (t: string) => { if (t === "GOOG") throw new Error("statement timeout"); return []; };
    expect(await findCards("alphabet")).toEqual({ state: "unread" });
    expect(error).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    store.read = never;
    let got: Found | null = null;
    const waiting = findCards("intel").then((f) => { got = f; });
    await vi.advanceTimersByTimeAsync(SEARCH_CARDS_MS - 1);
    expect(got).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(got).toEqual({ state: "unread" });
    expect(SEARCH_CARDS_MS).toBe(3000);
  });
});

describe("a card's other days", () => {
  it("the other day, an earlier or a later one, and never the day the reader is on", async () => {
    expect(await otherDays("JNJ", "2024-12-03")).toEqual({ state: "ok", cards: [card("JNJ", "2024-07-16", "volume")], more: false });
    expect(await otherDays("JNJ", "2024-07-16")).toMatchObject({ cards: [{ date: "2024-12-03", id: "streak-jnj-200d" }] });
    expect(await otherDays("INTC", "2024-10-11")).toEqual({ state: "ok", cards: [], more: false });
  });

  it("asks nothing for a card about a pair, or a ticker the names file does not hold", async () => {
    for (const t of [null, undefined, "", "SPY|TLT", 'X"}]']) expect(await otherDays(t, "2024-12-03")).toBeNull();
    expect(store.asked).toEqual([]);
  });

  it("a read that fails or takes over a second is said to be missing, not that there are none", async () => {
    store.read = async () => { throw new Error("statement timeout"); };
    expect(await otherDays("JNJ", "2024-12-03")).toEqual({ state: "unread" });
    expect(warn).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    store.read = never;
    const waiting = otherDays("JNJ", "2024-12-03");
    await vi.advanceTimersByTimeAsync(OTHER_DAYS_MS);
    expect(await waiting).toEqual({ state: "unread" });
    expect(OTHER_DAYS_MS).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a day's two cards of one stock are both read, in the day's order, and a row that is not whole gives none", () => {
    const row = { date: "2024-12-03", c0: "size-jnj", t0: "JNJ", k0: "size", c1: "volume-ko", t1: "KO", k1: "volume", c2: "streak-jnj", t2: "JNJ", k2: null, c3: null, t3: "JNJ" };
    expect(stockCardsFromRows([row, { ...row, date: null }], "JNJ")).toEqual([
      { date: "2024-12-03", id: "size-jnj", ticker: "JNJ", check: "size" }, { date: "2024-12-03", id: "streak-jnj", ticker: "JNJ", check: "" }]);
  });
});

describe("on the page", () => {
  const draw = async (date: string, id?: string) => {
    const brief = briefs.find((b) => b.date === date)!;
    return renderToStaticMarkup(await DayView({ brief, sp: id ? { card: id } : {}, at: `/days/${date}` }));
  };
  const list = (html: string) => /<section class="other-days".*?<\/section>/s.exec(html)?.[0] ?? null;

  it("no read on a day of tiles or on a pair's card; one on an open card about one stock", async () => {
    for (const [date, id, asked] of [["2024-07-16", undefined, []], ["2024-12-03", undefined, []], ["2024-10-11", undefined, []], ["2024-07-16", "broken-pair-spy-tlt", []], ["2024-07-16", "no-such-card", []], ["2024-07-16", "volume-jnj", ["JNJ"]]] as const) {
      store.asked = [];
      const html = await draw(date, id);
      expect(store.asked, `${id}`).toEqual(asked);
      expect(list(html) !== null, `${id}`).toBe(asked.length > 0);
    }
  });

  it("stands in the part of the page the answer waits in, after what else happened and before the way back", async () => {
    const html = await draw("2024-12-03", "streak-jnj-200d");
    const at = (s: string) => { const i = html.indexOf(s); expect(i, s).toBeGreaterThan(0); return i; };
    const why = at('data-testid="card-why"');
    // The nearest gate above it holds it: the head script hides a gate's body before the first paint.
    expect(html.lastIndexOf('class="why-gate__body"', why)).toBeGreaterThan(html.lastIndexOf('data-testid="your-call"', why));
    expect([why, at('data-testid="cause-candidates"'), at('data-testid="other-days"'), at('data-testid="why-again"')]).toEqual([...[why, at('data-testid="cause-candidates"'), at('data-testid="other-days"'), at('data-testid="why-again"')]].sort((a, b) => a - b));
    const text = list(html)!.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
    expect(text).toBe("|Johnson &amp; Johnson on other days|Days JNJ had a card, and what flagged it.|Jul 16, 2024|Volume|");
    expect(list(html)).toContain('href="/days/2024-07-16?card=volume-jnj"');
  });

  it("the way back is the end of the card: nothing the explanation opened stands after it", async () => {
    // With related moves and a split after the explanation; the split alone; related moves alone; neither.
    for (const [date, id, after] of [["2024-12-03", "volume-ktos", ["members", "split"]], ["2024-12-03", "streak-jnj-200d", ["split"]], ["2024-10-11", "size-acn", ["members"]], ["2024-10-11", "size-intc", []]] as const) {
      const html = await draw(date, id), start = html.indexOf('data-testid="card-why"'), again = html.indexOf('data-testid="why-again"');
      const card = html.slice(start, again);
      expect([/class="members"/.test(card) && "members", /class="evidence/.test(card) && "split"].filter(Boolean), id).toEqual(after);
      const rest = html.slice(html.indexOf(">", again) + 1, html.indexOf("</article>", again)).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
      expect(rest, id).toMatch(/^\|Practise this card again\|Hides [^|]+\|$/);
    }
  });

  it("nothing where there is no other day; a line where they could not be read; the way to all of them only past five", async () => {
    expect(list(await draw("2024-10-11", "size-intc"))).toBeNull();
    store.read = async () => { throw new Error("down"); };
    expect(list(await draw("2024-10-11", "size-intc"))).toContain("Other days: not available right now.");
    for (const n of [OTHER_DAYS_SHOWN, OTHER_DAYS_SHOWN + 1]) {
      store.read = async (t: string, days: number) => dates(n).slice(0, days).map((d) => card(t, d));
      const html = list(await draw("2024-10-11", "size-intc"))!;
      expect(html.match(/<li>/g), `${n}`).toHaveLength(OTHER_DAYS_SHOWN);
      expect(html.includes('href="/search?q=INTC&amp;stock=INTC"'), `${n}`).toBe(n > OTHER_DAYS_SHOWN);
    }
  });
});

describe("every day of one stock: the link's own address", () => {
  const page = async (p: Record<string, string | string[]>) => renderToStaticMarkup(await SearchPage({ searchParams: Promise.resolve(p) }));
  const links = (html: string) => [...html.matchAll(/href="(\/days\/[^"]+\?card=[^"]+)"/g)].map((m) => m[1]!);
  const group = (html: string, kind: string) => new RegExp(`<section[^>]*data-testid="search-group-${kind}".*?</section>`, "s").exec(html)?.[0] ?? null;

  it("that stock's cards and no other name's, whatever else its letters match; the other kinds as for the word alone", async () => {
    store.read = async (t: string, days: number) => dates(t === "MET" ? 6 : 21).slice(0, days).map((d) => card(t, d));
    expect(everyDayHref("MET")).toBe("/search?q=MET&stock=MET");
    const html = await page({ q: "MET", stock: "MET" });
    expect(store.asked).toEqual(["MET"]);
    expect(links(html)).toEqual(dates(6).map((d) => `/days/${d}?card=size-met`));
    expect(html).toContain("MetLife (MET)");
    expect(html).not.toContain("(META)");
    const [both, word] = [await page({ q: "XLE", stock: "XLE" }), await page({ q: "XLE" })];
    expect(group(both, "fund")).toContain("XLE");
    for (const k of ["day", "principle", "fund", "term"]) expect(group(both, k), k).toBe(group(word, k));
  });

  it("only a ticker as the names file writes it: anything else is ignored, and the page is the one for the word alone", async () => {
    store.read = async (t: string) => [card(t, "2024-01-31")];
    const word = await page({ q: "MET" });
    expect(links(word)).toHaveLength(3);
    for (const stock of ["", "met", "MetLife", "NOPE", 'MET"}]', "[MET]", "MET,META", ["MET", "META"], ["MET", "MET"]]) {
      expect(await page({ q: "MET", stock }), String(stock)).toBe(word);
    }
    store.asked = [];
    expect(await page({ stock: "MET" })).toBe(await page({}));
    expect(store.asked).toEqual([]);
  });

  it("no card, a cut at twenty, and a read that failed are each said", async () => {
    store.read = async () => [];
    expect(await page({ q: "MET", stock: "MET" })).toContain("No card on the days stored: MetLife (MET).");
    store.read = async (t: string, days: number) => dates(days).map((d) => card(t, d));
    const cut = await page({ q: "MET", stock: "MET" });
    expect(links(cut)).toHaveLength(PER_KIND);
    expect(cut).toContain("Only the newest cards are shown.");
    store.read = async () => { throw new Error("down"); };
    const failed = await page({ q: "MET", stock: "MET" });
    expect(failed).toContain("Cards can’t be searched right now.");
    expect(failed).not.toContain("No card");
  });
});
