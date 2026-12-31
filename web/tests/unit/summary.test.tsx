import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import type { CandidateItem, Card, DataPack } from "@/lib/types";
import { CANDIDATE_LABEL, candidateSentence, candidateText, causeLine, moveText, rarityBadge } from "@/lib/summary";
import { rarity, MINUS } from "@/lib/format";
import { RELATION_TEXT, type Rendered, type WrittenCard } from "@/lib/written";
import { CardDetail, CardTile } from "@/components/CardView";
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
  describe("an own-way card shows what its usual link leaves over, which is what its rarity counts", () => {
    const own = fixtures.briefs.flatMap((b) => cardsOf(b.date).filter((c) => c.check === "own_way").map((card) => ({ date: b.date, card })));
    const draw = (card: Card, date: string) => ({
      tile: renderToStaticMarkup(<CardTile card={card} rank={1} status="stats_only" date={date} />),
      open: renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date={date} />), // no pack: no row of moves above it
    });
    const figure = (html: string) => /data-testid="card-move">([^<]*)</.exec(html)?.[1];
    it("the same figure as its sentence's leftover, on the tile and in the open card, beside the badge", () => {
      expect(own.map(({ card }) => moveText(card.lead))).toEqual([
        "+6.07% vs its usual link", `${MINUS}3.38% vs its usual link`, `${MINUS}7.12% vs its usual link`,
        "+3.48% vs its usual link", "+2.01% vs its usual link",
      ]);
      for (const { date, card } of own) for (const html of Object.values(draw(card, date))) {
        const left = /leaving ([+\u2212][\d.]+%) beyond it/.exec(html)![1];
        expect(figure(html), card.id).toBe(`${left} vs its usual link`);
        expect(html, card.id).toContain('data-testid="rarity-badge"');
      }
    });
    it("no leftover stored: the whole move, and no badge, whose count is of the leftover", () => {
      for (const { date, card } of own) for (const residual of [undefined, null, Number.NaN]) {
        const bare = { ...card, lead: { ...card.lead, detail: { ...card.lead.detail, residual } } } as unknown as Card;
        const { tile, open } = draw(bare, date);
        for (const html of [tile, open]) {
          expect(figure(html), card.id).toMatch(/^[+\u2212]\d+\.\d\d%$/);
          expect(html, card.id).not.toContain('data-testid="rarity-badge"');
        }
        // The open card still says how rare it was, and of what.
        expect(open, card.id).toContain(`The part beyond its usual link to ${card.lead.detail!.driver}: as extreme on `);
        // Neither figure: nothing the badge could be read with, so it stands alone.
        const none = { ...bare, lead: { ...bare.lead, detail: { ...bare.lead.detail, actual: null } } } as unknown as Card;
        for (const html of Object.values(draw(none, date))) {
          expect(html, card.id).not.toContain('data-testid="card-move"');
          expect(html, card.id).toContain('data-testid="rarity-badge"');
        }
      }
    });
  });
  describe("a results card shows what came out against the provider's estimate", () => {
    const lead = (detail: Record<string, unknown>) =>
      ({ check: "data_surprise", subject: "event:EARNINGS:MU", value: 0.5, z: 3, percentile: 0.99, tail: 1, detail }) as never;
    it("both figures: the actual, then the estimate, in dollars for EPS", () => {
      expect(moveText(lead({ name: "MU earnings (Q4 2025)", actual: 2.1, expected: 1.95, unit: "EPS" }))).toBe("EPS $2.10 vs estimate $1.95");
      expect(moveText(lead({ actual: -0.2, expected: 0.05, unit: "EPS" }))).toBe(`EPS ${MINUS}$0.20 vs estimate $0.05`);
    });
    it("in a release's own units when it is not EPS", () => {
      expect(moveText(lead({ actual: 0.4, expected: 0.3, unit: "%" }))).toBe("0.4% vs estimate 0.3%");
      expect(moveText(lead({ actual: 0.4, expected: 0.3, unit: null }))).toBe("0.4 vs estimate 0.3");
    });
    it("the actual only: no estimate is named, and nothing reads n/a", () => {
      expect(moveText(lead({ actual: 2.1, unit: "EPS" }))).toBe("EPS $2.10");
      expect(moveText(lead({ actual: 2.1, expected: null, unit: "EPS" }))).toBe("EPS $2.10");
      expect(moveText(lead({ actual: 0.4, expected: "n/a", unit: "%" }))).toBe("0.4%");
    });
    it("neither figure, or only the estimate: no figure, the badge stands alone", () => {
      expect(moveText(lead({ unit: "EPS" }))).toBeNull();
      expect(moveText(lead({ expected: 1.95, unit: "EPS" }))).toBeNull();
      expect(moveText(lead({ actual: Number.NaN, expected: 1.95 }))).toBeNull();
      expect(moveText({ check: "data_surprise", subject: "event:CPI", value: 1, z: 1, percentile: 0.9, tail: 1 } as never)).toBeNull();
    });
    it("the closed and the open card both print it", () => {
      const base = byCheck("2024-10-11", "size");
      const card = { ...base, check: "data_surprise", subject: "event:EARNINGS:MU", display: "MU earnings",
        lead: { ...base.lead, check: "data_surprise", subject: "event:EARNINGS:MU",
          detail: { name: "MU earnings", actual: 2.1, expected: 1.95, unit: "EPS", event_key: "EARNINGS:MU" } } } as unknown as Card;
      const move = /data-testid="card-move">([^<]*)</;
      expect(move.exec(renderToStaticMarkup(<CardTile card={card} rank={1} status="stats_only" date="2024-10-11" />))?.[1]).toBe("EPS $2.10 vs estimate $1.95");
      expect(move.exec(renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date="2024-10-11" />))?.[1]).toBe("EPS $2.10 vs estimate $1.95");
    });
    it("with a written brief too, where the pack's own sentence is hidden outside practice mode", () => {
      const brief = (rendered as unknown as { briefs: { date: string; rendered: Rendered }[] }).briefs.find((b) => b.date === "2023-12-19")!.rendered;
      const w = brief.cards[0]!;
      const base = cardsOf("2023-12-19").find((c) => c.id === w.id)!;
      const card = { ...base, check: "data_surprise", lead: { ...base.lead, check: "data_surprise",
        detail: { name: "MU earnings", actual: 2.1, expected: 1.95, unit: "EPS" } } } as unknown as Card;
      const written = { card: w, sources: brief.sources };
      for (const html of [
        renderToStaticMarkup(<CardTile card={card} rank={1} status="validated" written={written} date="2023-12-19" />),
        renderToStaticMarkup(<CardDetail card={card} rank={1} status="validated" written={written} date="2023-12-19" />),
      ]) {
        expect(html).toMatch(/data-testid="(card-takeaway|what-happened)-pack"/);
        expect(html).toContain('data-testid="card-move">EPS $2.10 vs estimate $1.95<');
      }
    });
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
    const old = { ...cards[0]!, cause_candidates: undefined } as Card;
    expect(candidateText(old)).toBeNull();
    const html = renderToStaticMarkup(<CardDetail card={old} rank={1} status="stats_only" date="2023-12-19" />)
      + renderToStaticMarkup(<CardTile card={old} rank={1} status="stats_only" date="2023-12-19" />);
    expect(html).not.toContain(CANDIDATE_LABEL);
    expect(html).not.toContain("cause-candidates");
  });

  const LABEL = "Same-day candidate, not confirmed";
  const withCands = (cc: unknown) => ({ ...cards[0]!, cause_candidates: cc }) as unknown as Card;
  const peerEvent = {
    kind: "peer_event", label: LABEL, event_key: "EARNINGS:AMD", name: "AMD earnings", ticker: "AMD",
    date: "2023-12-19", time_et: "bmo", when: "before the open on 2023-12-19", peer_by: "industry", group: "Semiconductors",
    return: -0.0856, z: -6.2, percentile: 0.996, n_as_extreme: 9, n_history: 2520,
  };
  const peerMove = { kind: "peer_move", label: LABEL, ticker: "QCOM", peer_by: "industry", group: "Semiconductors", return: -0.0773, z: -6.1, percentile: 0.999, n_as_extreme: 3, n_history: 2520 };
  const release = { kind: "release", label: LABEL, event_key: "CPI", name: "Consumer Price Index", ticker: null, date: "2023-12-19", time_et: "08:30", when: "08:30 New York time on 2023-12-19" };

  it("each candidate is plain words: what and when, and a peer's move and rarity", () => {
    expect(candidateSentence(peerEvent as CandidateItem)).toBe(
      `AMD earnings, before the open on 2023-12-19. AMD ${MINUS}8.56% that day, as extreme on 9 of the past 2,520 days (about 1 in 280)`,
    );
    expect(candidateSentence(peerMove as CandidateItem)).toBe(
      `QCOM ${MINUS}7.73% that day, as extreme on 3 of the past 2,520 days (about 1 in 840); among the day’s rarest S&P 500 moves (Semiconductors)`,
    );
    expect(candidateSentence(release as CandidateItem)).toBe("Consumer Price Index, 08:30 New York time on 2023-12-19");
  });

  it("the tile's line shows the first candidate under its fixed label; the panel lists each, labelled, with no causal words", () => {
    const card = withCands({ items: [peerEvent, peerMove, release], more: 2, peers_by: "industry", peer_group: "Semiconductors", peers: 4 });
    expect(causeLine(card)).toMatchObject({ kind: "candidate", label: LABEL });
    const tile = renderToStaticMarkup(<CardTile card={card} rank={1} status="stats_only" date="2023-12-19" />);
    expect(tile.match(/Same-day candidate, not confirmed:/g)).toHaveLength(1);
    const panel = renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date="2023-12-19" />);
    // The list itself: the line under the move repeats the first one, as the tile does.
    const list = panel.slice(panel.indexOf('data-testid="cause-candidates"'));
    expect(list.match(/Same-day candidate, not confirmed:/g)).toHaveLength(3);
    expect(panel).toContain("2 more found, not listed: events or moves.");
    expect(panel).not.toMatch(/\b(because|caused|driven by)\b/i);
    expect(panel).toContain("Also looked at 4 other S&amp;P 500 members in Semiconductors, for events of their own or a move among the day’s rarest.");
  });

  it("a fund card shows its peer note", () => {
    // The pack's own half sentence, as stored: the page says it whole, from the fields beside it.
    const note = "the largest S&P 500 members in Health Care by index weight, standing in for the fund's holdings, which are not stored";
    const card = withCands({ items: [release], more: 0, peers_by: "fund_sector", peer_group: "Health Care", peers: 10, peer_note: note });
    const panel = renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date="2023-12-19" />);
    expect(panel).toContain('data-testid="peer-note"');
    expect(panel).toContain("Also looked at the 10 largest S&amp;P 500 members in Health Care, for events of their own or a move among the day’s rarest. They stand in for the fund’s own holdings, which aren’t stored.");
    expect(panel).not.toContain(note.replaceAll("&", "&amp;").slice(0, 40));
  });

  it("an empty, malformed or older-shaped field renders nothing", () => {
    for (const v of [null, [], [{ text: "x" }], "text", { items: [] }, { items: [{}] }, { items: "x" }, { items: [{ kind: "peer_move", label: LABEL }] }]) {
      expect(candidateText(withCands(v))).toBeNull();
    }
  });
});

