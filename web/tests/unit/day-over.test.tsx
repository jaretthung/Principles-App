import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import { baseRateOf } from "@/lib/base-rate";
import { callTargetOf, dayIsOver } from "@/lib/calls";
import { mediumDate } from "@/lib/format";
import { CardDetail } from "@/components/CardView";
import { DayView } from "@/components/DayView";
import { YourCall, type YourCallProps } from "@/components/YourCall";
import type { Brief, Card } from "@/lib/types";

/* A call starts at the first close after it is recorded, whatever day its card is of. On a day that is over the form says so first. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeAll(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
afterAll(() => vi.unstubAllEnvs());

const DAY = "2024-10-11";
const stored = (date: string) => fixtures.briefs.find((b) => b.date === date) as unknown as Brief;
const cardOn = (date: string, id: string) => stored(date).data_pack.cards.find((c) => c.id === id)! as Card;
const textOf = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const ASK = "Before reading why: where does it go from here?";
/** The same question where nothing is written on why. */
const ASK_UNWRITTEN = "Before you read on: where does it go from here?";

describe("when a day is over for a call", () => {
  const session = stored(DAY).data_pack.session!, next = Date.parse("2024-10-14T16:00:00-04:00");
  it("a newer stored day, or its next close passed by the request's time", () => {
    expect(session.next_close).toBe("2024-10-14T16:00:00-04:00");
    expect(dayIsOver("2024-10-14", session, next - 1)).toBe(true);
    expect(dayIsOver(null, session, next - 1)).toBe(false);
    expect(dayIsOver(null, session, next)).toBe(true);
  });
  it("without a session, or without a clock (the synthetic copy), only a newer day counts", () => {
    for (const s of [null, undefined, {}, { next_close: "not a time" }]) {
      expect(dayIsOver(null, s, next)).toBe(false);
      expect(dayIsOver("2024-10-14", s, next)).toBe(true);
    }
    expect(dayIsOver(null, session, null)).toBe(false);
  });
});

describe("the form on a day that is over", () => {
  const card = cardOn(DAY, "size-intc"), target = callTargetOf(card.check, card.lead.subject);
  const base = baseRateOf(card.similar_trigger, card.ticker, { context: false, instruments: target.instruments });
  const props: YourCallProps = { date: DAY, cardId: "size-intc", target, benchmarks: ["SPY"], enabled: true, base };
  const draw = (p: Partial<YourCallProps>) => textOf(renderToStaticMarkup(<YourCall {...props} {...p} />));

  it("says that a call recorded now is about now, and gives no figure that answers another call", () => {
    const over = draw({ over: true });
    expect(over).toContain("This day is over. A call recorded now starts at the next market close, so it is about INTC from now, not from Oct 11, 2024.");
    expect(over).toContain("INTC from now ");
    for (const gone of [ASK, "from here", "cases like this"]) expect(over).not.toContain(gone);
    // The same form while the day is not over: the question, and what followed days like it.
    const open = draw({});
    expect(open).toContain(ASK);
    expect(open).toContain("INTC from here ");
    expect(open).toMatch(/After 5 trading days, higher in \d+ of \d+ cases like this/);
    expect(open).not.toContain("This day is over");
  });

  it("names the one a pair's call is on, and both where the reader chooses between two", () => {
    expect(draw({ over: true, target: callTargetOf("broken_pair", "SPY|TLT"), base: null })).toContain("so it is about SPY from now, not from Oct 11, 2024.");
    expect(draw({ over: true, target: callTargetOf("fear_gauge", "VIX"), base: null })).toContain("so it is about VIX or SPY from now, not from Oct 11, 2024.");
  });

  it("where nothing can be recorded, says only that the day is over", () => {
    for (const off of [{ enabled: false }, { readerOnly: true }]) {
      const html = draw({ over: true, ...off });
      expect(html).toContain("This day is over.");
      expect(html).not.toContain("A call recorded now");
      expect(html).not.toContain(ASK);
      expect(html).not.toContain("cases like this");
    }
  });
});

describe("the bar on a day that is over", () => {
  const card = cardOn(DAY, "size-intc");
  const call: YourCallProps = { date: DAY, cardId: "size-intc", target: { instruments: ["INTC"] }, benchmarks: [], enabled: true };
  const draw = (over: boolean) => renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date={DAY} call={{ ...call, over }} />);
  it("offers the rest of the card alone, under a line that asks why it moved, though a call can be recorded", () => {
    const over = draw(true), open = draw(false);
    expect(over).toContain('data-bar="decide"');
    expect(over).toContain('data-testid="why-lead">Decide why you think it moved, then show the rest.</p>');
    expect(over).not.toContain("Record your call to see");
    expect(over).toContain(">Record my call</button>");
    expect(open).toContain('data-bar="record"');
    expect(open).not.toContain("why-lead");
  });
});

describe("the day page tells its cards whether the day is over", () => {
  const page = async (date: string, card: string) =>
    textOf(renderToStaticMarkup(await DayView({ brief: { ...stored(date), written: null } as never, sp: { card }, at: `/days/${date}` })));
  it("every stored day but the newest is over", async () => {
    const newest = fixtures.briefs.map((b) => b.date).sort().at(-1)!;
    for (const { date } of fixtures.briefs) {
      const text = await page(date, stored(date).data_pack.cards[0]!.id!);
      expect(text.includes("This day is over."), mediumDate(date)).toBe(date !== newest);
      expect(text.includes(ASK_UNWRITTEN), mediumDate(date)).toBe(date === newest);
      expect(text).not.toContain(ASK);
      expect(text).toContain(`Decide ${date === newest ? "what you think happens next" : "why you think it moved"}, then show the rest.`);
    }
  });
});
