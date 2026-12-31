import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import ind from "@/fixtures/industries.json";
import { marketStrip, stripNote, stripRow, type StripRow } from "@/lib/market-strip";
import { MarketStrip } from "@/components/MarketStrip";
import { referenceSections } from "@/components/Context";
import { FEATURES, labelParts } from "@/lib/context";
import type { DataPack } from "@/lib/types";
import { textOf } from "./text";
import { mediumDate, num } from "@/lib/format";

// The market terms (the planner's ruling, 17:15Z): a note under the strip says what the least plain row names stand
// for, one sentence per row with a value (a row marked missing drops it), decided by row id; the analogs table and
// the industries driver heads open the same entries by feature key and driver id, never by a stored name.

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ industries: null as unknown }));
vi.mock("@/lib/boards-read", () => ({ BRIEF_DAYS: 10, readIndustries: async () => read.industries }));
vi.mock("@/lib/briefs", () => ({ listBriefDates: async () => [], briefCardRefs: async () => [] }));
vi.mock("@/components/PanelLinks", () => ({ PanelLinks: () => null }));

const DAY = "2024-12-03";
const brief = packs.briefs.find((b) => b.date === DAY)!;
const pack = brief.data_pack as unknown as DataPack & { display: unknown };
const rows = marketStrip(pack, DAY)!;
const ALL = "Yields are Treasury yields. Dollar is the fund UUP. Credit is HYG’s return minus IEF’s.";

const note = (rs: StripRow[]) => {
  const html = renderToStaticMarkup(<MarketStrip title="Markets" rows={rs} />);
  const m = html.match(/<p class="mstrip__note"[^>]*>([\s\S]*?)<\/p>/);
  return { html, text: m ? textOf(m[1]!) : null };
};
const without = (...ids: string[]) => rows.filter((r) => !ids.includes(r.id));
const terms = (html: string) => [...html.matchAll(/data-term-id="([^"]+)"/g)].map((m) => m[1]);

describe("the note under the strip", () => {
  it("as the fixtures stand (every row there): the planner's three sentences, each term once", () => {
    expect(stripNote(rows)).toEqual({ yields: true, dollar: true, credit: true });
    const { html, text } = note(rows);
    expect(text).toBe(ALL);
    const inNote = html.match(/<p class="mstrip__note"[\s\S]*?<\/p>/)![0];
    expect(terms(inNote)).toEqual(["treasury-yield", "dollar-index", "credit-row"]);
  });

  it("each sentence goes with its own row only", () => {
    expect(note(without("DGS2", "DGS10", "2s10s")).text)
      .toBe("Dollar is the fund UUP. Credit is HYG’s return minus IEF’s.");
    // One yield row is enough for the yields sentence.
    expect(note(without("DGS2", "2s10s")).text).toBe(ALL);
    expect(note(without("UUP")).text)
      .toBe("Yields are Treasury yields. Credit is HYG’s return minus IEF’s.");
    expect(note(without("HYG-IEF")).text).toBe("Yields are Treasury yields. Dollar is the fund UUP.");
    expect(note(without("DGS2", "DGS10", "2s10s", "UUP")).text)
      .toBe("Credit is HYG’s return minus IEF’s.");
    const none = note(without("DGS2", "DGS10", "2s10s", "UUP", "HYG-IEF"));
    expect(none.text).toBeNull();
    expect(none.html).not.toContain("strip-note");
  });

  it("the rows are always in the pack: a row marked missing drops its sentence", () => {
    const blank = (...ids: string[]) => rows.map((x) => (ids.includes(x.id) ? { ...x, level: null, change: null, missing: "Not available" } : x));
    expect(note(blank("HYG-IEF")).text).toBe("Yields are Treasury yields. Dollar is the fund UUP.");
    expect(note(blank("UUP")).text).toBe("Yields are Treasury yields. Credit is HYG’s return minus IEF’s.");
    // One yield row with a value is enough for the yields sentence; none drops it.
    expect(note(blank("DGS2", "2s10s")).text).toBe(ALL);
    expect(note(blank("DGS2", "DGS10", "2s10s")).text).toBe("Dollar is the fund UUP. Credit is HYG’s return minus IEF’s.");
    const none = note(blank("DGS2", "DGS10", "2s10s", "UUP", "HYG-IEF"));
    expect(none.text).toBeNull();
    expect(none.html).not.toContain("strip-note");
  });

  it("a high-yield spread from an earlier day shows its day in the credit row", () => {
    const raw = (brief.data_pack as unknown as { display: { glance: { rows: Record<string, unknown>[] } } }).display.glance.rows
      .find((r) => r.id === "HYG-IEF")!;
    const ctx = raw.context as Record<string, unknown>;
    expect(ctx.level, "fixture spread").toBeTypeOf("number");
    const late = { ...raw, context: { ...ctx, stale: true, observed: "2024-12-02" } };
    const r = stripRow(late, DAY);
    expect(r).toMatchObject({ level: expect.stringMatching(/^spread /), from: "Dec 2", stale: false });
    expect(r.sentence).toContain(`high-yield spread ${num(ctx.level as number, 2)} percentage points, as of ${mediumDate("2024-12-02")}`);
    expect(textOf(renderToStaticMarkup(<MarketStrip title="Markets" rows={[r]} />))).toMatch(/spread [\d.]+ pts from Dec 2/);
    // On the day itself, no day is printed.
    expect(stripRow({ ...raw, context: { ...ctx, stale: false, observed: DAY } }, DAY).from).toBeNull();
  });

  it("the credit row's own sentence never calls the row a spread; the high-yield spread is named as its own figure", () => {
    const credit = (b: (typeof packs.briefs)[number]) => marketStrip(b.data_pack as never, b.date)!.find((r) => r.id === "HYG-IEF")!;
    const raw = (brief.data_pack as unknown as { display: { glance: { rows: Record<string, unknown>[] } } }).display.glance.rows
      .find((r) => r.id === "HYG-IEF")!;
    const late = stripRow({ ...raw, context: { ...(raw.context as object), stale: true, observed: "2024-12-02" } }, DAY);
    const sentences = [...packs.briefs.map((b) => credit(b).sentence), late.sentence];
    for (const s of sentences) {
      expect(s).toMatch(/high-yield spread [\d.]+ percentage points/);
      // Take the spread's own figure out: nothing left calls anything a spread.
      expect(s.replace(/high-yield spread [\d.]+ percentage points(, as of [^,.]+, \d{4})?/g, ""), s).not.toMatch(/spread/i);
    }
  });

  it("decided by row id, never by the row's name", () => {
    const renamed = rows.map((r) => ({ ...r, short: `X${r.id}`, name: `X${r.id}` }));
    expect(note(renamed).text).toBe(ALL);
    const reId = rows.map((r) => (r.id === "UUP" ? { ...r, id: "DOLLAR" } : r));
    expect(note(reId).text).not.toContain("UUP");
  });
});

