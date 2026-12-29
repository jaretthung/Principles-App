import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import vixDay from "@/fixtures/briefs-vix-spans-synthetic.json";
import yieldDay from "@/fixtures/briefs-glance-spans-synthetic.json";
import { DayView } from "@/components/DayView";
import { MarketStrip } from "@/components/MarketStrip";
import { getBrief } from "@/lib/briefs";
import { marketStrip } from "@/lib/market-strip";
import { spansOf } from "@/lib/spans";
import type { DataPack } from "@/lib/types";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} }),
  usePathname: () => "/days/2024-12-03", useSearchParams: () => new URLSearchParams(),
}));

const DAY = "2024-12-03";
type Row = Record<string, unknown> & { id: string };
const packOf = (f: unknown) => structuredClone((f as { briefs: { data_pack: unknown }[] }).briefs[0]!.data_pack) as DataPack & { display: { glance: { rows: Row[] } } };
const row = (p: ReturnType<typeof packOf>, id: string) => p.display.glance.rows.find((r) => r.id === id)!;

const SIZE = "The change’s size is measured against a history of mostly one-session changes; this change covers 2 sessions.";
const VIX = "This change covers 2 sessions: no VIX close is stored for Dec 2.";
const TEN = "This change covers 2 sessions: no 10-year Treasury yield is stored for Dec 2.";

describe("a change that covers more than one session", () => {
  it("is said in the pack's two stored phrases, whole, and only when the pack says more than one", () => {
    const vix = row(packOf(vixDay), "VIX");
    expect(spansOf(vix)).toEqual({ change: `This change ${vix.spans_reason}.`, size: `The change’s size is ${vix.spans_caveat}.` });
    expect(spansOf(vix)).toEqual({ change: VIX, size: SIZE });
    // One session, not recorded, no change, or not a row at all: nothing is said, whatever phrases lie beside it.
    for (const spans of [1, null, undefined, "2", Number.NaN]) expect(spansOf({ ...vix, spans }), String(spans)).toBeNull();
    for (const odd of [null, undefined, [], "VIX", 2]) expect(spansOf(odd)).toBeNull();
    // Never words of the page's own where the pack has none.
    expect(spansOf({ spans: 2 })).toBeNull();
    expect(spansOf({ spans: 2, spans_reason: " ", spans_caveat: vix.spans_caveat })).toEqual({ change: null, size: SIZE });
  });

  it("is said on its own Markets today row, to be seen and to be heard, and on no other", () => {
    const said = (f: unknown) => marketStrip(packOf(f), DAY)!.filter((r) => r.spans).map((r) => [r.id, r.spans]);
    expect(said(vixDay)).toEqual([["VIX", { change: VIX, size: SIZE }]]);
    expect(said(yieldDay)).toEqual([["DGS10", { change: TEN, size: SIZE }], ["2s10s", { change: TEN, size: SIZE }]]);
    // Heard beside what each is about: the first after the change, the second after its size.
    const rows = marketStrip(packOf(vixDay), DAY)!;
    const heard = rows.find((r) => r.id === "VIX")!.sentence;
    expect(heard).toContain(`up 11.9 points. ${VIX} Robust z `);
    expect(heard.endsWith(` ${SIZE}`)).toBe(true);
    const html = renderToStaticMarkup(<MarketStrip title="Markets" rows={rows} />);
    expect(html.match(/data-testid="strip-spans"/g)).toHaveLength(1);
    expect(html).toContain(`aria-hidden="true" data-testid="strip-spans"><span>${VIX}</span><span>${SIZE}</span></span>`);
  });

  it("says what its size was measured against only where a size is drawn", () => {
    const pack = packOf(vixDay);
    Object.assign(row(pack, "VIX"), { z: null });
    const vix = marketStrip(pack, DAY)!.find((r) => r.id === "VIX")!;
    expect(vix.spans).toEqual({ change: VIX, size: null });
    expect(vix.sentence).not.toContain("measured against");
  });
});

