import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import type { Card, DataPack } from "@/lib/types";
import { CANDIDATE_LABEL, candidateText, causeLine, moveText, rarityBadge } from "@/lib/summary";
import { rarity, MINUS } from "@/lib/format";
import type { Rendered } from "@/lib/written";
import { CardView } from "@/components/CardView";
import { KeyNumbers } from "@/components/KeyNumbers";

const packOf = (date: string) => fixtures.briefs.find((b) => b.date === date)!.data_pack as unknown as DataPack;
const cardsOf = (date: string) => packOf(date).cards as unknown as Card[];
const byCheck = (date: string, check: string) => cardsOf(date).find((c) => c.check === check)!;

describe("the move, as one short figure", () => {
  it("a size card shows its return", () => {
    const c = byCheck("2024-10-11", "size");
    expect(moveText(c.lead)).toMatch(/^[+−]\d+\.\d\d%$/);
  });
  it("a volume card shows its ratio to usual volume", () => {
    expect(moveText(byCheck("2024-12-03", "volume").lead)).toMatch(/^\d+(\.\d)?× usual volume$/);
  });
  it("a broken pair shows both returns", () => {
    expect(moveText(byCheck("2024-07-16", "broken_pair").lead)).toMatch(/^SPY [+−][\d.]+%, TLT [+−][\d.]+%$/);
  });
  it("a streak shows its run or its distance from the 200-day average", () => {
    for (const d of ["2024-12-03", "2024-10-11", "2024-07-16"]) {
      const t = moveText(byCheck(d, "streak").lead);
      expect(t).toMatch(/^(\d+ days (up|down)|[+−][\d.]+% vs 200-day)$/);
    }
  });
  it("an unknown check has no figure rather than a made-up one", () => {
    expect(moveText({ check: "new_check", subject: "X", value: 1, z: 1, percentile: 0.9, tail: 1 } as never)).toBeNull();
  });
});

describe("the rarity badge", () => {
  it("is a short form of the rarity sentence", () => {
    expect(rarityBadge({ kind: "record", text: "x" })).toBe("Rarest on record");
    expect(rarityBadge({ kind: "count", atLeast: 3, oneIn: 840, text: "x" })).toBe("About 1 in 840 days");
    expect(rarityBadge({ kind: "count", atLeast: 1, text: "x" }, 2500)).toBe("1 of 2,500 days");
    expect(rarityBadge(rarity({ percentile: 0.987, n_history: 500 }))).toBe("Bigger than 98.7% of days");
    expect(rarityBadge({ kind: "unknown", text: "Rarity not available" })).toBeNull();
  });
});

describe("the cause line", () => {
  const brief = (rendered as unknown as { briefs: { date: string; rendered: Rendered }[] }).briefs.find((b) => b.date === "2023-12-19")!.rendered;
  const cards = cardsOf("2023-12-19");

  it("prefers the written brief's reported cause, without its citation marks", () => {
    const w = brief.cards.find((c) => c.reported.length > 0)!;
    const card = cards.find((c) => c.id === w.id)!;
    const line = causeLine(card, w);
    expect(line.kind).toBe("reported");
    if (line.kind === "reported") expect(line.segs.every((s) => s.format !== "source")).toBe(true);
  });
  it("shows a reading only under its own label", () => {
    const w = brief.cards.find((c) => c.reported.length === 0 && c.reading.length > 0);
    if (!w) return;
    const line = causeLine(cards.find((c) => c.id === w.id)!, w);
    expect(line).toMatchObject({ kind: "reading", label: w.reading_label });
  });
  it("with no written brief and no candidate, says there is no explanation yet", () => {
    expect(causeLine(cards[0]!)).toEqual({ kind: "none", label: "No explanation yet" });
    expect(causeLine(cards[0]!, undefined, true)).toEqual({ kind: "none", label: "Explanation held back" });
  });
  it("a missing cause_candidates field renders nothing, so older packs are unchanged", () => {
    expect(candidateText(cards[0]!)).toBeNull();
    const html = renderToStaticMarkup(<CardView card={cards[0]!} rank={1} status="stats_only" />);
    expect(html).not.toContain(CANDIDATE_LABEL);
    expect(html).not.toContain("cause-candidate");
  });
  it("a code-only candidate shows under the fixed label, as text, and never as a cause", () => {
    const card = { ...cards[0]!, cause_candidates: [{ text: "Company raised its forecast" }] } as Card;
    expect(causeLine(card)).toEqual({ kind: "candidate", label: "Same-day candidate, not confirmed", text: "Company raised its forecast" });
    const html = renderToStaticMarkup(<CardView card={card} rank={1} status="stats_only" />);
    expect(html.match(/Same-day candidate, not confirmed:/g)).toHaveLength(2); // the line, and the open card
    expect(html).not.toMatch(/Reported:/);
  });
  it("an empty or malformed candidate list renders nothing", () => {
    for (const v of [[], [{}], [{ text: "  " }], "text", null, [42]]) {
      expect(candidateText({ ...cards[0]!, cause_candidates: v } as unknown as Card)).toBeNull();
    }
  });
});

describe("key numbers", () => {
  const pack = packOf("2024-07-16");
  it("shows SPY, QQQ, SOXX, the 10-year and the VIX, in that order", () => {
    const html = renderToStaticMarkup(<KeyNumbers rows={pack.glance} macro={pack.macro_glance} date={pack.date} />);
    const keys = [...html.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]);
    expect(keys).toEqual(["SPY", "QQQ", "SOXX", "y10", "vix"]);
    expect(html).toContain(" bp");
  });
  it("shows only what the pack has, and nothing when it has none", () => {
    const rows = pack.glance.filter((g) => g.ticker === "QQQ");
    const html = renderToStaticMarkup(<KeyNumbers rows={rows} macro={{}} date={pack.date} />);
    expect([...html.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1])).toEqual(["QQQ"]);
    expect(renderToStaticMarkup(<KeyNumbers rows={[]} macro={{}} date={pack.date} />)).toBe("");
  });
  it("uses the minus sign, as everywhere else", () => {
    const rows = [{ ...pack.glance[0]!, return: -0.0123 }];
    expect(renderToStaticMarkup(<KeyNumbers rows={rows} macro={{}} date={pack.date} />)).toContain(`${MINUS}1.23%`);
  });
});

describe("citation marks in the closed line", () => {
  it("go without leaving a space before the full stop", async () => {
    const { withoutCitations } = await import("@/lib/summary");
    const out = withoutCitations([{ text: "the cited cause " }, { text: "[1]", format: "source", value: 1 }, { text: "." }]);
    expect(out.map((s) => s.text).join("")).toBe("the cited cause.");
  });
});
