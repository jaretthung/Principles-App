import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import real from "@/fixtures/pack-2026-11-24.real.json";
import dev from "@/fixtures/event-explainers.json";
import rendered from "@/fixtures/rendered-briefs.json";
import causes from "@/fixtures/rendered-briefs-causes.json";
import type { Brief, Card, CardCandidates, DataPack, EventExplainers } from "@/lib/types";
import type { WrittenRow } from "@/lib/written";
import { cardId } from "@/lib/describe";
import { causeLine, peersText } from "@/lib/summary";
import { CardDetail } from "@/components/CardView";
import { EventDetail } from "@/components/EventDetail";
import { DayView } from "@/components/DayView";

/* The page says what was done: a look that failed, or that nobody made, is never told as a look that found nothing. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeAll(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
afterAll(() => vi.unstubAllEnvs());

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const storedDay = (date: string) => fixtures.briefs.find((b) => b.date === date) as unknown as Brief;
const cardOn = (date: string, id: string) => (storedDay(date).data_pack.cards).find((c) => cardId(c) === id)!;
const panel = (card: Card) => textOf(renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date="2024-05-07" />));
/** A step that failed, exactly as the night's run stores it (analyst pipeline.py): no items, its error, and no more. */
const ERROR = "KeyError: 'close'";

describe("a step of the night that failed", () => {
  const base = cardOn("2024-05-07", "size-cper");

  it("the search for other events and moves: said to have not finished, never that none were found", () => {
    const text = panel({ ...base, cause_candidates: { items: [], more: 0, error: ERROR } } as unknown as Card);
    expect(text).toContain("The search for other events and moves did not finish for this day. None listed does not mean there were none.");
    expect(text).not.toContain("No same-day candidates were found");
    expect(text).not.toContain("KeyError");
  });

  it("the search for similar past days: the same, with no rule to open, since none is stored", () => {
    const text = panel({ ...base, chart: undefined, past_cases: { label: base.past_cases!.label, items: [], error: ERROR } } as unknown as Card);
    expect(text).toContain("The search for similar past days did not finish for this day. None shown does not mean there were none.");
    expect(text).not.toContain("No similar past days were found");
    expect(text).not.toContain("How these were chosen");
    expect(text).not.toContain("KeyError");
  });

  it("a search that finished and found none still says so", () => {
    const none = panel({ ...base, cause_candidates: { items: [], more: 0, peers_by: null, peer_group: null, peers: 0 } } as unknown as Card);
    expect(none).toContain("No same-day candidates were found.");
    expect(none).not.toContain("did not finish");
    // Why none was looked for, and its rule.
    const quiet = panel(cardOn("2024-05-07", "streak-axp"));
    expect(quiet).toContain("None shown. The search goes by the size of the day’s price move and starts from about 2 usual daily swings; AXP’s was 1.3 that day.");
    expect(quiet).toContain("How these were chosen");
  });
});

describe("a day whose events could not be explained", () => {
  const LABEL = "What happened, and what it usually means";
  const draw = async (over: object) => {
    const pack = { ...real, ...over } as unknown as DataPack;
    const html = renderToStaticMarkup(await DayView({ brief: { ...storedDay("2024-05-07"), date: pack.date, data_pack: pack, written: undefined }, sp: {}, at: `/days/${pack.date}` }));
    return { html, text: textOf(html) };
  };
  const SAID = "This day’s scheduled events could not be explained. They are listed under Events and reactions .";

  it("says so where their line would be, with the link to them, and never the stored error", async () => {
    expect(real.events_today.length).toBeGreaterThan(0);
    const { html, text } = await draw({ event_explainers: { label: LABEL, items: [], error: ERROR } });
    expect(text).toContain(SAID);
    expect(html.match(/data-testid="events-unexplained">(.*?)<\/p>/)![1]).toContain('href="/days/2026-11-24?ref=events"');
    expect(html).not.toContain("KeyError");
    expect(text).not.toContain("No scheduled release");
  });

  it("says nothing on a day with no events, or whose events were explained", async () => {
    expect((await draw({ event_explainers: { label: LABEL, items: [], error: ERROR }, events_today: [] })).html).not.toContain("events-unexplained");
    expect((await draw({})).html).not.toContain("events-unexplained");
  });
});

describe("who was looked at beside a card", () => {
  const all = [...fixtures.briefs.flatMap((b) => b.data_pack.cards as unknown as Card[]), ...(real.cards as unknown as Card[])]
    .map((c) => c.cause_candidates).filter((c): c is CardCandidates => !!c);

  it("every stored card with peers says how many, of what and what for; one with none says nothing", () => {
    const kinds = new Set<string>();
    for (const c of all) {
      const text = peersText(c);
      if (!c.peers) { expect(text).toBeNull(); continue; }
      kinds.add(c.peers_by!);
      const many = c.peers > 1, fund = c.peers_by!.startsWith("fund_");
      expect(text).toContain(`at ${fund ? `the ${many ? `${c.peers} ` : ""}largest` : `${many ? c.peers : "one"} other`} S&P 500 member${many ? "s" : ""} in ${c.peer_group}, for `);
      expect(text!.includes("holdings")).toBe(fund);
      expect(text).toMatch(/\.$/);
    }
    // The stored packs hold these ways of choosing: the test reads each of them, and says so when one goes.
    expect([...kinds].sort()).toEqual(["fund_sector", "industry", "sector"]);
  });

  it("a way of choosing the page does not know, or a group with no name, says nothing", () => {
    expect(peersText({ peers: 3, peers_by: "country", peer_group: "France" })).toBeNull();
    expect(peersText({ peers: 3, peers_by: "industry", peer_group: null })).toBeNull();
  });
});