describe("the day page says it wherever it prints that change", () => {
  beforeEach(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
  afterEach(() => vi.unstubAllEnvs());
  const day = async (pack: DataPack | null, sp: Record<string, string>) => {
    const brief = structuredClone((await getBrief(DAY))!);
    if (pack) brief.data_pack = pack;
    return renderToStaticMarkup(await DayView({ brief, sp, at: `/days/${DAY}` }));
  };
  /** What each marked note on the page says, by the mark. */
  const notes = (html: string, id: string) => [...html.matchAll(new RegExp(`data-testid="${id}">([^<]*)<`, "g"))].map((m) => m[1]);

  it("on the VIX card's tile and in the open card, once each, and on no other card", async () => {
    const html = await day(packOf(vixDay), { card: "fear-gauge-vix" });
    expect(notes(html, "tile-spans")).toEqual([VIX]);
    expect(notes(html, "tile-spans-size")).toEqual([SIZE]);
    // In the open card, each after what it is about: the move, then how rare it was.
    expect(notes(html, "card-spans")).toEqual([VIX]);
    expect(notes(html, "card-spans-size")).toEqual([SIZE]);
    const at = ["what-happened", "card-spans", "flag-caveat", "card-spans-size"].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const other = await day(packOf(vixDay), { card: "own-way-hd" });
    expect([...notes(other, "card-spans"), ...notes(other, "card-spans-size")]).toEqual([]);
  });

  it("in the day at a glance and in the conditions the day was matched on, each beside its own change", async () => {
    const vix = await day(packOf(vixDay), { ref: "glance" });
    expect(notes(vix, "macro-spans")).toEqual([VIX]);
    expect(vix).toMatch(/<dt>VIX<\/dt><dd class="num">51\.4 \(\+11\.9\)<span class="macro__spans"/);
    expect(notes(await day(packOf(yieldDay), { ref: "glance" }), "macro-spans")).toEqual([TEN]);
    expect(notes(await day(packOf(vixDay), { ref: "analogs" }), "feature-spans")).toEqual([VIX]);
    expect(notes(await day(packOf(yieldDay), { ref: "analogs" }), "feature-spans")).toEqual([TEN]);
  });

  it("beside the 30-year yield, which has no Markets today row, from the pack's own count, and with no reason given", async () => {
    const of = async (y30_spans?: unknown) => {
      const pack = packOf(vixDay);
      Object.assign(pack.macro_glance, { y30: 4.41, y30_change_bp: 5, ...(y30_spans === undefined ? {} : { y30_spans }) });
      return day(pack, { ref: "glance" });
    };
    const two = await of(2);
    expect(notes(two, "macro-spans")).toEqual([VIX, "This change covers 2 sessions."]);
    expect(two).toMatch(/<dt>30-year<\/dt><dd class="num">4\.41% \(\+5 bp\)<span class="macro__spans" data-testid="macro-spans">This change covers 2 sessions\.</);
    expect(notes(await of(3), "macro-spans")).toEqual([VIX, "This change covers 3 sessions."]);
    // One session, not recorded, or not a count: nothing is said.
    for (const none of [1, undefined, null, "2", 1.5]) expect(notes(await of(none), "macro-spans"), String(none)).toEqual([VIX]);
  });

  it("but not beside a matched condition when the row holds an earlier day's change", async () => {
    const pack = packOf(vixDay);
    Object.assign(row(pack, "VIX"), { stale: true, observed: "2024-11-29" });
    expect(notes(await day(pack, { ref: "analogs" }), "feature-spans")).toEqual([]);
  });

  it("and nowhere on an ordinary day", async () => {
    const open: Record<string, string>[] = [{ ref: "glance" }, { ref: "analogs" }, { card: "volume-ktos" }];
    for (const sp of open) {
      expect(await day(null, sp)).not.toMatch(/covers \d sessions|data-testid="[a-z]+-spans/i);
    }
  });
});
