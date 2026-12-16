import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Completeness } from "@/components/Completeness";
import { referenceSections } from "@/components/Context";
import { DayNotices, noticeKinds } from "@/components/DayNotices";
import { substitutedText } from "@/lib/provenance";
import type { Completeness as C, DataPack } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";

// completeness.basis (analyst, optional): how the day's moves were worked out. The page shows one quiet line per
// "substituted" entry in "How the checks work", and nothing else from the block: no notice, no red, no
// "incomplete". Every pack saved before it has no basis and shows exactly what it showed before.
const brief = fixtures.briefs[0]!;

const SUBSTITUTED = [
  { ticker: "ABT", ex_date: "2026-12-14", d1_adj_used: 101.2, found_in: "day list", shape: "uniform", k: 0.99,
    dates: { from: "2016-01-04", to: "2026-12-11", rows: 2752 } },
  { ticker: "KO", ex_date: "2026-12-15", d1_adj_used: 61.3, found_in: "name list", shape: "tail", k: null,
    dates: ["2026-12-10", "2026-12-11"] },
  { ticker: "PEP", ex_date: "2026-12-15", d1_adj_used: 150.1, found_in: "day list", shape: "one_day", k: null,
    dates: ["2026-12-15"] },
];
// Everything else the block can hold, including the parts that read like trouble: none of it is shown.
const REST = {
  d1_check: { for: "2026-12-15", status: "not done", why: "the provider's list was late" },
  r_check: { for: "2026-12-15", status: "done", why: null },
  unlisted_off: 3,
  storm: { read: ["D-1", "R"], names: 40, shared_ratio: true },
  pending: [{ ticker: "MO", ex_date: "2026-12-16", since: "2026-12-15" }],
  completed: [{ what: "d1_check", for: "2026-12-12", on: "2026-12-15" }, { what: "refetch", ticker: "T", ex_date: "2026-12-10", on: "2026-12-15" }],
};

function packWith(completeness: C | null, display?: object): DataPack {
  const pack = structuredClone(brief.data_pack) as unknown as DataPack;
  pack.completeness = completeness;
  if (display) (pack as { display?: unknown }).display = display;
  return pack;
}
const checks = (pack: DataPack) =>
  renderToStaticMarkup(<>{referenceSections(pack, brief.date).find((s) => s.id === "checks")!.body}</>);
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&#x27;|&#39;/g, "'");
const withoutSubstituted = (html: string) => html.replace(/<p class="quiet-line" data-testid="checks-substituted">[^<]*<\/p>/g, "");
const sub = (list: unknown[]) => ({ complete: true, basis: { substituted: list } }) as unknown as C;
const notices = (c: C | null) => renderToStaticMarkup(<DayNotices completeness={c} date={brief.date} />);