describe("a brief written by code: there is no cause to tell", () => {
  const rowOf = (file: unknown, date: string) => structuredClone((file as { briefs: WrittenRow[] }).briefs.find((b) => b.date === date)!);
  const page = async (row: WrittenRow, over: Partial<Brief> = {}, sp = {}) =>
    textOf(renderToStaticMarkup(await DayView({ brief: { ...storedDay(row.date), ...over, written: row }, sp, at: `/days/${row.date}` })));
  const LOOKED = /No cause found|Our reading/, PROMISED = /cause stays hidden|causes stay hidden|Show the explanation|to see why/;
  const GIVEN = "No cause is given: this brief was written by code.", SOUGHT = "No cause was looked for: this brief was written by code.";
  const count = (text: string, said: string) => text.split(said).length - 1;

  it.each([
    // Never asked, so nobody looked. The other reasons can come after the model had searched (analyst nightly.py).
    ["incomplete", SOUGHT, GIVEN], ["guard_unread", SOUGHT, GIVEN],
    ["guard", GIVEN, SOUGHT], ["failed", GIVEN, SOUGHT], ["unreachable", GIVEN, SOUGHT], ["a reason added later", GIVEN, SOUGHT],
  ])("reason %s: the day says it once, not on its tiles, an open card says it too, and nothing says somebody read or looked", async (reason, said, not) => {
    const row = rowOf(rendered, "2024-12-03");
    row.rendered!.fallback_reason = reason;
    const day = await page(row);
    expect(day).toContain(`What drove the day ${said}`);
    expect(count(day, said)).toBe(1);
    // The notice above the story gives the reason, in words for each one known.
    expect(day).toMatch(reason === "a reason added later" ? /Written by code, without the model\./ : /Written by code, without the model, because [a-z]/);
    // An open card adds it under the move and under why it moved.
    const open = await page(row, {}, { card: "volume-ktos" });
    expect(count(open, said)).toBe(1 + 2);
    for (const text of [day, open]) {
      expect(text).not.toMatch(LOOKED);
      expect(text).not.toContain(not);
      expect(text).not.toContain("so no cause was looked for");
      // Practice mode, which the server always draws, promises no cause that is not there.
      expect(text).not.toMatch(PROMISED);
    }
    expect(day).toContain(" is on: what else happened that day stays hidden until you choose to show it.");
    expect(open).toContain("Decide what you think happens next, then show the rest.");
  });

  it("the way down from a card's top names what else happened where something is listed there, and is left out where nothing is", () => {
    const brief = rowOf(rendered, "2024-12-03").rendered!;
    const links = storedDay("2024-12-03").data_pack.cards.map((card) => {
      const written = { card: brief.cards.find((c) => c.id === cardId(card))!, sources: brief.sources, none: GIVEN };
      const html = renderToStaticMarkup(<CardDetail card={card} rank={1} status="validated" date="2024-12-03" written={written} />);
      return [(card as { cause_candidates?: CardCandidates }).cause_candidates!.items.length > 0, /data-testid="why-jump">([^<]+)</.exec(html)?.[1] ?? null];
    });
    for (const [listed, link] of links) expect(link).toBe(listed ? "See what else happened that day" : null);
    expect(new Set(links.map(([listed]) => listed))).toEqual(new Set([true, false]));
  });

  it("an event's panel names the day's story only where one waits with it", () => {
    const section = (dev as unknown as { event_explainers: EventExplainers }).event_explainers, e = section.items.find((x) => x.chain && x.status === "pass")!;
    const said = (none: boolean) => textOf(renderToStaticMarkup(<EventDetail e={e} section={section} date="2024-12-03" dayCards={["a"]} noCause={none} />));
    const until = "until you have called or shown every card, or choose to show it. 1 of 1 card still to call or show. Show the explanation";
    expect(said(false)).toContain(`fit its usual chain stays hidden with the day’s story ${until}`);
    expect(said(true)).toContain(`fit its usual chain stays hidden ${until}`);
  });

  it("a day code writes by design says nobody looked: it was never the model's", async () => {
    const row = rowOf(causes, "2024-09-24"), some = fixtures.briefs[0] as unknown as Brief;
    const text = await page(row, { ...some, date: row.date, pack_hash: row.rendered!.pack_hash, data_pack: { ...some.data_pack, cards: [] } });
    expect(text).not.toMatch(LOOKED);
    expect(text).toContain(`What drove the day ${SOUGHT}`);
  });

  it("a cause the model looked for and did not find keeps its words, and practice mode its promise", async () => {
    const row = rowOf(rendered, "2024-10-11");
    expect(row.rendered!.written_by).toBe("model");
    const day = await page(row, {}, { card: cardId(storedDay("2024-10-11").data_pack.cards[0]!) });
    expect(day).toContain("What drove the day No cause found Our reading, not confirmed by a source This is a made-up market used for testing, so no news drove the day.");
    expect(day).toContain("Practice mode: the day’s story stays hidden until you have shown every card, or choose to show it.");
    expect(day).toContain(" is on: causes stay hidden until you choose to show them.");
    expect(day).toContain("Why do you think it moved? Optional. Not sent or saved.");
    const w = row.rendered!.cards.find((c) => c.basis === "unexplained" && c.reading.length > 0)!;
    expect(causeLine(cardOn("2024-10-11", w.id), w)).toMatchObject({ kind: "reading", label: "Our reading, not confirmed by a source" });
  });
});
