import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import staleDay from "@/fixtures/briefs-glance-stale-missing.json";
import { DayView } from "@/components/DayView";
import { getBrief } from "@/lib/briefs";
import { asMatched, MATCHED_AS_NONE } from "@/lib/context";
import type { DataPack } from "@/lib/types";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} }),
  usePathname: () => "/days/2024-12-03", useSearchParams: () => new URLSearchParams(),
}));

const DAY = "2024-12-03";
const NONE = "No value for this day; matched as no change";
/** A day whose two carried changes are 0 and whose macro block is `macro`. */
const pack = (macro: unknown, features: Record<string, unknown> = {}) =>
  ({ date: DAY, macro_glance: macro, features: { vix_level: 40.1, vix_chg_1d: 0, y10_chg_1d_bp: 0, curve_2s10s: 0.5, ...features } });
const OWN = { vix: 40.1, y10_as_of: DAY, y2_as_of: DAY };

describe("a condition the day had no value of its own for", () => {
  it("a day with its own values: nothing is said, a change of exactly 0 included", () => {
    for (const k of ["vix_level", "vix_chg_1d", "y10_chg_1d_bp", "curve_2s10s"]) expect(asMatched(k, pack(OWN)), k).toEqual({});
  });

  it("no VIX close: its change was matched as none, its level is an earlier day's, and the yields say nothing", () => {
    expect(MATCHED_AS_NONE).toBe(NONE);
    for (const vix of [undefined, null]) {
      const p = pack({ ...OWN, vix });
      expect(asMatched("vix_chg_1d", p)).toEqual({ instead: NONE });
      expect(asMatched("vix_level", p)).toEqual({ carried: "carried from an earlier day" });
      for (const k of ["y10_chg_1d_bp", "curve_2s10s"]) expect(asMatched(k, p), k).toEqual({});
    }
  });

  it("no 10-year yield: its change was matched as none, the gap says what is carried and from when, and the VIX says nothing", () => {
    const both = pack({ ...OWN, y10_as_of: "2024-12-02", y2_as_of: "2024-12-02" });
    expect(asMatched("y10_chg_1d_bp", both)).toEqual({ instead: NONE });
    expect(asMatched("curve_2s10s", both)).toEqual({ carried: "carried from Dec 2, 2024" });
    for (const k of ["vix_chg_1d", "vix_level"]) expect(asMatched(k, both), k).toEqual({});
    // The two yields of the gap from different days: only the earlier ones are named, each with its own.
    expect(asMatched("curve_2s10s", pack({ ...OWN, y10_as_of: "2024-12-02" }))).toEqual({ carried: "10-year yield carried from Dec 2, 2024" });
    expect(asMatched("curve_2s10s", pack({ ...OWN, y2_as_of: "2024-11-29" }))).toEqual({ carried: "2-year yield carried from Nov 29, 2024" });
    expect(asMatched("curve_2s10s", pack({ ...OWN, y10_as_of: "2024-12-02", y2_as_of: "2024-11-29" })))
      .toEqual({ carried: "10-year yield carried from Dec 2, 2024 and 2-year yield carried from Nov 29, 2024" });
  });

  it("an earlier day's high-yield spread says from when; its change over 20 days is a real figure and says nothing", () => {
    const at = (hy_oas_as_of: unknown) => pack({ ...OWN, hy_oas_as_of }, { hy_oas: 3.68, hy_oas_chg_20d_bp: 0 });
    expect(asMatched("hy_oas", at("2024-12-02"))).toEqual({ carried: "carried from Dec 2, 2024" });
    expect(asMatched("hy_oas_chg_20d_bp", at("2024-12-02"))).toEqual({});
    for (const none of [DAY, undefined, null, "yesterday"]) expect(asMatched("hy_oas", at(none)), String(none)).toEqual({});
  });

  it("a stored change that is not 0 is printed as it is, never hidden behind the words", () => {
    const p = pack({ y10_as_of: "2024-12-02", y2_as_of: "2024-12-02" }, { vix_chg_1d: 0.07, y10_chg_1d_bp: -3 });
    expect(asMatched("vix_chg_1d", p)).toEqual({});
    expect(asMatched("y10_chg_1d_bp", p)).toEqual({});
  });

  it("not known: no macro block, no date or an odd one, or no number, and nothing is said", () => {
    for (const macro of [undefined, null, "x", 3]) for (const k of ["vix_level", "vix_chg_1d", "y10_chg_1d_bp", "curve_2s10s"]) expect(asMatched(k, pack(macro)), `${String(macro)} ${k}`).toEqual({});
    for (const at of [undefined, null, "", "yesterday", "2024-99-99", 20241202]) {
      expect(asMatched("y10_chg_1d_bp", pack({ ...OWN, y10_as_of: at })), String(at)).toEqual({});
      expect(asMatched("curve_2s10s", pack({ ...OWN, y10_as_of: "2024-12-02", y2_as_of: at })), String(at)).toEqual({});
    }
    expect(asMatched("vix_level", pack({}, { vix_level: null }))).toEqual({});
    expect(asMatched("y10_chg_1d_bp", { ...pack({ ...OWN, y10_as_of: "2024-12-02" }), date: undefined })).toEqual({});
    expect(asMatched("spy_ret_1d", pack({}, { spy_ret_1d: 0 }))).toEqual({});
  });
});

describe("the list of conditions on the day page", () => {
  beforeEach(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
  afterEach(() => vi.unstubAllEnvs());
  const rows = async (change: (p: DataPack) => void = () => {}) => {
    const brief = structuredClone((await getBrief(DAY))!);
    brief.data_pack = structuredClone(staleDay.briefs[0]!.data_pack) as unknown as DataPack;
    change(brief.data_pack);
    const html = renderToStaticMarkup(await DayView({ brief, sp: { ref: "analogs" }, at: `/days/${DAY}` }));
    return (key: string) => html.match(new RegExp(`<tr [^>]*data-feature="${key}">([\\s\\S]*?)</tr>`))![1]!
      .replace(/<\/th>/g, " | ").replace(/<span class="cell-spans"[^>]*>/g, " / ").replace(/<[^>]+>/g, "").trim();
  };

  it("a day with an earlier day's 10-year yield: words where the 0 stood, and the day beside the gap", async () => {
    const row = await rows();
    expect(row("y10_chg_1d_bp")).toContain(`change on this day | ${NONE}`);
    expect(row("curve_2s10s")).toBe("10-year minus 2-year yield / 10-year yield carried from Dec 2, 2024 | 0.50%");
    expect(row("vix_level")).toBe("VIX level | 40.1");
    expect(row("vix_chg_1d")).not.toContain(NONE);
  });

  it("a day with no VIX close: the same for the VIX", async () => {
    const row = await rows((p) => { delete p.macro_glance.vix; p.features!.vix_chg_1d = 0; });
    expect(row("vix_chg_1d")).toBe(`VIX change on this day (log change) | ${NONE}`);
    expect(row("vix_level")).toBe("VIX level / carried from an earlier day | 40.1");
  });

  it("a day whose high-yield spread is an earlier day's: the date beside it, the figure as before", async () => {
    const [own, late] = [await rows(), await rows((p) => { p.macro_glance.hy_oas_as_of = "2024-12-02"; })];
    expect(own("hy_oas")).not.toContain("carried");
    expect(late("hy_oas")).toContain(" / carried from Dec 2, 2024 | 3.68%");
  });
});
