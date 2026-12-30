import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rebased from "@/fixtures/briefs-reactions-rebased-synthetic.json";
import real from "@/fixtures/pack-2026-11-24.real.json";
import type { Brief, CandidateItem, Card, CardCandidates, DataPack } from "@/lib/types";
import { cardId } from "@/lib/describe";
import { MINUS } from "@/lib/format";
import { namedOn } from "@/lib/names";
import { byKind, candidateSentence, causeLine, timeKnown } from "@/lib/summary";
import { CardDetail, CardTile } from "@/components/CardView";

/* On a card: what happened stands apart from what only moved as well, and companies are called by name. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([.,:])/g, "$1");
const packOn = (briefs: unknown, date: string) => (briefs as Brief[]).find((b) => b.date === date)!.data_pack;
const REAL = real as unknown as DataPack;
const OCT = packOn(fixtures.briefs, "2024-10-11"), DEC = packOn(rebased.briefs, "2024-12-03");
const cardOf = (pack: DataPack, id: string) => pack.cards.find((c) => cardId(c) === id)!;
const candidates = (c: Card) => (c as unknown as { cause_candidates: CardCandidates }).cause_candidates;
const withItems = (c: Card, items: CandidateItem[], more = 0) => ({ ...c, cause_candidates: { ...candidates(c), items, more } }) as unknown as Card;
const draw = (card: Card, pack: DataPack) =>
  renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date={pack.date} pack={{ ...pack, held: new Set<string>() }} />);
const listOf = (html: string) => {
  const from = html.indexOf('data-testid="cause-candidates"');
  return from < 0 ? "" : html.slice(html.lastIndexOf("<section", from), html.indexOf("</section>", from));
};
const part = (html: string, id: string) => {
  const from = html.indexOf(`data-testid="${id}"`);
  return from < 0 ? null : textOf(html.slice(html.lastIndexOf("<div", from), html.indexOf("</ul>", from)));
};

const EVENTS = "Events around that time", MOVES = "Also moved that day";
const WINDOW = "From the close before to this day’s close.", UNTIMED = "Where an event’s time isn’t known, it may fall outside that.";
const TOGETHER = "They moved on the same day. That alone doesn’t show that one moved the other.";
const LABEL = "Same-day candidate, not confirmed:";

const txn = cardOf(REAL, "size-txn");
const [adi, mpwr] = candidates(txn).items as [CandidateItem, CandidateItem, CandidateItem];

/*
 * The stored days hold peers' moves, releases at 09:15 and one peer's results before the open. An event of the card's
 * own, one after the close, one with no known time and a kind this page does not know are built here field by field, as
 * analyst candidates.py (_event, _when) stores them.
 */
const built = (over: Partial<CandidateItem>): CandidateItem => ({
  kind: "own_event", label: "Same-day candidate, not confirmed", event_key: "EARNINGS:TXN", name: "TXN earnings (Q4 2026)", ticker: "TXN",
  date: "2026-11-24", time_et: "bmo", when: "before the open on 2026-11-24", ...over,
});

