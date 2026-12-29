import { textOf, withoutPopovers } from "./text";
import { entry } from "@/lib/glossary";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DataQuality } from "@/components/DataQuality";
import { Explanation } from "@/components/Explanation";
import { CardDetail, CardTile } from "@/components/CardView";
import { Glance } from "@/components/Glance";
import { hrefFor } from "@/lib/entities";
import { ChancePanel } from "@/components/ChancePanel";
import { KeyNumbers } from "@/components/KeyNumbers";
import { NewsCoverageLine, newsGap } from "@/components/NewsCoverage";
import { Completeness } from "@/components/Completeness";
import { heldBackNameMap, named } from "@/lib/provenance";
import type { DataPack } from "@/lib/types";
import { MINUS } from "@/lib/format";
import type { Card, Chance } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";

describe("data-quality notice", () => {
  it("renders nothing when the pack has no suspects", () => {
    expect(renderToStaticMarkup(<DataQuality rows={[]} />)).toBe("");
  });
  it("lists held-back moves with their reason", () => {
    const html = renderToStaticMarkup(
      <DataQuality rows={[{ ticker: "XYZ", return: -0.62, reason: "move beyond 45% for a stock", reason_keys: ["suspect_move_size"] }]} />,
    );
    expect(html).toContain("Held back until the data is confirmed");
    expect(html).toContain(`XYZ ${MINUS}62.00%`);
    expect(html).toContain("a bigger one-day move than the checks accept without a second source");
    expect(html).not.toContain("move beyond 45% for a stock");
  });

  // The three groups, each with its own lead (pack rows as stored: a missing close has return null).
  const NO_CLOSE = "no close today from the provider (not in EODHD's bulk file; the per-symbol call had none either)";
  const missingRow = (ticker: string) => ({ ticker, return: null, reason: NO_CLOSE, reason_keys: ["no_close"] });
  const otherRow = (ticker: string, reason = "delisted overnight; no longer traded") => ({ ticker, return: null, reason });
  const suspectRow = (ticker: string, r: number) => ({ ticker, return: r, reason: "move beyond 45% for a stock", reason_keys: ["suspect_move_size"] });
  const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "");
  const LEAD_ONE = "No closing price had arrived from the data provider when the evening run saved this day. The next run asks the provider for it again. This day’s cards and checks do not include it either way.";
  const LEAD_MANY = "No closing prices had arrived from the data provider when the evening run saved this day. The next run asks the provider for them again. This day’s cards and checks do not include them either way.";

  it("a stock with no close: the no-close lead and its name, with nothing after it: no stored sentence, figure or data-error line", () => {
    const html = renderToStaticMarkup(<DataQuality rows={[missingRow("AES")]} names={{ AES: "AES Corp" }} />);
    expect(html).toContain('data-testid="dq-missing"');
    expect(html).not.toMatch(/data-testid="dq-(suspect|other)"/);
    expect(text(html)).toContain(LEAD_ONE);
    expect(text(html)).not.toContain("is added on the next run");
    expect(text(html)).toContain("AES Corp (AES)");
    expect(html).toContain("<li>AES Corp (AES)</li>");
    expect(text(html)).not.toMatch(/data error|n\/a|%/);
  });

  it("several stocks with no close: the plural lead, and a stock with no stored name shows its ticker", () => {
    const html = renderToStaticMarkup(<DataQuality rows={[missingRow("AES"), missingRow("TECH")]} names={{ AES: "AES Corp" }} />);
    expect(text(html)).toContain(LEAD_MANY);
    expect(text(html)).toContain("AES Corp (AES)");
    expect(html).toContain("<li>TECH</li>");
    expect(text(html)).not.toMatch(/data error|n\/a/);
  });

  it("a row with no number for another reason: the neutral lead, its reason as the text, no figure", () => {
    const one = renderToStaticMarkup(<DataQuality rows={[otherRow("ZZZ")]} names={{ ZZZ: "Zed Co" }} />);
    expect(one).toContain('data-testid="dq-other"');
    expect(one).not.toMatch(/data-testid="dq-(missing|suspect)"/);
    expect(text(one)).toContain("This name was left out of this day’s checks.");
    expect(text(one)).toContain("Zed Co (ZZZ): delisted overnight; no longer traded");
    expect(text(one)).not.toMatch(/No closing price|data error|%/);
    const two = text(renderToStaticMarkup(<DataQuality rows={[otherRow("ZZZ"), otherRow("YYY")]} />));
    expect(two).toContain("These names were left out of this day’s checks.");
  });

  it("a no-close reason worded differently lands in the neutral group, never under a lead that could contradict it", () => {
    const html = renderToStaticMarkup(<DataQuality rows={[otherRow("AES", "No close from the provider today")]} />);
    expect(html).toContain('data-testid="dq-other"');
    expect(html).not.toContain('data-testid="dq-missing"');
    expect(text(html)).toContain("AES: No close from the provider today");
  });

  it("suspect moves only: the data-error lead with each figure, singular and plural", () => {
    const one = text(renderToStaticMarkup(<DataQuality rows={[suspectRow("XYZ", -0.62)]} />));
    expect(one).toContain("This move looks like a data error, so the checks skipped it. The cards below do not include it.");
    expect(one).not.toContain("No closing price");
    const two = text(renderToStaticMarkup(<DataQuality rows={[suspectRow("XYZ", -0.62), suspectRow("ABC", 0.71)]} />));
    expect(two).toContain("These moves look like a data error, so the checks skipped them. The cards below do not include them.");
    expect(two).toContain(`XYZ ${MINUS}62.00%`);
    expect(two).toContain("ABC +71.00%");
  });

  it("a mixed day: one heading, each row in its own group under its own lead", () => {
    const html = renderToStaticMarkup(
      <DataQuality rows={[suspectRow("XYZ", -0.62), missingRow("AES"), otherRow("ZZZ"), missingRow("TECH")]} names={{}} />,
    );
    expect(html.match(/Held back until the data is confirmed/g)).toHaveLength(1);
    const at = (id: string) => html.indexOf(`data-testid="${id}"`);
    expect(at("dq-missing")).toBeLessThan(at("dq-other"));
    expect(at("dq-other")).toBeLessThan(at("dq-suspect"));
    const missing = text(html.slice(at("dq-missing"), at("dq-other")));
    const other = text(html.slice(at("dq-other"), at("dq-suspect")));
    const suspect = text(html.slice(at("dq-suspect")));
    expect(missing).toContain(LEAD_MANY);
    expect(missing).toMatch(/AES[\s\S]*TECH/);
    expect(missing).not.toMatch(/XYZ|ZZZ/);
    expect(other).toContain("This name was left out of this day’s checks.");
    expect(other).toContain("ZZZ");
    expect(other).not.toMatch(/AES|TECH|XYZ/);
    expect(suspect).toContain(`XYZ ${MINUS}62.00%`);
    expect(suspect).not.toMatch(/AES|TECH|ZZZ/);
  });
});

