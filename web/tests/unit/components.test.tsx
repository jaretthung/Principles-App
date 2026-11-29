import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DataQuality } from "@/components/DataQuality";
import { Explanation } from "@/components/Explanation";
import { CardView } from "@/components/CardView";
import { Glance } from "@/components/Glance";
import type { DataPack } from "@/lib/types";
import { MINUS } from "@/lib/format";
import type { Card } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";

describe("data-quality notice", () => {
  it("renders nothing when the pack has no suspects", () => {
    expect(renderToStaticMarkup(<DataQuality rows={[]} />)).toBe("");
  });
  it("lists held-back moves with their reason", () => {
    const html = renderToStaticMarkup(
      <DataQuality rows={[{ ticker: "XYZ", return: -0.62, reason: "move beyond 45% for a stock" }]} />,
    );
    expect(html).toContain("Held back until the data is confirmed");
    expect(html).toContain(`XYZ ${MINUS}62.00%`);
    expect(html).toContain("move beyond 45% for a stock");
  });
});

describe("explanation slot: every Phase 2 state has a place", () => {
  const src = [{ title: "Chipmaker cuts guidance", url: "https://example.com/a", publisher: "Example Wire" }];
  it.each([
    [{ state: "not_written" as const }, "No explanation yet"],
    [{ state: "held_back" as const }, "held back"],
    [{ state: "explained" as const, text: "A supplier warned on orders.", timing: "news_preceded" as const, sources: src }, "News came first"],
    [{ state: "no_clear_cause" as const, timing: "unknown" as const, sources: [] }, "No clear cause found"],
  ])("%o", (value, expected) => {
    const html = renderToStaticMarkup(<Explanation value={value} headingId="x" />);
    expect(html).toContain(expected);
    expect(html).toContain(`data-state="${value.state}"`);
  });
  it("links sources", () => {
    const html = renderToStaticMarkup(
      <Explanation value={{ state: "explained", text: "t", timing: "concurrent", sources: src }} headingId="x" />,
    );
    expect(html).toContain('href="https://example.com/a"');
  });
});

describe("cards", () => {
  const quiet = fixtures.briefs.find((b) => b.data_pack.chance.verdict === "quiet")!;
  const card = quiet.data_pack.cards[0] as unknown as Card;
  it("a quiet day's card carries the chance note", () => {
    const html = renderToStaticMarkup(<CardView card={card} rank={1} status="stats_only" verdict="quiet" tests={517} />);
    expect(html).toContain("turn up by chance alone");
  });
  it("an unusual day's card does not", () => {
    const html = renderToStaticMarkup(<CardView card={card} rank={1} status="stats_only" verdict="unusual" tests={517} />);
    expect(html).not.toContain("turn up by chance alone");
  });
  it("is keyed by a stable id, not its position", () => {
    const html = renderToStaticMarkup(<CardView card={card} rank={3} status="stats_only" verdict="quiet" tests={517} />);
    expect(card.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(html).toContain(`data-card-id="${card.id}"`);
    expect(html).toContain(`id="card-${card.id}"`);
  });
});

describe("the day at a glance", () => {
  it("is a heading-led table, named once: one region, not two", () => {
    const pack = fixtures.briefs[0]!.data_pack as unknown as DataPack;
    const html = renderToStaticMarkup(<Glance rows={pack.glance} macro={pack.macro_glance} date={pack.date} />);
    expect(html).toContain('<h2 id="glance-title">The day at a glance</h2>');
    expect(html).toMatch(/<table aria-labelledby="glance-title">/);
    expect(html.match(/aria-labelledby="glance-title"/g)).toHaveLength(2); // the scroll region and the table
    expect(html.match(/role="region"/g)).toHaveLength(1);
    expect(html).toMatch(/^<section class="section"><h2/);
    expect(html).toContain('<th scope="col">Ticker</th>');
    expect(html).toContain('<th scope="row">SPY</th>');
  });
});

describe("names that hold up out of context, and one definition of robust z", () => {
  const card = fixtures.briefs.find((b) => b.date === "2023-12-19")!.data_pack.cards[0] as unknown as Card;
  const html = renderToStaticMarkup(<CardView card={card} rank={1} status="stats_only" verdict="unusual" tests={518} />);

  it("links each card's robust z to the glance footnote, where it is defined once", () => {
    expect(html).toContain('<a href="#robust-z" class="term">Robust z</a>');
    expect(html).not.toContain("freak day");
    const pack = fixtures.briefs[0]!.data_pack as unknown as DataPack;
    const glance = renderToStaticMarkup(<Glance rows={pack.glance} macro={pack.macro_glance} date={pack.date} />);
    expect(glance).toMatch(/<p class="footnote" id="robust-z">Robust z: how far the day’s move was from its usual, counted in typical daily moves\./);
  });

  it("says what \"Show N more\" shows, to a screen reader", () => {
    const hidden = card.members.filter((m) => m !== card.subject).length - 8; // the first eight are listed
    expect(hidden).toBeGreaterThan(0);
    expect(html).toContain(`<summary>Show ${hidden} more<span class="visually-hidden"> related moves</span></summary>`);
  });
});
