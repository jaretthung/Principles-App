import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import real from "@/fixtures/pack-2026-11-24.real.json";
import type { Brief, DataPack, EventExplainers } from "@/lib/types";
import { DayView } from "@/components/DayView";
import { EventDetail } from "@/components/EventDetail";
import { EventsBand } from "@/components/EventsBand";
import { calledOn, NAMES_NOTE } from "@/lib/names";

/* Where a name is printed (lib/names.ts): the owner asked what each stock is, since the page gave tickers alone. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeEach(() => vi.stubEnv("MCA_DATA_SOURCE", "fixtures"));
afterEach(() => vi.unstubAllEnvs());

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const all = (html: string, id: string) => [...html.matchAll(new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`, "g"))].map((m) => text(m[1]!));
const stored = (date: string) => fixtures.briefs.find((b) => b.date === date) as unknown as Brief;
const day = async (date: string, card?: string, pack: Record<string, unknown> = {}, ref?: string) => {
  const b = stored(date);
  return renderToStaticMarkup(await DayView({ brief: { ...b, data_pack: { ...b.data_pack, ...pack } as DataPack }, sp: { card, ref }, at: `/days/${date}` }));
};

describe("the names on a day", () => {
  it("every tile says what its ticker is called and what it is, in the cards' order", async () => {
    const html = await day("2024-12-03");
    expect(all(html, "tile-called")).toEqual(["Kratos Defense & Security Solutions", "Real Estate Select Sector", "Johnson & Johnson", "Home Depot"]);
    expect(all(html, "tile-is")).toEqual(["Company in Aerospace & Defense, Industrials", "Real Estate sector fund",
      "Company in Pharmaceuticals, Health Care", "Company in Home Improvement Retail, Consumer Discretionary"]);
  });

  it("the open card says both under its heading", async () => {
    const html = await day("2024-12-03", "volume-ktos");
    expect(all(html, "card-called")).toEqual(["Kratos Defense & Security Solutions"]);
    expect(all(html, "card-is")).toEqual(["Company in Aerospace & Defense, Industrials"]);
    expect(all(html, "card-listed")).toEqual([]);
  });

  it("the index drivers and the movers carry a name under each ticker", async () => {
    const names = async (ref: string) => all(await day("2024-12-03", undefined, {}, ref), "stock-name").slice(0, 3);
    expect(await names("drivers")).toEqual(["Linde plc", "Alphabet Inc. (Class A)", "Philip Morris International"]);
    expect(await names("movers")).toEqual(["Home Depot", "Bank of America", "Linde plc"]);
  });

  it("the reactions to a release carry a name under each ticker, a held one too", async () => {
    const reactions = [{ event_key: "CPI", ticker: "TLT", r_30m: 0.01, r_close: 0.02, r_next: null }, { event_key: "CPI", ticker: "AAPL", r_30m: 0.01, r_close: 0.02, r_next: null }];
    const html = await day("2024-12-03", undefined, { reactions, data_quality: [{ ticker: "AAPL", return: null, reason: "no close today" }] }, "events");
    expect(all(html, "stock-name")).toEqual(["iShares 20+ Year Treasury Bond", "Apple Inc."]);
    expect(all(html, "reaction-held")).toHaveLength(1);
  });

  it("the names' date is said once, with cards or without", async () => {
    for (const html of [await day("2024-12-03"), await day("2024-12-03", "volume-ktos"), await day("2024-12-03", undefined, { cards: [] })]) {
      expect(text(html).split(NAMES_NOTE)).toHaveLength(2);
    }
  });

  it("a stock held back is named; the record of how the checks ran keeps its tickers", async () => {
    const completeness = { complete: true, reasons: [], held_back: { names: ["AAPL"] }, recovered: { MSFT: "a second call" }, late_closes: { names: { HLT: "2024-12-02" } } };
    const words = text(await day("2024-12-03", undefined, { completeness, held_back_names: { AAPL: "AAPL" } }, "checks"));
    expect(words).toContain("No close from the provider for Apple Inc. (AAPL), so it is left out");
    expect(words).toContain("MSFT: A second call");
    expect(words).toContain("HLT: its close for Dec 2, 2024 arrived a day late");
    expect(words).not.toMatch(/Microsoft \(MSFT\)|Hilton/);
  });
});

describe("the names on an event", () => {
  const section = (real as unknown as { event_explainers: EventExplainers }).event_explainers;
  const pack = real as unknown as DataPack;
  const event = section.items.find((e) => e.id === "earnings-mdt-2026-11-24")!;
  const step = event.chain!.steps.find((s) => s.instrument === "XLV")!;
  const draw = (over: Record<string, unknown>, more: Record<string, unknown> = {}) => {
    const e = { ...event, ...more, chain: { ...event.chain!, steps: [{ ...step, ...over }] } } as typeof event;
    return renderToStaticMarkup(<EventDetail e={e} section={section} date="2026-11-24" cards={pack.cards} at="/days/2026-11-24" called={calledOn(pack)} />);
  };
  const link = (html: string) => { const m = /<a[^>]*data-testid="step-card"[^>]*>[\s\S]*?<\/a>/.exec(html)![0]; return [text(m), /aria-label="([^"]*)"/.exec(m)?.[1]]; };

  it("a step whose row stores only the ticker still says the name, and its card link the ticker", () => {
    const html = draw({ instrument_name: "XLV" });
    expect(text(html)).toMatch(/Health Care Select Sector \(XLV\) moved/);
    expect(link(html)).toEqual(["Card for XLV", "Card for XLV, Health Care Select Sector"]);
  });

  it("a yield has a name and no ticker, so its sentence says the name alone", () => {
    const yields = { instrument: "DGS2", instrument_name: "2-year Treasury yield" };
    expect(text(draw(yields))).toMatch(/2-year Treasury yield moved/);
    expect(text(draw({ ...yields, observed: null, verdict: null }))).toContain("No move for 2-year Treasury yield:");
    expect(text(draw({ observed: null, verdict: null }))).toContain("No move for Health Care Select Sector (XLV):");
  });

  it("before the market has reacted the sentence has no name, so the link says it", () => {
    const html = draw({ observed: null, verdict: null }, { state: "pending" });
    expect(text(html)).toContain("No move yet:");
    expect(link(html)).toEqual(["Card for Health Care Select Sector", "Card for Health Care Select Sector, XLV"]);
  });

  it("a step held back names it once", () => {
    expect(text(draw({ instrument_name: null, held_back: true }))).toContain("The price of Health Care Select Sector (XLV) is held back until confirmed");
  });

  it("the day's moves name each instrument, and those left out", () => {
    const s = { ...section, day_moves: { label: "the day's moves", rows: [{ instrument: "HYG", instrument_name: "HYG", change: 0.01, unit: "pct" }], held_back: ["AAPL"] } } as unknown as EventExplainers;
    const words = text(renderToStaticMarkup(<EventsBand section={s} date="2026-11-24" called={calledOn(pack)} />));
    expect(words).toContain("(HYG)");
    expect(words).toContain("Not shown: Apple Inc. (AAPL). Its price is held back until confirmed.");
  });
});
