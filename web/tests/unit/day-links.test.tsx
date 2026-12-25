import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import real from "@/fixtures/pack-2026-11-24.real.json";
import type { CandidateItem, Card, DataPack, EventExplainer } from "@/lib/types";
import { cardOfInstrument, eventOfCandidate } from "@/lib/day-links";
import { explainersOf } from "@/lib/events";
import { candidatesOf } from "@/lib/summary";
import { CardDetail } from "@/components/CardView";
import { EventDetail } from "@/components/EventDetail";

// The links between a card and an event, on the real day whose cards and events meet both ways: TXN's card lists ADI's
// results, and Medtronic's chain names XLV, which has a card of its own.
const pack = real as unknown as DataPack;
const date = pack.date;
const cards = pack.cards as unknown as Card[];
const section = explainersOf(pack)!;
const card = (t: string) => cards.find((c) => c.ticker === t)!;
const event = (key: string) => section.items.find((e) => e.event_key === key)!;
const adi = candidatesOf(card("TXN"))!.items.find((i) => i.event_key === "EARNINGS:ADI")!;

const html = (el: React.ReactNode) => renderToStaticMarkup(<>{el}</>);
const words = (h: string) =>
  withoutPopovers(h).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** The links with this test id: where each goes, its words, what a screen reader calls it, and where it stands. */
const links = (h: string, id: string) =>
  [...h.matchAll(new RegExp(`<a [^>]*data-testid="${id}"[^>]*>.*?</a>`, "gs"))].map((m) => ({
    href: /href="([^"]*)"/.exec(m[0])![1], seen: words(m[0]), name: /aria-label="([^"]*)"/.exec(m[0])?.[1], index: m.index, whole: m[0],
  }));
/** The markup without those links, nor the space that sets each off from its sentence. */
const without = (h: string, id: string) => links(h, id).reduce((t, l) => t.replace(` ${l.whole}`, ""), h);
/** The gate open last before a place in the markup: what a reader opens to see it. */
const gateAt = (h: string, index: number) => [...h.slice(0, index).matchAll(/data-why-key="([^"]*)"/g)].at(-1)?.[1];

describe("an event a card lists", () => {
  it("is the day's event with the same key and date", () => {
    expect(eventOfCandidate(adi, section.items)?.id).toBe(event("EARNINGS:ADI").id);
  });

  it("no match, or two, gives none", () => {
    const e = event("EARNINGS:ADI");
    const others = section.items.filter((x) => x !== e);
    expect(eventOfCandidate(adi, others)).toBeNull();
    expect(eventOfCandidate(adi, [...section.items, { ...e, id: `${e.id}-again` }])).toBeNull();
    expect(eventOfCandidate({ ...adi, date: "2026-11-23" }, section.items)).toBeNull();
    expect(eventOfCandidate({ ...adi, event_key: "EARNINGS:AD" }, section.items)).toBeNull();
    expect(eventOfCandidate({ ...adi, event_key: undefined }, section.items)).toBeNull();
    expect(eventOfCandidate({ ...adi, date: undefined }, section.items)).toBeNull();
  });

  it("an event whose panel says only that it is not shown gives none", () => {
    const held = section.items.map((e) => (e.event_key === "EARNINGS:ADI" ? { ...e, status: "withheld" } as EventExplainer : e));
    expect(eventOfCandidate(adi, held)).toBeNull();
  });
});

describe("an instrument in an event's chain", () => {
  it("is the card whose own ticker it is", () => {
    expect(cardOfInstrument("XLV", cards)).toBe(card("XLV"));
  });

  it("no card, or two, gives none; nor does a card without a ticker", () => {
    expect(cardOfInstrument("MDT", cards)).toBeNull();
    expect(cardOfInstrument("XL", cards)).toBeNull();
    expect(cardOfInstrument(null, cards)).toBeNull();
    expect(cardOfInstrument("XLV", [...cards, { ...card("XLV"), id: "volume-xlv" }])).toBeNull();
    expect(cardOfInstrument("XLV", [{ ...card("XLV"), ticker: null } as unknown as Card])).toBeNull();
  });
});

const withCandidates = (items: CandidateItem[]): Card => {
  const c = structuredClone(card("TXN")) as Card & { cause_candidates: { items: CandidateItem[] } };
  c.cause_candidates.items = items;
  return c;
};
const cardHtml = (c: Card, events?: readonly EventExplainer[]) =>
  html(<CardDetail card={c} rank={1} status="stats_only" date={date} events={events} />);

describe("on the card", () => {
  it("the link follows the whole sentence, and its label stands word for word before it", () => {
    const h = cardHtml(card("TXN"), section.items);
    const found = links(h, "candidate-event");
    expect(found.map((l) => [l.seen, l.name, l.href])).toEqual([["About this event", "About this event: ADI earnings (Q4 2026)", `/days/${date}?event=${event("EARNINGS:ADI").id}`]]);
    const row = [...h.matchAll(/<li data-kind[^>]*>.*?<\/li>/gs)].map((m) => m[0]).find((r) => r.includes("candidate-event"))!;
    expect(words(row)).toMatch(/^Same-day candidate, not confirmed: ADI earnings \(Q4 2026\), .+\. About this event$/);
    // It waits with the card's explanation in practice mode.
    expect(gateAt(h, found[0]!.index)).toBe(card("TXN").id);
  });

  it("two events on one card give two links a screen reader can tell apart", () => {
    const e = event("EARNINGS:MDT");
    const h = cardHtml(withCandidates([adi, { ...adi, event_key: e.event_key, date: e.date!, name: "MDT earnings (Q2 2027)" }]), section.items);
    expect(links(h, "candidate-event").map((l) => l.name)).toEqual(["About this event: ADI earnings (Q4 2026)", "About this event: MDT earnings (Q2 2027)"]);
  });

  it("without the day's events there is no link, and every other word is the same", () => {
    const [a, b] = [cardHtml(card("TXN"), section.items), cardHtml(card("TXN"))];
    expect(links(b, "candidate-event")).toEqual([]);
    expect(words(without(a, "candidate-event"))).toBe(words(b));
  });
});

describe("in the event", () => {
  const ids = cards.map((c) => c.id!);
  const eventHtml = (of?: readonly Card[]) =>
    html(<EventDetail e={event("EARNINGS:MDT")} section={section} date={date} dayCards={ids} cards={of} />);

  it("the link follows the step's own sentence, and names the fund", () => {
    const h = eventHtml(cards);
    const found = links(h, "step-card");
    // Medtronic itself has no card that day; its sector fund does.
    expect(found.map((l) => [l.seen, l.name, l.href])).toEqual([["Card for XLV", "Card for XLV, Health Care Select Sector", `/days/${date}?card=${card("XLV").id}`]]);
    expect(words(h.slice(0, found[0]!.index))).toMatch(/\.$/);
    expect(gateAt(h, found[0]!.index)).toBe("day");
  });

  it("nothing else in the panel changes: the caution stands as it was", () => {
    const [a, b] = [eventHtml(cards), eventHtml()];
    expect(links(b, "step-card")).toEqual([]);
    expect(words(without(a, "step-card"))).toBe(words(b));
    expect(words(a)).toContain("Fits or not, this does not show the release caused the move.");
  });
});
