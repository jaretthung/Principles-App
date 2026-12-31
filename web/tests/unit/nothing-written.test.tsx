import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import invalid from "@/fixtures/rendered-briefs-invalid.json";
import real from "@/fixtures/pack-2026-11-24.real.json";
import dev from "@/fixtures/event-explainers.json";
import type { Brief, Card, DataPack } from "@/lib/types";
import type { WrittenCard, WrittenRow } from "@/lib/written";
import { cardId } from "@/lib/describe";
import { CardDetail } from "@/components/CardView";
import { DayView } from "@/components/DayView";

/*
 * Practice mode promises an explanation only where one is written. Where nothing is, or it was held back, the page's top
 * has said so already, so the bars say "the rest". Where a brief is written and found no cause for a card, the bar must
 * NOT change: that nothing was found is part of the answer it holds back.
 */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeAll(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const rows = (f: unknown) => (f as { briefs: WrittenRow[] }).briefs;
const HELD = rows(invalid)[0]!;
const DAY = HELD.date;
const stored = fixtures.briefs.find((b) => b.date === DAY) as unknown as Brief;
const explained = (dev as unknown as { event_explainers: DataPack["event_explainers"] }).event_explainers!;
const event = explained.items.find((e) => e.chain && e.status === "pass")!;
/** The day as the page draws it, with a release in it, so that an event's bar can be read too. */
const page = async (written: WrittenRow | null, sp: Record<string, string> = {}) =>
  renderToStaticMarkup(await DayView({ brief: { ...stored, data_pack: { ...stored.data_pack, event_explainers: explained }, written } as Brief, sp, at: `/days/${DAY}` }));
const PROMISED = /(show|shows) the explanation|causes stay hidden|to see why|Read why it moved|with the day.s story/i;

describe("a day with no explanation promises none", () => {
  it.each([["statistics only", null, "No explanation yet"], ["held back", HELD, "Explanation held back"]] as const)("%s", async (_, written, says) => {
    const day = textOf(await page(written)), card = textOf(await page(written, { card: cardId(stored.data_pack.cards[0]!) })), panel = textOf(await page(written, { event: event.id }));
    expect(day).toContain(says);
    expect(day).toContain(" is on: what else happened that day stays hidden until you choose to show it.");
    expect(card).toMatch(/Decide (what you think happens next|why you think it moved), then show the rest\. +Show the rest /);
    expect(panel).toMatch(/how this day.s moves fit its usual chain stays hidden until you have shown every card/);
    for (const text of [day, card]) expect(text).not.toMatch(PROMISED);
    // An event's own button keeps its words: its chain is an explanation, and it is there.
    expect(panel).toContain("Show the explanation");
    expect(panel).not.toContain("with the day’s story");
  });
});

const TXN = (real as unknown as { data_pack?: DataPack }).data_pack ?? (real as unknown as DataPack);
const link = (html: string) => /data-testid="why-jump">([^<]+)</.exec(html)?.[1] ?? null;
const bar = (html: string) => /data-testid="why-bar">(.*?)<\/div>/s.exec(html)![1]!.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const kind = (html: string) => /data-testid="cause-line" data-kind="([^"]+)"/.exec(html)?.[1];

describe("under a same-day candidate, which is no cause", () => {
  const card = TXN.cards.find((c) => cardId(c) === "size-txn")! as Card;
  const draw = (written?: WrittenCard) => renderToStaticMarkup(
    <CardDetail card={card} rank={1} status={written ? "validated" : "stats_only"} date="2026-11-24" pack={{ ...TXN, date: "2026-11-24" }} written={written && { card: written, sources: [], none: null }} />);
  const some = rows(rendered).find((b) => b.rendered!.written_by === "model")!.rendered!.cards[0]!;
  const said = [{ text: "Made-up words." }] as unknown as WrittenCard["reading"];

  it("with nothing written, the way down names what else happened, not why it moved", () => {
    const html = draw();
    expect(kind(html)).toBe("candidate");
    expect(link(html)).toBe("See what else happened that day");
    expect(bar(html)).toBe("|Show the rest|");
  });

  it("with a brief that names neither cause nor reading for the card: the same link, and the bar as on every written card", () => {
    const html = draw({ ...some, reported: [], reading: [] });
    expect(kind(html)).toBe("candidate");
    expect(link(html)).toBe("See what else happened that day");
    // Any other words here would tell, before the press, that no cause was found.
    expect(bar(html)).toBe(bar(draw({ ...some, reported: said, reading: [] })));
    expect(bar(html)).toBe("|Name the cause first|Show the explanation|");
  });

  it("a reported cause and a reading keep the way down to why it moved", () => {
    for (const [over, is] of [[{ reported: said, reading: [] }, "reported"], [{ reported: [], reading: said }, "reading"]] as [Partial<WrittenCard>, string][]) {
      const html = draw({ ...some, ...over });
      expect(kind(html)).toBe(is);
      expect(link(html)).toBe("Read why it moved");
      expect(bar(html)).toBe("|Name the cause first|Show the explanation|");
    }
  });
});