describe("what happened, and what only moved", () => {
  it("a peer's results stand under the one heading, the peers that only moved under the other, each with its label", () => {
    const list = listOf(draw(txn, REAL));
    const happened = part(list, "candidates-events")!, moved = part(list, "candidates-moves")!;
    expect(happened.trim()).toBe(
      `${EVENTS} ${WINDOW} ${LABEL} ADI earnings (Q4 2026), before the open on Nov 24. Analog Devices (ADI) ${MINUS}17.37% that day, as extreme on 1 of the past 2,520 days.`,
    );
    expect(moved).toContain(`${MOVES} ${TOGETHER} ${LABEL} Monolithic Power Systems (MPWR) ${MINUS}10.77% that day, as extreme on 21 of the past 2,520 days (about 1 in 120); among the day’s rarest S&P 500 moves (Semiconductors).`);
    expect(moved).toContain(`${LABEL} Micron Technology (MU) ${MINUS}11.01% that day`);
    expect(textOf(list).split(LABEL)).toHaveLength(4);
    // Events come first, and both lists are under the one heading they had.
    expect(list.indexOf(EVENTS)).toBeGreaterThan(list.indexOf("Also on this day"));
    expect(list.indexOf(MOVES)).toBeGreaterThan(list.indexOf(EVENTS));
  });

  it("each list is named by its own heading, a step below the part's", () => {
    const list = listOf(draw(txn, REAL));
    for (const [heading, id] of [[EVENTS, "events"], [MOVES, "moves"]]) {
      expect(list).toContain(`<h5 id="detail-size-txn-cands-${id}">${heading}</h5>`);
      expect(list).toContain(`<ul aria-labelledby="detail-size-txn-cands-${id}">`);
    }
  });

  it("the day's release is an event, listed before the moves though it is stored after them", () => {
    const jnj = cardOf(DEC, "streak-jnj-200d");
    expect(candidates(jnj).items.map((i) => i.kind)).toEqual(["peer_move", "peer_move", "release"]);
    const list = listOf(draw(jnj, DEC));
    expect(part(list, "candidates-events")).toContain(`${LABEL} Industrial Production and Capacity Utilization, 09:15 New York time on Dec 3.`);
    expect(part(list, "candidates-moves")).toContain("Eli Lilly (LLY)");
    expect(list.indexOf("Industrial Production")).toBeLessThan(list.indexOf("Eli Lilly"));
  });

  it("a list with nothing in it is left out, and that no event is listed is never told as none that day", () => {
    const acn = cardOf(OCT, "size-acn"), text = textOf(listOf(draw(acn, OCT)));
    expect(text).toContain(MOVES);
    expect(text).not.toContain(EVENTS);
    expect(text).not.toContain(WINDOW);
    expect(text).not.toMatch(/\bno (same-day |other )?(events?|candidates)\b/i);
    expect(text).toContain("3 more found, not listed: events or moves.");
    const ktos = textOf(listOf(draw(cardOf(DEC, "volume-ktos"), DEC)));
    expect(ktos).toContain(EVENTS);
    expect(ktos).not.toContain(MOVES);
    expect(ktos).not.toContain(TOGETHER);
    expect(ktos).not.toContain("more found");
    expect(textOf(listOf(draw(withItems(acn, candidates(acn).items, 1), OCT)))).toContain("1 more found, not listed: an event or a move.");
  });

  it("an item of a kind the page does not know stands after both lists, under neither heading, with its label and its stored name", () => {
    const odd = built({ kind: "index_change", event_key: "INDEX", name: "An index changed its members", ticker: null });
    expect(byKind([odd, mpwr, adi])).toEqual({ events: [adi], moves: [mpwr], others: [odd] });
    const list = listOf(draw(withItems(txn, [odd, mpwr, adi]), REAL));
    for (const id of ["candidates-events", "candidates-moves"]) expect(part(list, id)).not.toContain("An index changed");
    expect(textOf(list.slice(list.indexOf(MOVES)))).toContain(`${LABEL} An index changed its members, before the open on Nov 24.`);
  });

  it("the company's own event is an event, with no move beside it: the card is about that move", () => {
    const list = listOf(draw(withItems(txn, [built({ time_et: "amc", when: "after the close on 2026-11-23", date: "2026-11-23" }), mpwr]), REAL));
    expect(part(list, "candidates-events")!.trim()).toBe(`${EVENTS} ${WINDOW} ${LABEL} TXN earnings (Q4 2026), after the close on Nov 23.`);
  });

  it("says nothing of one thing producing another", () => {
    for (const [c, p] of [[txn, REAL], [cardOf(DEC, "streak-jnj-200d"), DEC], [cardOf(OCT, "size-intc"), OCT]] as const) {
      expect(textOf(listOf(draw(c, p)))).not.toMatch(/\b(because|caused?|driven|due to|after|as a result|explains?)\b/i);
    }
  });
});

