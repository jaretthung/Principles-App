import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ind from "@/fixtures/industries.json";
import briefs from "@/fixtures/briefs.json";
import { CARDS_WAIT_MS } from "@/lib/board-cards";
import { CARD_REFS_SELECT, CARD_REF_SLOTS, cardRefsFromRow, cardRefsOfPack, type CardRef } from "@/lib/card-refs";
import { longDate } from "@/lib/format";

// "Card for this day": a fund that leads a card on the board's own day links to that card from its Returns row. The
// read is one row, each card's id and ticker only; whatever goes wrong with it, the page is the page without links.

vi.mock("server-only", () => ({}));
const { date, board } = ind.industry_board[0]!;
const refs = vi.hoisted(() => ({ read: null as unknown as (date: string) => Promise<unknown[]> }));
vi.mock("@/lib/boards-read", () => ({ BRIEF_DAYS: 10, readIndustries: async () => ({ state: "ok", value: { date, board } }) }));
vi.mock("@/lib/briefs", () => ({ listBriefDates: async () => [], briefCardRefs: (d: string) => refs.read(d) }));

async function page(read: (date: string) => Promise<CardRef[]>, sp: Record<string, string> = {}) {
  refs.read = read;
  const { default: IndustriesPage } = await import("@/app/industries/page");
  return renderToStaticMarkup(await IndustriesPage({ searchParams: Promise.resolve(sp) }));
}
const row = (html: string, t: string) => html.split('data-testid="returns"')[1]!.split(`data-ticker="${t}"`)[1]!.split("</tr>")[0]!;
const links = (html: string) => html.match(/data-testid="fund-card"/g)?.length ?? 0;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe("the light read of a day's cards", () => {
  it("selects the date and each of the first eight cards' id and ticker, nothing else of the pack", () => {
    expect(CARD_REF_SLOTS).toBe(8);
    expect(CARD_REFS_SELECT.split(",")).toEqual(["date", ...Array.from({ length: 8 }, (_, i) => [
      `c${i}:data_pack->cards->${i}->>id`, `t${i}:data_pack->cards->${i}->>ticker`]).flat()]);
  });

  it("a row's cards in order; one with no ticker, no id or an odd value is left out, and its neighbours keep their own", () => {
    expect(cardRefsFromRow({ date, c0: "size-smh", t0: "SMH", c1: "broken-pair-spy-tlt", t1: null, c2: null, t2: "XLV", c3: 7, t3: "XLF", c4: "", t4: "XLB", c5: "volume-xly", t5: "XLY" }))
      .toEqual([{ id: "size-smh", ticker: "SMH" }, { id: "volume-xly", ticker: "XLY" }]);
    expect(cardRefsFromRow({ date })).toEqual([]);
  });

  it("the same from every whole fixture pack; a pack with no cards has none", () => {
    for (const b of briefs.briefs) {
      const cards = b.data_pack.cards as { id: string; ticker?: string | null }[];
      const pack = { cards } as never;
      const asRow = Object.fromEntries(cards.flatMap((c, i) => [[`c${i}`, c.id], [`t${i}`, c.ticker ?? null]]));
      expect(cardRefsOfPack(pack), b.date).toEqual(cardRefsFromRow(asRow));
      expect(cardRefsOfPack(pack), b.date).toEqual(cards.filter((c) => c.ticker).slice(0, 8).map((c) => ({ id: c.id, ticker: c.ticker })));
    }
    expect(cardRefsOfPack({ cards: [] })).toEqual([]);
    expect(cardRefsOfPack({} as never)).toEqual([]);
    expect(cardRefsOfPack(null)).toEqual([]);
  });
});

describe("the industries page's card links", () => {
  it("on the row of the fund that leads the card, to that card on the board's day, its name saying which fund and day", async () => {
    const asked: string[] = [];
    const html = await page(async (d) => (asked.push(d), [{ id: "volume-xlre", ticker: "XLRE" }, { id: "size-xlre", ticker: "XLRE" }, { id: "size-nvda", ticker: "NVDA" }]));
    expect(asked).toEqual([date]);
    expect(links(html)).toBe(1); // NVDA is not on the board; of XLRE's two cards, the day's first
    const r = row(html, "XLRE");
    expect(r).toContain(`href="/days/${date}?card=volume-xlre"`);
    expect(r).toContain(`Card for this day<span class="visually-hidden"> (XLRE, ${longDate(date)})</span>`);
    expect(warn).not.toHaveBeenCalled();
  });

  it("two funds that lead cards on one day: each row its own card, and no two links with one name", async () => {
    const html = await page(async () => [{ id: "volume-xlre", ticker: "XLRE" }, { id: "broken-pair-spy-tlt", ticker: "SPY-TLT" }, { id: "own-way-smh", ticker: "SMH" }]);
    expect(links(html)).toBe(2);
    for (const [t, id, other] of [["XLRE", "volume-xlre", "SMH"], ["SMH", "own-way-smh", "XLRE"]] as const) {
      const r = row(html, t);
      expect(r, t).toContain(`href="/days/${date}?card=${id}"`);
      expect(r, t).toContain(`(${t}, ${longDate(date)})`);
      expect(r, t).not.toContain(other);
    }
  });

  it("opened from another day's page: still the card on the board's own day", async () => {
    const other = briefs.briefs.map((b) => b.date).find((d) => d !== date)!;
    const html = await page(async () => [{ id: "volume-xlre", ticker: "XLRE" }], { fund: "XLRE", from: other });
    const r = row(html, "XLRE");
    expect(r).toContain('data-testid="fund-target"'); // the row that day's link asked for
    expect(r).toContain(`href="/days/${date}?card=volume-xlre"`);
    expect(r).toContain(`(XLRE, ${longDate(date)})`);
    expect(html).not.toContain(`/days/${other}`);
  });

  it("in every view of the returns, and nowhere else on the page", async () => {
    for (const view of ["", "rel", "unusual"]) {
      const html = await page(async () => [{ id: "volume-xlre", ticker: "XLRE" }], view ? { view } : {});
      expect(links(html), view).toBe(1);
      expect(row(html, "XLRE"), view).toContain('data-testid="fund-card"');
    }
  });

  it("the page is the same, byte for byte, when the read fails, the brief has no cards, or no card has a ticker", async () => {
    const none = await page(async () => []);
    expect(links(none)).toBe(0);
    expect(none).toContain('data-testid="returns"');
    expect(await page(async () => cardRefsFromRow({ date, c0: "broken-pair-spy-tlt", t0: null }))).toBe(none);
    expect(warn).not.toHaveBeenCalled();
    expect(await page(async () => { throw new Error("canceling statement due to statement timeout"); })).toBe(none);
    expect(warn).toHaveBeenCalledTimes(1); // the reason goes to the server log only
  });

  it("a read that never answers holds the page one second, then it is the page without the links", async () => {
    const none = await page(async () => []);
    vi.useFakeTimers();
    try {
      let drawn: string | null = null;
      const waiting = page(() => new Promise<CardRef[]>(() => {})).then((h) => { drawn = h; });
      await vi.advanceTimersByTimeAsync(CARDS_WAIT_MS - 1);
      expect(drawn).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await waiting;
      expect(drawn).toBe(none);
      expect(CARDS_WAIT_MS).toBe(1000);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      // A read that answers leaves no timer behind.
      await page(async () => []);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