describe("completeness.basis: one quiet line per substituted name", () => {
  it("says where each name's move came from and when its dividend or split took effect, in the pack's order", () => {
    expect(substitutedText({ complete: true, basis: { substituted: SUBSTITUTED } }, { ABT: "Abbott Laboratories" })).toEqual([
      "Abbott Laboratories (ABT): this day’s move is taken from the provider’s end-of-day prices, while its longer price history is being adjusted for a dividend or split that took effect on Dec 14, 2026.",
      "KO: this day’s move is taken from the provider’s end-of-day prices, while its longer price history is being adjusted for a dividend or split that took effect on Dec 15, 2026.",
      "PEP: this day’s move is taken from the provider’s end-of-day prices, while its longer price history is being adjusted for a dividend or split that took effect on Dec 15, 2026. Its figures over more than one day are left out for this day, and its move is not ranked against its history.",
    ]);
  });

  it("sits in How the checks work as quiet lines, with the pack's display names", () => {
    const html = checks(packWith({ complete: true, reasons: [], basis: { ...REST, substituted: SUBSTITUTED } }, { names: { KO: "Coca-Cola" } }));
    const lines = [...html.matchAll(/<p class="quiet-line" data-testid="checks-substituted">([^<]*)<\/p>/g)].map((m) => text(m[1]!));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^Coca-Cola \(KO\): this day’s move/);
  });

  it("reads no field but ticker, ex_date and shape: dates in either form, k and found_in change nothing", () => {
    const one = (e: object) => substitutedText(sub([e]));
    const base = one({ ticker: "KO", ex_date: "2026-12-15", shape: "tail" });
    expect(one({ ticker: "KO", ex_date: "2026-12-15", shape: "tail", dates: ["2026-12-10"], k: 0.5, found_in: "name list" })).toEqual(base);
    expect(one({ ticker: "KO", ex_date: "2026-12-15", shape: "tail", dates: { from: "2020-01-02", to: "2026-12-11", rows: 9 } })).toEqual(base);
    expect(one({ ticker: "KO", ex_date: "2026-12-15", shape: "uniform", why: "STORED TEXT" })).toEqual(base);
    expect(base.join(" ")).not.toMatch(/STORED|name list|0\.5/);
  });

  it("drops an unreal or missing ex_date from the sentence, not the name; skips entries with no ticker", () => {
    const tail = "this day’s move is taken from the provider’s end-of-day prices, while its longer price history is being adjusted for a dividend or split.";
    expect(substitutedText(sub([
      { ticker: "KO", ex_date: "2026-02-30" }, { ticker: "PEP" }, { ticker: "MO", ex_date: 20261215 },
      { ex_date: "2026-12-15" }, { ticker: " " }, { ticker: 7 }, null, 3, "ABT", [],
    ]))).toEqual([`KO: ${tail}`, `PEP: ${tail}`, `MO: ${tail}`]);
  });

  it("shows nothing for a basis of an unexpected type", () => {
    for (const basis of [null, "substituted", 4, [], [SUBSTITUTED], { substituted: null }, { substituted: "ABT" }, { substituted: { ABT: SUBSTITUTED[0] } }, { substituted: [] }]) {
      expect(substitutedText({ complete: true, basis } as unknown as C)).toEqual([]);
    }
    expect(substitutedText(null)).toEqual([]);
    expect(substitutedText({ complete: true })).toEqual([]);
  });
});

describe("completeness.basis: nothing else in the block is shown (pins)", () => {
  const plain: C = { complete: true, reasons: [] };
  const withBasis: C = { ...plain, basis: { ...REST, substituted: SUBSTITUTED } };

  it("a pack without basis shows what it showed before: no substituted line anywhere", () => {
    expect(checks(packWith(plain))).not.toContain("checks-substituted");
    expect(checks(packWith(plain))).toBe(checks(packWith({ ...plain, basis: { ...REST, substituted: [] } })));
  });

  it("the checks section gains only the substituted lines, whatever the rest of basis says", () => {
    expect(withoutSubstituted(checks(packWith(withBasis)))).toBe(checks(packWith(plain)));
    for (const basis of ["x", 4, [], { storm: "everywhere" }, { d1_check: { status: "not done" } }]) {
      expect(checks(packWith({ ...plain, basis } as unknown as C))).toBe(checks(packWith(plain)));
    }
  });

  it("a complete day with basis raises no notice and no completeness line; an incomplete day is unchanged", () => {
    expect(noticeKinds({ completeness: withBasis, date: brief.date })).toEqual([]);
    expect(renderToStaticMarkup(<Completeness value={withBasis} />)).toBe("");
    expect(notices(withBasis)).toBe(notices(plain));
    const missing: C = { complete: false, reasons: ["the provider's bulk file did not arrive"] };
    expect(noticeKinds({ completeness: { ...missing, basis: withBasis.basis }, date: brief.date })).toEqual(noticeKinds({ completeness: missing, date: brief.date }));
    expect(renderToStaticMarkup(<Completeness value={{ ...missing, basis: withBasis.basis }} />)).toBe(renderToStaticMarkup(<Completeness value={missing} />));
  });
});