describe("the cause under the move, and the card's place in the day", () => {
  const brief = (rendered as unknown as { briefs: { date: string; rendered: Rendered }[] }).briefs.find((b) => b.date === "2023-12-19")!.rendered;
  const cards = cardsOf("2023-12-19");
  const LINE = /<p class="card__cause[^>]*data-testid="cause-line".*?<\/p>/g;
  const both = (card: Card, w?: WrittenCard, withheld = false) => {
    const props = { card, rank: 1, status: "validated" as const, date: "2023-12-19", withheld, written: w && { card: w, sources: brief.sources } };
    return { tile: renderToStaticMarkup(<CardTile {...props} />), panel: renderToStaticMarkup(<CardDetail {...props} />) };
  };
  const written = (over: object = {}): [Card, WrittenCard] => {
    const w = brief.cards.find((c) => c.reported.length > 0)!;
    return [cards.find((c) => c.id === w.id)!, { ...w, ...over } as WrittenCard];
  };

  it("the panel says the tile's own cause line, whole, once, above the history, with the way down to the explanation", () => {
    for (const w of brief.cards) {
      const { tile, panel } = both(cards.find((c) => c.id === w.id)!, w);
      const line = tile.match(LINE)!;
      expect(line).toHaveLength(1);
      expect(panel.match(LINE)).toEqual(line);
      const why = /<h3 id="([^"]+)" class="card__why-head"/.exec(panel)![1];
      expect(panel).toContain(`<a href="#${why}" data-why-jump="${why}" data-testid="why-jump">Read why it moved</a>`);
      expect(panel.indexOf('data-testid="card-answer"')).toBeLessThan(panel.indexOf('data-testid="card-history"'));
    }
  });

  it("with no cause to read, the line says so and no link leads down to one", () => {
    for (const [withheld, says] of [[false, "No explanation yet"], [true, "Explanation held back"]] as const) {
      const { panel } = both(cards[0]!, undefined, withheld);
      expect(panel.match(LINE)?.[0]).toContain(says);
      expect(panel).not.toContain("why-jump");
    }
  });

  it("with nothing between the move and the explanation, it is not said twice", () => {
    const [card, w] = written();
    const { panel } = both({ ...card, past_cases: undefined, similar_trigger: undefined } as unknown as Card, w);
    expect(panel).toContain('data-testid="card-why"');
    expect(panel).not.toContain("card-answer");
  });

  it("the tile says how the card stands to the day's driver in the words the panel uses", () => {
    for (const relation of ["with_day", "against_day", "unrelated"] as const) {
      const { tile, panel } = both(...written({ relation_to_day: relation }));
      const said = /data-testid="tile-relation">([^<]+)</.exec(tile)![1];
      expect(said).toBe(RELATION_TEXT[relation]);
      expect(panel).toContain(`<li data-testid="relation-to-day">${said}</li>`);
    }
  });

  it("no driver that day, or a value missing or not known: nothing, on the tile or in the panel", () => {
    for (const relation of ["no_day_driver", undefined, null, "", "sideways", "toString", 1]) {
      const { tile, panel } = both(...written({ relation_to_day: relation }));
      expect(tile).not.toContain("tile-relation");
      expect(tile).toContain("tile-sources");
      expect(panel).not.toContain("relation-to-day");
    }
    // Neither a source nor a driver: no empty line on the tile.
    expect(both(cards[0]!).tile).not.toContain("tile__from");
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
