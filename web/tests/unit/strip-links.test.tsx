import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import v4 from "@/fixtures/industries-v4.json";
import v3 from "@/fixtures/industries.json";
import briefs from "@/fixtures/briefs.json";
import { stored } from "../stored";
import { MarketStrip } from "@/components/MarketStrip";
import { hrefFor } from "@/lib/entities";
import { DRIVERS, readQuery, stripDrivers, type IndustryBoard } from "@/lib/industries";
import { marketStrip, stripLinkName } from "@/lib/market-strip";

// Markets today rows link to the driver whose strip_id the industries board stores for them: by id, never by name.
const board4 = v4.industry_board[0]!.board as unknown as IndustryBoard;
const board3 = v3.industry_board[0]!.board as unknown as IndustryBoard;
const stripId = (d: (typeof DRIVERS)[number]) => stored(board4.driver_moves?.[d]?.strip_id, `driver_moves.${d}.strip_id`);
const DAY = briefs.briefs[0]!.date;

describe("strip rows to drivers", () => {
  it("each driver by its stored strip_id, and nothing else", () => {
    const m = stripDrivers(board4);
    expect([...m.entries()]).toEqual(DRIVERS.map((d) => [stripId(d), d]));
  });

  it("an industries/3 board has no driver view: no links", () => {
    expect(board3.version).not.toBe("industries/4");
    expect(stripDrivers(board3).size).toBe(0);
  });

  it("a driver with no strip_id, or one that isn't text, gets no link; the others keep theirs", () => {
    const moves = board4.driver_moves!;
    const b = { ...board4, driver_moves: { ...moves, oil: { ...moves.oil!, strip_id: undefined }, dollar: { ...moves.dollar!, strip_id: "  " },
      credit: { ...moves.credit!, strip_id: 7 as unknown as string }, y10: moves.y10 } } as IndustryBoard;
    expect([...stripDrivers(b).entries()]).toEqual([[stripId("y10"), "y10"]]);
    // A driver with no moves at all: none for it.
    expect([...stripDrivers({ ...board4, driver_moves: { y10: null } } as IndustryBoard).entries()]).toEqual([]);
  });

  it("the link carries the day; the page takes the day with a driver as with a fund, never otherwise", () => {
    expect(hrefFor({ kind: "driver", id: "oil", from: "2024-10-11" })).toBe("/industries?driver=oil&from=2024-10-11#driver-title");
    expect(hrefFor({ kind: "driver", id: "oil" })).toBe("/industries?driver=oil#driver-title");
    expect(readQuery({ driver: "oil", from: "2024-10-11" })).toMatchObject({ driver: "oil", from: "2024-10-11", fund: null });
    expect(readQuery({ driver: "y10", from: "2024-10-11" }).from).toBe("2024-10-11");
    expect(readQuery({ from: "2024-10-11" }).from).toBeNull();
    expect(readQuery({ driver: "gold", from: "2024-10-11" }).from).toBeNull();
    expect(readQuery({ driver: "oil", from: "yesterday" }).from).toBeNull();
    expect(readQuery({ fund: "XLE", from: "2024-10-11" }).from).toBe("2024-10-11");
  });
});

describe("the strip with links", () => {
  const rows = marketStrip(briefs.briefs[0]!.data_pack as unknown as { date: string; display: unknown }, DAY)!;
  const links = new Map([...stripDrivers(board4)].map(([id, d]) => [id, hrefFor({ kind: "driver", id: d, from: DAY })]));
  // The rows only: the legend's and note's terms carry their own glossary links.
  const rowsOf = (h: string) => h.match(/<ol class="mstrip__rows"[\s\S]*?<\/ol>/)![0];
  const html = rowsOf(renderToStaticMarkup(<MarketStrip title="Markets" rows={rows} links={links} />));

  it("a linked row: its name is the link, named by the row's sentence and where it goes", () => {
    const y10 = rows.find((r) => r.id === stripId("y10"))!;
    const li = html.match(new RegExp(`<li[^>]*data-id="${stripId("y10")}"[\\s\\S]*?</li>`))![0];
    expect(li).toContain("data-linked");
    expect(li).toContain(`href="/industries?driver=y10&amp;from=${DAY}#driver-title"`);
    // Its visible label isn't in its sentence ("10-year Treasury yield"), so the name begins with the label (WCAG 2.5.3).
    expect(y10.sentence.toLowerCase()).not.toContain(y10.short.toLowerCase());
    expect(li).toContain(`${y10.short}. ${y10.sentence.replace(/&/g, "&amp;")} Industries, by this driver.`);
    // The sentence is said once: inside the link, not again beside it.
    expect(li.split(y10.sentence.replace(/&/g, "&amp;")).length - 1).toBe(1);
  });

  it("every link's accessible name contains the words shown on screen (label in name)", () => {
    const shown = [...html.matchAll(/<a [^>]*data-testid="strip-link"[^>]*>([\s\S]*?)<\/a>/g)];
    expect(shown).toHaveLength(links.size);
    for (const [, inner] of shown) {
      const name = inner!.match(/<span class="visually-hidden">([\s\S]*?)<\/span>/)![1]!;
      const label = inner!.match(/<span aria-hidden="true">([\s\S]*?)<\/span>/)![1]!;
      expect(name.toLowerCase(), label).toContain(label.toLowerCase());
    }
  });

  it("the name says the label first only when the sentence lacks it, case aside", () => {
    expect(stripLinkName({ short: "Oil", sentence: "Oil (USO): up 2.1%." })).toBe("Oil (USO): up 2.1%. Industries, by this driver.");
    expect(stripLinkName({ short: "dollar", sentence: "US Dollar (UUP): flat." })).toBe("US Dollar (UUP): flat. Industries, by this driver.");
    // A pack-supplied label the sentence doesn't hold: said first, once.
    expect(stripLinkName({ short: "Junk spread", sentence: "Credit: high-yield over Treasuries, wider." }))
      .toBe("Junk spread. Credit: high-yield over Treasuries, wider. Industries, by this driver.");
  });

  it("every other row is as before: no link, no mark", () => {
    const linkedIds = new Set(links.keys());
    for (const r of rows.filter((x) => !linkedIds.has(x.id))) {
      const li = html.match(new RegExp(`<li[^>]*data-id="${r.id}"[\\s\\S]*?</li>`))![0];
      expect(li, r.id).not.toContain("<a ");
      expect(li, r.id).not.toContain("data-linked");
    }
    expect(html.match(/<a /g)).toHaveLength(links.size);
  });

  it("with no links (no board, or a failed read): no row is a link", () => {
    expect(rowsOf(renderToStaticMarkup(<MarketStrip title="Markets" rows={rows} />))).not.toContain("<a ");
    expect(rowsOf(renderToStaticMarkup(<MarketStrip title="Markets" rows={rows} links={new Map()} />))).not.toContain("<a ");
  });
});