describe("the analogs table opens the same entries, by feature key", () => {
  it("the 1-day 10-year yield, the high-yield spread and the dollar rows, each once", () => {
    const s = referenceSections(pack, DAY).find((x) => x.id === "analogs")!;
    const html = renderToStaticMarkup(<>{s.body}</>);
    const rowHtml = (key: string) => html.match(new RegExp(`<tr [^>]*data-feature="${key}">([\\s\\S]*?)</tr>`))![1]!;
    expect(terms(rowHtml("y10_chg_1d_bp"))).toEqual(["treasury-yield"]);
    expect(terms(rowHtml("y10_chg_20d_bp"))).toEqual([]); // first use in the section only
    expect(terms(rowHtml("hy_oas"))).toEqual(["credit-spread"]);
    expect(terms(rowHtml("dollar_ret_20d"))).toEqual(["dollar-index"]);
    expect(terms(html).sort()).toEqual(["credit-spread", "dollar-index", "treasury-yield"]);
    // The label reads as before.
    expect(textOf(rowHtml("dollar_ret_20d"))).toContain("US dollar return over 20 days");
  });

  it("each term's words are in its own label, so none is lost", () => {
    for (const f of FEATURES.filter((x) => x.term)) {
      const [before, term, after] = labelParts(f);
      expect(term, f.key).not.toBeNull();
      expect(before + term!.words + after).toBe(f.label);
    }
  });
});

describe("the industries driver heads open the same entries, by driver id", () => {
  it("10-year yield, Dollar and Credit, oil none", async () => {
    read.industries = { state: "ok", value: ind.industry_board[0] };
    const { default: Page } = await import("@/app/industries/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ view: "sens" }) }));
    const head = html.match(/data-testid="sens-table"[\s\S]*?<thead>([\s\S]*?)<\/thead>/)![1]!;
    expect(terms(head)).toEqual(["treasury-yield", "dollar-index", "credit-row"]);
    const oil = head.match(/<th[^>]*>(?:(?!<\/th>)[\s\S])*Oil(?:(?!<\/th>)[\s\S])*<\/th>/)![0];
    expect(oil).not.toContain("data-term-id");
  });
});
