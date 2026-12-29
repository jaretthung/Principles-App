import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import type { Card, DataPack } from "@/lib/types";
import { CardDetail } from "@/components/CardView";
import type { YourCallProps } from "@/components/YourCall";

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));

const DAY = "2024-10-11";
const pack = { ...(fixtures.briefs.find((b) => b.date === DAY)!.data_pack as unknown as DataPack), date: DAY };
const card = pack.cards.find((c) => c.id === "size-acn")! as Card;
const LEAD = "Decide what you think happens next, then show the explanation.";
const CALL = { date: DAY, cardId: "size-acn", benchmarks: [], enabled: false };
const draw = (call?: YourCallProps) =>
  renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date={DAY} pack={pack} call={call} />);
/** The order of the card's parts, and the bar's own words. */
const order = (html: string) => ["card-history", "your-call", "why-lead", "why-bar", "card-why"]
  .map((t) => [t, html.indexOf(`data-testid="${t}"`)] as const).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([t]) => t);
const bar = (html: string) => /data-testid="why-bar">(.*?)<\/div>/.exec(html)![1]!.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("the sentence that asks the reader to decide, and the pinned bar", () => {
  it("the sentence stands in the card, before the bar, and the bar holds the button alone", () => {
    const html = draw({ ...CALL, target: { instruments: ["ACN"] } });
    expect(order(html)).toEqual(["card-history", "your-call", "why-lead", "why-bar", "card-why"]);
    expect(html).toContain(`data-testid="why-lead">${LEAD}</p>`);
    expect(bar(html)).toBe("|Show the explanation|");
  });

  it("a card with nothing to make a call on says so, and the sentence follows it", () => {
    const html = draw({ ...CALL, target: { instruments: [] } });
    expect(html).toContain("This card has no single fund or stock to make a call on.");
    expect(order(html)).toEqual(["card-history", "your-call", "why-lead", "why-bar", "card-why"]);
  });

  it("without the call part, it follows what usually comes next", () => {
    expect(order(draw())).toEqual(["card-history", "why-lead", "why-bar", "card-why"]);
  });

  it("a reader who can record a call has both ways forward in the bar, and no sentence", () => {
    const html = draw({ ...CALL, enabled: true, target: { instruments: ["ACN"] } });
    expect(html).not.toContain("why-lead");
    expect(bar(html)).toBe("|Record your call to see why|Show the explanation|");
  });
});
