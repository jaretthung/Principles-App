import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CardDetail, CardTile } from "@/components/CardView";
import { NewsCitation, NewsCoverageLine, citationOf, notCoveredText } from "@/components/NewsCoverage";
import { referenceSections } from "@/components/Context";
import type { Card, DataPack, NewsCoverage } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";

// GDELT's terms: a citation and a link wherever its numbers are shown (analyst/schema/news_gkg.md).
const CITATION = { text: "The GDELT Project", url: "https://www.gdeltproject.org/" };
const ran: NewsCoverage = { check: "ran", topics: 5, with_data_today: 5, citation: CITATION };
const gap: NewsCoverage = { check: "did_not_run", note: "The news-spike check did not run today.", citation: CITATION };

const brief = fixtures.briefs[0]!;
const base = brief.data_pack.cards[0] as unknown as Card;
const spike = {
  ...base, check: "news_spike",
  lead: { ...base.lead, detail: { share_of_coverage: 0.0263 } },
} as unknown as Card;

describe("the GDELT citation", () => {
  it("reads the pack's object: a link only for an http(s) url, nothing without a name", () => {
    expect(citationOf(ran)).toEqual(CITATION);
    expect(citationOf({ citation: { text: "The GDELT Project", url: "javascript:alert(1)" } })).toEqual({ text: "The GDELT Project", url: null });
    expect(citationOf({ citation: { text: "  ", url: CITATION.url } })).toBeNull();
    expect(citationOf({})).toBeNull();
    expect(citationOf(null)).toBeNull();
    const plain = renderToStaticMarkup(<NewsCitation news={{ citation: { text: "The GDELT Project", url: "ftp://x" } }} />);
    expect(plain).toContain("Source: The GDELT Project");
    expect(plain).not.toContain("<a");
    expect(renderToStaticMarkup(<NewsCitation news={{}} />)).toBe("");
  });

  it("a news-spike card cites it: linked in the panel, plain in the tile, whose name is its one link", () => {
    const detail = renderToStaticMarkup(<CardDetail card={spike} rank={1} status="stats_only" date={brief.date} news={ran} />);
    expect(detail).toContain('data-testid="card-news-citation"');
    expect(detail).toContain('<a href="https://www.gdeltproject.org/" rel="noopener noreferrer">The GDELT Project</a>');
    const tile = renderToStaticMarkup(<CardTile card={spike} rank={1} status="stats_only" date={brief.date} news={ran} />);
    expect(tile).toContain("Source: The GDELT Project");
    expect(tile.match(/<a /g)).toHaveLength(1);
  });

  it("other cards, and a pack without a citation, show none", () => {
    const other = renderToStaticMarkup(<CardDetail card={base} rank={1} status="stats_only" date={brief.date} news={ran} />);
    expect(other).not.toContain("news-citation");
    const none = renderToStaticMarkup(<CardDetail card={spike} rank={1} status="stats_only" date={brief.date} news={{ check: "ran" }} />);
    expect(none).not.toContain("news-citation");
  });

  it("the news-coverage line cites it when the check did not cover the day", () => {
    const html = renderToStaticMarkup(<NewsCoverageLine news={gap} />);
    expect(html).toContain("The news-spike check did not run today.");
    expect(html).toContain('href="https://www.gdeltproject.org/"');
    expect(renderToStaticMarkup(<NewsCoverageLine news={ran} />)).toBe("");
  });

  it("“How the checks work” cites it once: with the news check, or on the gap line when that check has no entry", () => {
    const body = (pack: DataPack) =>
      renderToStaticMarkup(<>{referenceSections(pack, brief.date).find((s) => s.id === "checks")!.body}</>);
    const pack = brief.data_pack as unknown as DataPack;
    const withCheck = { ...pack, news: gap, chance: { ...pack.chance, by_check: { ...pack.chance.by_check, news_spike: { tests: 5, flags: 0, expected: 0.05 } } } } as DataPack;
    expect(body(withCheck).match(/data-testid="news-citation"/g)).toHaveLength(1);
    const { news_spike: _, ...rest } = pack.chance.by_check as Record<string, unknown>;
    const without = { ...pack, news: gap, chance: { ...pack.chance, by_check: rest } } as unknown as DataPack;
    const html = body(without);
    expect(html.match(/data-testid="news-citation"/g)).toHaveLength(1);
    expect(html).toMatch(/data-testid="checks-news-coverage"[^]*news-citation/);
  });
});

describe("topics the news check does not measure", () => {
  const body = (news: NewsCoverage) => {
    const pack = { ...(brief.data_pack as unknown as DataPack), news };
    return renderToStaticMarkup(<>{referenceSections(pack, brief.date).find((s) => s.id === "checks")!.body}</>);
  };
  const keys = ["recession", "export_controls", "taiwan", "ai_spending", "bank_stress"];

  it("one quiet line from the pack's list, under how the checks work", () => {
    expect(notCoveredText({ not_covered: keys })).toBe(
      "News topics not measured: recession, export controls, Taiwan, AI spending and bank stress.",
    );
    const html = body({ check: "ran", not_covered: keys });
    expect(html.match(/data-testid="news-not-covered"/g)).toHaveLength(1);
  });

  it("nothing when the list is empty or missing", () => {
    expect(notCoveredText({ not_covered: [] })).toBeNull();
    expect(notCoveredText({ check: "ran" })).toBeNull();
    expect(body({ check: "ran", not_covered: [] })).not.toContain("news-not-covered");
  });

  it("said once: not again when the note printed there already says it", () => {
    const html = body({ check: "partial", note: "Some topics are not measured at all: recession, taiwan.", not_covered: keys });
    expect(html).toContain("not measured at all");
    expect(html).not.toContain("news-not-covered");
  });
});
