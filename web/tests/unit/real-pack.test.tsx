import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import real from "@/fixtures/pack-2026-11-24.real.json";
import type { Card, DataPack } from "@/lib/types";
import { CardDetail, CardTile } from "@/components/CardView";
import { referenceSections } from "@/components/Context";
import { KeyNumbers } from "@/components/KeyNumbers";
import { ChancePanel } from "@/components/ChancePanel";
import { BenchmarkNotice } from "@/components/BenchmarkNotice";
import { DataQuality } from "@/components/DataQuality";
import { Completeness } from "@/components/Completeness";
import { NewsCoverageLine } from "@/components/NewsCoverage";

// A real pack (analyst a1416cd, rebuilt by evalpacks from stored data): the
// day page's parts must read it as they read the synthetic ones, including
// fields the synthetic packs lack (split, timing, past_cases, chart). This is
// a render check only; the real pack is not shown as a day in the demo.

const pack = real as unknown as DataPack;
const date = pack.date;
const cards = pack.cards as unknown as Card[];
const text = (n: ReactNode) => renderToStaticMarkup(<>{n}</>).replace(/<[^>]+>/g, " ");

describe("the real 2026-11-24 pack", () => {
  it("has the two cards the analyst named", () => {
    expect(date).toBe("2026-11-24");
    expect(cards.map((c) => c.lead.subject.split(":")[0])).toEqual(expect.arrayContaining(["TXN", "XLV"]));
  });

  it.each(cards.map((c, i) => [c.id, c, i + 1] as const))("card %s renders as a tile and in the panel, under its display name", (_id, card, rank) => {
    for (const el of [
      <CardTile key="t" card={card} rank={rank} status="stats_only" date={date} />,
      <CardDetail key="d" card={card} rank={rank} status="stats_only" date={date} />,
    ]) {
      const out = text(el);
      expect(out).not.toMatch(/undefined|NaN|\[object Object\]/);
      expect(out).toContain((card as Card & { display?: string }).display ?? card.subject);
    }
  });

  it("every other part of the day reads it without a gap", () => {
    const parts: ReactNode[] = [
      <KeyNumbers key="k" rows={pack.glance} macro={pack.macro_glance} date={date} />,
      <ChancePanel key="c" chance={pack.chance} hasCards={cards.length > 0} />,
      <NewsCoverageLine key="n" news={pack.news} />,
      <DataQuality key="q" rows={pack.data_quality} />,
      <Completeness key="m" value={pack.completeness} />,
      <BenchmarkNotice key="b" benchmark={pack.benchmark} date={date} place="top" />,
      ...referenceSections(pack, date).map((s) => <div key={s.id}>{s.body}</div>),
    ];
    for (const p of parts) expect(text(p)).not.toMatch(/undefined|NaN|\[object Object\]/);
  });
});