describe("held-back names in plain words, by the analyst's reason keys", () => {
  // Sentences and keys as the analyst stores them (stats/quality.py suspect_moves and reason_keys, jobs.py).
  const MOVE = "move beyond 45% for a stock", SPLIT = "price ratio matches a common split", STALE = "stale price with zero volume";
  const NO_CLOSE = "no close today from the provider (not in EODHD's bulk file; the per-symbol call had none either)";
  const REFETCH = "history not re-fetched after a split or dividend; adjusted closes are on the old basis";
  const BIG = "a bigger one-day move than the checks accept without a second source";
  const LIKE_SPLIT = "a move the size a stock split would make, so the price may not be adjusted for one";
  const SAME_PRICE = "the same price as the day before, with no trades recorded";
  const UNSETTLED = "how a dividend or split belongs in its price history is not settled yet";
  const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "");
  const show = (reason: string, reason_keys: unknown, ret: number | null = 0.031) =>
    renderToStaticMarkup(<DataQuality rows={[{ ticker: "KRE", return: ret, reason, reason_keys: reason_keys as string[] }]} names={{ KRE: "Regional banks" }} />);
  const group = (html: string) => [...html.matchAll(/data-testid="dq-(\w+)"/g)].map((m) => m[1]);
  const LEFT_OUT = "This name was left out of this day’s checks.";

  it.each([
    [MOVE, ["suspect_move_size"], BIG],
    ["move beyond 15% for a equity_index", ["suspect_move_size"], BIG],
    [SPLIT, ["suspect_split_ratio"], LIKE_SPLIT],
    [STALE, ["suspect_stale_volume"], SAME_PRICE],
    [`${MOVE}; ${SPLIT}`, ["suspect_move_size", "suspect_split_ratio"], `${BIG}; and ${LIKE_SPLIT}`],
    // Stored before 2026-12-05, without the field: the sentence is all there is to go by.
    [MOVE, undefined, BIG],
    [SPLIT, undefined, LIKE_SPLIT],
    [STALE, undefined, SAME_PRICE],
    [`${MOVE}; ${SPLIT}`, undefined, `${BIG}; and ${LIKE_SPLIT}`],
  ])("%j, keys %j: a suspect move, with its figure", (reason, keys, words) => {
    const html = show(reason, keys);
    expect(group(html)).toEqual(["suspect"]);
    expect(html).toContain(`<span class="num">KRE +3.10%</span>: ${words}</li>`);
  });

  it.each([
    [REFETCH, ["refetch_failed"], "it had a split or dividend, and its price history has not been brought into line with it yet"],
    ["payout not applied: date dispute; held since 2026-12-22, night 3", ["payout_not_applied"], UNSETTLED],
    ["payout not applied: waiting, no close on the ex-date; since 2026-12-22, night 1", ["payout_not_applied"], UNSETTLED],
    ["payout not confirmed: list only; held since 2026-12-22, night 12", ["payout_not_confirmed"], "a dividend is listed for it, but its price history does not confirm it yet"],
    ["close not confirmed: price correction over the bound", ["close_not_confirmed"], "a later read of its price history gave a different close from the one stored, for this day or the trading day before; which is right is not confirmed yet"],
    ["held back by the run that saved the day", ["held_back_by_saving_run"], "held back when this day was saved; no reason was recorded"],
  ])("%j: left out of the checks, with no figure though one is stored", (reason, keys, words) => {
    const html = show(reason, keys);
    expect(group(html)).toEqual(["other"]);
    expect(text(html)).toContain(LEFT_OUT);
    expect(html).toContain(`<li>Regional banks (KRE): <span class="dq__reason">${words}</span></li>`);
    expect(text(html)).not.toMatch(/3\.10%|data error/);
  });

  // Re-analysed after the close arrived later, a no-close row can carry a number.
  it.each([
    [["no_close"], null],
    [["no_close"], 0.012],
    [undefined, null],
    [undefined, 0.012],
  ])("no close, keys %j, with return %j: the no-close group, the name alone, no figure", (keys, ret) => {
    const html = show(NO_CLOSE, keys, ret);
    expect(group(html)).toEqual(["missing"]);
    expect(html).toContain("<li>Regional banks (KRE)</li>");
  });

  it.each([
    ["a known part joined to a new one", "move beyond 15% for a equity_index; something new", ["suspect_move_size"]],
    ["a new part first", `something new; ${MOVE}`, ["suspect_move_size"]],
    ["a known phrase not at the beginning", `something new; ${REFETCH}`, ["refetch_failed"]],
    ["a known phrase later in the same part", "this day: payout not applied: date dispute", ["payout_not_applied"]],
    ["a screen part with more words", `${MOVE} fund`, ["suspect_move_size"]],
    ["a screen part beside a key of another kind", `${STALE}; ${REFETCH}`, ["suspect_stale_volume", "refetch_failed"]],
    ["two keys, neither of the screen's", `${REFETCH}; held back by the run that saved the day`, ["refetch_failed", "held_back_by_saving_run"]],
    ["keys in another order than the parts", `${MOVE}; ${SPLIT}`, ["suspect_split_ratio", "suspect_move_size"]],
    ["the key \"other\"", "delisted overnight", ["other"]],
    ["a known key beside \"other\"", REFETCH, ["refetch_failed", "other"]],
    ["no key", MOVE, []],
    ["the field missing, a known part joined to a new one", `${MOVE}; something new`, undefined],
    ["the field missing, a screen part with more words", `${MOVE} fund`, undefined],
    ["the field missing, no close not at the beginning", `held: ${NO_CLOSE}`, undefined],
    ["the field missing, another known reason", REFETCH, undefined],
    ["null for the field", MOVE, null],
    ["the field of another shape", NO_CLOSE, "no_close"],
    ["a key the page doesn't know", "a reason of tomorrow", ["a_key_of_tomorrow"]],
    ["a known key beside one it doesn't know", `${MOVE}; a reason of tomorrow`, ["suspect_move_size", "a_key_of_tomorrow"]],
  ])("%s: the stored sentence, whole, in the neutral group, with no figure", (_, reason, keys) => {
    const html = show(reason, keys);
    expect(group(html)).toEqual(["other"]);
    expect(text(html).replace(/&#x27;/g, "'")).toContain(`${LEFT_OUT}Regional banks (KRE): ${reason}`);
    expect(text(html)).not.toMatch(/3\.10%|data error/);
  });

  it("a suspect move stored without a number has none to show: left out of the checks, in the same words", () => {
    const html = show(MOVE, ["suspect_move_size"], null);
    expect(group(html)).toEqual(["other"]);
    expect(text(html)).toContain(`Regional banks (KRE): ${BIG}`);
    expect(text(html)).not.toMatch(/n\/a|%/);
  });
});

describe("held-back names", () => {
  it("the run's held_back_names first, then the pack's display names, else the ticker", () => {
    const names = heldBackNameMap({
      held_back_names: { AES: "AES Corp", TECH: null },
      display: { names: { AES: "AES (display)", TECH: "Bio-Techne", KRE: "Regional banks" } },
    });
    expect(named("AES", names)).toBe("AES Corp (AES)");
    expect(named("TECH", names)).toBe("Bio-Techne (TECH)");
    expect(named("KRE", names)).toBe("Regional banks (KRE)");
    expect(named("ZZZ", names)).toBe("ZZZ");
  });

  it("an older pack with neither, or a display section of the wrong shape, falls back to the ticker", () => {
    expect(heldBackNameMap({})).toEqual({});
    expect(heldBackNameMap({ display: "x", held_back_names: [] })).toEqual({});
    expect(heldBackNameMap({ display: { names: ["AES"] } })).toEqual({});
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
  it("no longer repeats the chance caveat on every card: the chance panel says it once", () => {
    const html = renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date={quiet.date} />)
      + renderToStaticMarkup(<CardTile card={card} rank={1} status="stats_only" date={quiet.date} />);
    expect(html).not.toContain("turn up by chance alone");
  });
  it("the chance panel says it once on a quiet day with cards, and keeps the comparison and verdict outside the disclosure", () => {
    const html = renderToStaticMarkup(<ChancePanel chance={quiet.data_pack.chance as unknown as Chance} hasCards />);
    expect(html.match(/turn up by chance alone/g)).toHaveLength(1);
    const beforeDetails = html.slice(0, html.indexOf("<details"));
    // The count is said once, in the day's head line (DayView), which links here: the panel's heading has none.
    expect(beforeDetails).toContain(">Against chance</h2>");
    expect(beforeDetails).not.toContain("expected by chance");
    expect(beforeDetails).toMatch(/chance alone produces, across [\d,]+ tests\./);
    expect(beforeDetails).toContain('data-testid="verdict-meaning"');
    expect(html.slice(html.indexOf("<details"))).toContain('data-testid="test-grid"');
  });
  it("not on a busy or unusual day", () => {
    const busy = fixtures.briefs.find((b) => b.data_pack.chance.verdict !== "quiet")!;
    const html = renderToStaticMarkup(<ChancePanel chance={busy.data_pack.chance as unknown as Chance} hasCards />);
    expect(html).not.toContain("turn up by chance alone");
  });
  it("as a tile: name linked to the card's own URL, move, badge, gist and cause line, and nothing else interactive", () => {
    const html = renderToStaticMarkup(<CardTile card={card} rank={1} status="stats_only" date={quiet.date} />);
    expect(html).toContain(`href="/days/${quiet.date}?card=${card.id}"`);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('data-testid="rarity-badge"');
    expect(html).toContain('data-testid="card-takeaway"');
    expect(html).toContain('data-testid="cause-line" data-kind="none"');
    expect(html).toContain("No explanation yet");
    expect(html).not.toContain("split-bar");
  });
  it("is keyed by a stable id, not its position", () => {
    const html = renderToStaticMarkup(<CardTile card={card} rank={3} status="stats_only" date={quiet.date} />);
    expect(card.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(html).toContain(`data-card-id="${card.id}"`);
    expect(html).toContain(`id="card-${card.id}"`);
  });
});

describe("the day at a glance", () => {
  it("is a reference section whose panel heading names the table once: one region, not two", () => {
    const pack = fixtures.briefs[0]!.data_pack as unknown as DataPack;
    const s = Glance({ rows: pack.glance, macro: pack.macro_glance, date: pack.date });
    expect([s.id, s.title]).toEqual(["glance", "The day at a glance"]);
    expect(s.hint).toMatch(/^SPY [+−]/);
    const html = renderToStaticMarkup(<>{s.body}</>);
    expect(html).toMatch(/<table role="table" aria-labelledby="glance-title">/);
    expect(html.match(/aria-labelledby="glance-title"/g)).toHaveLength(2); // the scroll region and the table
    expect(html.match(/role="region"/g)).toHaveLength(1);
    expect(html).toContain('<th scope="col" role="columnheader">Ticker</th>');
    expect(html).toContain('<th scope="row" role="rowheader">SPY</th>');
  });
  it("a fund on the industries board links to its row there, saying which day the link sat on (lib/entities.ts); any other ticker stays plain", () => {
    const pack = fixtures.briefs[0]!.data_pack as unknown as DataPack;
    const [on, off] = [pack.glance[1]!.ticker, pack.glance[0]!.ticker];
    const html = renderToStaticMarkup(<>{Glance({ rows: pack.glance, macro: pack.macro_glance, date: pack.date, funds: new Set([on]) }).body}</>);
    expect(html).toContain(`<th scope="row" role="rowheader"><a data-testid="fund-link" data-ticker="${on}" href="${hrefFor({ kind: "fund", ticker: on, from: pack.date }).replaceAll("&", "&amp;")}">${on}</a></th>`);
    expect(html).toContain(`<th scope="row" role="rowheader">${off}</th>`);
    expect(html.match(/data-testid="fund-link"/g)).toHaveLength(1);
  });
});

describe("names that hold up out of context, and one definition of robust z", () => {
  const card = fixtures.briefs.find((b) => b.date === "2023-12-19")!.data_pack.cards[0] as unknown as Card;
  const html = renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date="2023-12-19" />);

  it("each card's robust z opens the glossary's one sentence; the glance says only what a usual daily swing is", () => {
    expect(html).toMatch(/<button type="button" class="term-pop" popoverTarget="[^"]+" data-term="\/glossary#robust-z" data-term-id="robust-z">Robust z<\/button>/);
    expect(html).toContain(entry("robust-z").short);
    const pack = fixtures.briefs[0]!.data_pack as unknown as DataPack;
    const glance = renderToStaticMarkup(<>{Glance({ rows: pack.glance, macro: pack.macro_glance, date: pack.date }).body}</>);
    // The usual daily swing is not a typical day's move (analyst shape change 7).
    expect(textOf(glance)).toContain("Robust z counts a market’s move from its median day, in usual daily swings. Its usual daily swing is worked out from its past year. Over many years, about two days in three stay within it.");
    expect(textOf(glance)).not.toMatch(/typical (daily )?move|freak/);
  });

  it("says what \"Show N more\" shows, to a screen reader", () => {
    const hidden = card.members.filter((m) => m !== card.subject).length - 8; // the first eight are listed
    expect(hidden).toBeGreaterThan(0);
    expect(html).toContain(`<summary>Show ${hidden} more<span class="visually-hidden"> related moves</span></summary>`);
  });
});

describe("checks that did not run, and data that did not arrive", () => {
  const did = { check: "did_not_run", topics: 10, with_data_today: 0, missing_today: ["tariffs"], note: "The news-spike check did not run today: no news-coverage data came back for any of the 10 topics. No news flag today does not mean news was quiet." };

  it("says the news check did not run, in its own words, keyed on the check and not the wording", () => {
    expect(renderToStaticMarkup(<NewsCoverageLine news={did} />)).toBe(
      `<p class="quiet-line" data-testid="news-coverage" data-check="did_not_run">${did.note}</p>`,
    );
    expect(renderToStaticMarkup(<NewsCoverageLine news={{ ...did, note: null }} />)).toContain("did not run for this day. No news flag on it does not mean news was quiet.");
    expect(renderToStaticMarkup(<NewsCoverageLine news={{ ...did, check: "partial", note: null }} />)).toContain("ran on only some topics");
    // The note's wording alone never shows the line.
    expect(renderToStaticMarkup(<NewsCoverageLine news={{ ...did, check: "ran" }} />)).toBe("");
    expect(renderToStaticMarkup(<NewsCoverageLine news={null} />)).toBe("");
    expect(newsGap(undefined)).toBeNull();
  });

  it("lists each reason a day is incomplete, says once that completeness was not recorded, and is silent on a complete day", () => {
    const missing = renderToStaticMarkup(<Completeness value={{ complete: false, reasons: ["FRED DGS10 failed", "intraday bars for KTOS failed"] }} />);
    expect(missing).toContain("Some of this day’s data did not arrive");
    expect(missing).toContain("<li>FRED DGS10 failed</li><li>intraday bars for KTOS failed</li>");
    expect(renderToStaticMarkup(<Completeness value={{ complete: null, reasons: ["not from a daily run"] }} />)).toBe(
      '<p class="quiet-line" data-testid="completeness">Whether all of this day’s data arrived was not recorded: not from a daily run.</p>',
    );
    expect(renderToStaticMarkup(<Completeness value={{ complete: true, reasons: [], not_configured: ["Finnhub earnings"] }} />)).toBe("");
    expect(renderToStaticMarkup(<Completeness value={undefined} />)).toBe("");
  });
});