describe("when an event was", () => {
  const words = { named: namedOn(REAL), date: REAL.date };
  const at = (time_et: string | null, when: string, date = "2026-11-24") => built({ time_et, when, date });

  it.each([
    ["bmo", "before the open on 2026-11-24", "before the open on Nov 24"],
    ["09:15", "09:15 New York time on 2026-11-24", "09:15 New York time on Nov 24"],
    ["amc", "after the close on 2026-11-24", "after the close on Nov 24"],
    [null, "on 2026-11-24, time not known", "on Nov 24, time not known"],
  ])("time %s: the date as the page writes dates, and the time of day kept", (time, when, said) => {
    expect(candidateSentence(at(time, when), words)).toBe(`TXN earnings (Q4 2026), ${said}`);
  });

  it("carries the year when it is another than the page's", () => {
    const eve = at("amc", "after the close on 2025-12-31", "2025-12-31");
    expect(candidateSentence(eve, { ...words, date: "2026-01-02" })).toBe("TXN earnings (Q4 2026), after the close on Dec 31, 2025");
  });

  it("words without the stored date in them stay as they are", () => {
    expect(candidateSentence(at("bmo", "before the open"), words)).toBe("TXN earnings (Q4 2026), before the open");
    expect(candidateSentence({ ...at("bmo", "before the open on 2026-11-24"), date: undefined }, words)).toBe("TXN earnings (Q4 2026), before the open on 2026-11-24");
  });

  it("only an event with no known time puts the span in doubt, read from its stored time and not from its words", () => {
    for (const t of ["bmo", "amc", "09:15", "8:30", " BMO "]) expect(timeKnown({ time_et: t }), t).toBe(true);
    for (const t of [null, undefined, "", "dmh", "tbd"]) expect(timeKnown({ time_et: t }), String(t)).toBe(false);
    const says = (items: CandidateItem[]) => part(listOf(draw(withItems(txn, items), REAL)), "candidates-events")!;
    expect(says([adi])).not.toContain(UNTIMED);
    expect(says([adi, at(null, "on 2026-11-24, time not known")])).toContain(`${WINDOW} ${UNTIMED}`);
  });
});

describe("how rare a peer's move was", () => {
  it("a record is said to be the peer's own", () => {
    const said = candidateSentence({ ...mpwr, n_as_extreme: 0, percentile: 1 }, { named: namedOn(REAL), date: REAL.date });
    expect(said).toBe(`Monolithic Power Systems (MPWR) ${MINUS}10.77% that day, its rarest on record, out of 2,520 days; among the day’s rarest S&P 500 moves (Semiconductors)`);
  });
});

describe("the closed line, on the tile and under the move", () => {
  const lineOf = (html: string) => textOf(/data-testid="cause-line"[^>]*>(.*?)<\/p>/s.exec(html)![1]!).trim();
  const tile = (c: Card, p: DataPack) =>
    lineOf(renderToStaticMarkup(<CardTile card={c} rank={1} status="stats_only" date={p.date} pack={{ ...p, held: new Set<string>() }} />));

  it("a move by how far, with the name; how rare it was is the list's to say", () => {
    expect(tile(cardOf(OCT, "size-acn"), OCT)).toBe(`${LABEL} Intel (INTC) +5.69% that day`);
    expect(lineOf(draw(cardOf(OCT, "size-acn"), OCT))).toBe(`${LABEL} Intel (INTC) +5.69% that day`);
    expect(causeLine(txn, undefined, false, null, { named: namedOn(REAL), date: REAL.date })).toMatchObject({ kind: "candidate" });
  });

  it("an event by its name and time, whatever its kind, and never by a move; the list keeps the move", () => {
    const said = `${LABEL} ADI earnings (Q4 2026), before the open on Nov 24`;
    expect(tile(txn, REAL)).toBe(said);
    expect(lineOf(draw(txn, REAL))).toBe(said);
    expect(part(listOf(draw(txn, REAL)), "candidates-events")).toContain(`Analog Devices (ADI) ${MINUS}17.37% that day, as extreme on 1 of the past 2,520 days`);
    for (const kind of ["own_event", "peer_event", "release"] as const) {
      const withMove = withItems(txn, [built({ kind, name: "An event", return: -0.1, n_history: 2520, n_as_extreme: 1, percentile: 99.96 })]);
      expect(tile(withMove, REAL), kind).toBe(`${LABEL} An event, before the open on Nov 24`);
    }
  });

  it("an event's line is marked by the item's stored kind, so it is drawn whole; a move's and an unknown kind's are not", () => {
    // Its words say nothing of it: the same name and time under every kind.
    const marked = (kind: string) => {
      const c = withItems(txn, [built({ kind, name: "An event", return: -0.1 })]);
      const tileHtml = renderToStaticMarkup(<CardTile card={c} rank={1} status="stats_only" date={REAL.date} pack={{ ...REAL, held: new Set<string>() }} />);
      return [tileHtml, draw(c, REAL)].map((html) => /<p [^>]*data-testid="cause-line"[^>]*>/.exec(html)![0].includes("data-event"));
    };
    for (const kind of ["own_event", "peer_event", "release"]) expect(marked(kind), kind).toEqual([true, true]);
    for (const kind of ["peer_move", "index_change"]) expect(marked(kind), kind).toEqual([false, false]);
  });
});

