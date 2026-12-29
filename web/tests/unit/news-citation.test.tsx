import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CardDetail, CardTile } from "@/components/CardView";
import { NewsCitation, NewsCoverageLine, ProvisionalMark, citationOf, notCoveredText, provisionalOf, provisionalText } from "@/components/NewsCoverage";
import { ChancePanel } from "@/components/ChancePanel";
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

describe("provisional news shares (news.provisional)", () => {
  const prov: NewsCoverage = { check: "ran", citation: CITATION, provisional: { files_read: 22, files_expected: 24, stored: false } };
  const checks = (pack: DataPack) =>
    renderToStaticMarkup(<>{referenceSections(pack, brief.date).find((s) => s.id === "checks")!.body}</>);
  const pack = brief.data_pack as unknown as DataPack;
  const withNews = (news: NewsCoverage, byCheck = true) => ({
    ...pack, news,
    chance: { ...pack.chance, by_check: byCheck ? { ...pack.chance.by_check, news_spike: { tests: 5, flags: 0, expected: 0.05 } } : (() => {
      const { news_spike: _, ...rest } = pack.chance.by_check as Record<string, unknown>; return rest; })() },
  }) as unknown as DataPack;

  it("reads the pack null-safe: older packs and null say nothing; odd counts keep the mark, not the numbers", () => {
    expect(provisionalOf(prov)).toEqual({ read: 22, expected: 24 });
    expect(provisionalOf({ check: "ran" })).toBeNull();
    expect(provisionalOf({ check: "ran", provisional: null })).toBeNull();
    expect(provisionalOf(null)).toBeNull();
    expect(provisionalOf({ provisional: { files_read: 25, files_expected: 24 } })).toEqual({ read: null, expected: null });
    expect(provisionalOf({ provisional: { files_read: 2.5, files_expected: 24 } })).toEqual({ read: null, expected: null });
    expect(provisionalText(prov)).toBe(
      "This day’s news shares are provisional: they come from 22 of 24 hourly GDELT files, read before the UTC day ended. They aren’t stored; the next run stores the whole day.",
    );
    expect(provisionalText({ provisional: {} })).toMatch(/come from some of the hourly GDELT files/);
    expect(renderToStaticMarkup(<ProvisionalMark news={{ check: "ran" }} />)).toBe("");
  });

  it("marks the news check in “Tests and flags by check”, and nothing else there", () => {
    const html = renderToStaticMarkup(<ChancePanel chance={withNews(prov).chance} news={prov} />);
    expect(html.match(/data-testid="news-provisional"/g)).toHaveLength(1);
    expect(html).toContain('<th scope="row" role="rowheader">News spike <span class="chip chip--provisional" data-testid="news-provisional">Provisional</span></th>');
    expect(renderToStaticMarkup(<ChancePanel chance={withNews(prov).chance} news={{ check: "ran" }} />)).not.toContain("news-provisional");
  });

  it("explains it once under “How the checks work”: by the news check, or on its own line when that check has no entry", () => {
    const html = checks(withNews(prov));
    expect(html.match(/data-testid="news-provisional"/g)).toHaveLength(1);
    expect(html.match(/data-testid="checks-news-provisional"/g)).toHaveLength(1);
    expect(html).toContain("22 of 24 hourly GDELT files");
    const without = checks(withNews(prov, false));
    expect(without).toMatch(/<p class="quiet-line" data-testid="checks-news-provisional">/);
    expect(checks(withNews({ check: "ran" }))).not.toContain("provisional");
  });

  it("isn't said twice when the printed note already says so", () => {
    const html = checks(withNews({ ...prov, check: "partial", note: "Some topics had no data. Today’s shares are provisional: 22 of 24 hourly GDELT files were read." }));
    expect(html.match(/provisional:/g)).toHaveLength(1);
    expect(html).not.toContain("checks-news-provisional");
    expect(html).toContain('data-testid="news-provisional"');
  });

  it("marks a news-spike card: the tile by its source, the panel with the sentence; other cards never", () => {
    const tile = renderToStaticMarkup(<CardTile card={spike} rank={1} status="stats_only" date={brief.date} news={prov} />);
    expect(tile).toContain('data-testid="news-provisional"');
    expect(tile.match(/<a /g)).toHaveLength(1);
    const detail = renderToStaticMarkup(<CardDetail card={spike} rank={1} status="stats_only" date={brief.date} news={prov} />);
    expect(detail).toContain('data-testid="card-news-provisional"');
    expect(detail).toContain("22 of 24 hourly GDELT files");
    const other = renderToStaticMarkup(<CardDetail card={base} rank={1} status="stats_only" date={brief.date} news={prov} />);
    expect(other).not.toContain("provisional");
    const plain = renderToStaticMarkup(<CardDetail card={spike} rank={1} status="stats_only" date={brief.date} news={{ check: "ran", citation: CITATION }} />);
    expect(plain).not.toContain("provisional");
  });
});