describe("companies and funds by name, the ticker beside it", () => {
  it("a ticker nobody has a name for stands alone", () => {
    expect(namedOn(REAL)("ZZZZ")).toBe("ZZZZ");
    expect(candidateSentence({ ...mpwr, ticker: "ZZZZ", n_history: null }, { named: namedOn(REAL), date: REAL.date })).toContain(`ZZZZ ${MINUS}10.77% that day`);
  });

  it("the related moves, pairs by both names, and a topic as stored", () => {
    const smh = cardOf(packOn(fixtures.briefs, "2023-12-19"), "own-way-smh");
    const card = { ...smh, members: [smh.lead.subject, "NVDA", "SPY|TLT", "DIS:200d", "topic:chip export rules", "ZZZZ"] } as Card;
    const html = draw(card, packOn(fixtures.briefs, "2023-12-19"));
    const list = html.slice(html.indexOf('aria-label="Related moves"'));
    const names = [...list.slice(0, list.indexOf("</ul>")).matchAll(/<li>(.*?)<\/li>/g)].map((m) => textOf(m[1]!));
    expect(names.slice(0, 1)).toEqual(["Nvidia (NVDA)"]);
    expect(names[1]).toMatch(/^.+ \(SPY\) and .+ \(TLT\)$/);
    expect(names[2]).toMatch(/^Walt Disney.* \(DIS\)$/);
    expect(names.slice(3)).toEqual(["chip export rules", "ZZZZ"]);
  });

  it("similar past days: other companies by name in the list, the chart's key, its lines and each case's heading", () => {
    const html = draw(txn, REAL), said = textOf(html);
    expect(txn.past_cases!.items.map((c) => c.ticker)).toEqual(["TXN", "TXN", "TXN", "NXPI", "NVDA", "SWKS"]);
    const rows = [...html.matchAll(/pc-pick__name">([^<]*)</g)].map((m) => m[1]!.trim());
    // The card's own past days keep the ticker: its head has just named it.
    expect(rows).toEqual(["TXN", "TXN", "TXN", "NXP Semiconductors (NXPI)", "Nvidia (NVDA)", "Skyworks Solutions (SWKS)"]);
    const lines = [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]!);
    expect(lines).toContain("TXN, Jan 24, 2018");
    expect(lines).toContain("NXP Semiconductors (NXPI), May 3, 2018");
    expect(said).toContain("TXN, Jan 24, 2018 (chosen below)");
    expect(said).toContain("NXP Semiconductors (NXPI), May 3, 2018 (chosen below)");
    const heads = [...html.matchAll(/<h4[^>]*>([^<]*)<\/h4>/g)].map((m) => m[1]!);
    expect(heads).toContain("TXN, Wednesday, January 24, 2018");
    expect(heads).toContain("NXP Semiconductors (NXPI), Thursday, May 3, 2018");
    // An address names a case by its ticker, as before.
    expect(html).toContain('value="NXPI-2018-05-03"');
  });

  it("a card with no ticker of its own names every case, whatever its relation says", () => {
    const html = draw({ ...txn, ticker: null } as unknown as Card, REAL);
    const rows = [...html.matchAll(/pc-pick__name">([^<]*)</g)].map((m) => m[1]!.trim());
    expect(rows.slice(0, 4)).toEqual(["Texas Instruments (TXN)", "Texas Instruments (TXN)", "Texas Instruments (TXN)", "NXP Semiconductors (NXPI)"]);
  });
});
