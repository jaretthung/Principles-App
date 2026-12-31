import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import type { Card } from "@/lib/types";
import { candidatesOf } from "@/lib/summary";
import { noCause, type Rendered } from "@/lib/written";
import { CardDetail } from "@/components/CardView";
import { compareLine } from "@/components/NameCause";
import { againLine } from "@/components/PractiseAgain";
import type { YourCallProps } from "@/components/YourCall";

/* "Why do you think it moved?": asked where the answer has something to set it beside: a cause the model
   looked for, or what else a brief written by code lists for the day. What the reader types, and
   what becomes of it, is the browser's (tests/e2e/name-cause.spec.ts). */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));

const ASK = "Why do you think it moved?", OPENS = "Recording a call also shows the explanation.";
const cardsOf = (date: string) => fixtures.briefs.find((b) => b.date === date)!.data_pack.cards as unknown as Card[];
const cardOn = (date: string, id: string) => cardsOf(date).find((c) => c.id === id)!;
function draw(date: string, id: string, over: Partial<YourCallProps> | null = {}, write = true) {
  const brief = (rendered as unknown as { briefs: { date: string; rendered: Rendered }[] }).briefs.find((b) => b.date === date)!.rendered;
  const written = write ? { card: brief.cards.find((c) => c.id === id)!, sources: brief.sources, none: noCause(brief) } : undefined;
  const call = over && { date, cardId: id, target: { instruments: ["ACN"] }, benchmarks: [], enabled: true, ...over };
  return renderToStaticMarkup(<CardDetail card={cardOn(date, id)} rank={1} status={write ? "validated" : "stats_only"} written={written} date={date} call={call ?? undefined} />);
}
const barOf = (html: string) => /data-testid="why-bar">(.*?)<\/div>/.exec(html)![1]!.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const fold = (html: string) => /<details class="fold" data-testid="call-fold"([^>]*)>(.*?)<\/form><\/details>/s.exec(html);

describe("the question before the call", () => {
  it("stands on a card the model wrote, before the call, with the bar's way to it, whoever reads and whether the day is over or not", () => {
    for (const over of [{}, { over: true }, { enabled: false }, { readerOnly: true }, { target: { instruments: [] } }, null]) {
      const html = draw("2024-10-11", "size-acn", over);
      expect(html.split(ASK)).toHaveLength(2);
      expect(html).toContain("Optional. Not sent or saved.");
      expect(barOf(html)).toBe("|Name the cause first|Show the explanation|");
      expect(html).not.toContain("why-lead");
      expect(html).not.toContain("Record your call to see");
      expect(html).not.toContain("where does it go from here?");
      if (over) expect(html.indexOf(ASK)).toBeLessThan(html.indexOf('data-testid="your-call"'));
    }
  });

  // 2024-12-03 is written by code; of its four cards one lists anything else for the day.
  it("where code wrote the brief it stands on the card that lists what else happened, and no word there promises an explanation", () => {
    const listed = cardsOf("2024-12-03").filter((c) => candidatesOf(c)?.items.length).map((c) => c.id);
    expect(listed).toEqual(["streak-jnj-200d"]);
    for (const c of cardsOf("2024-12-03")) expect(draw("2024-12-03", c.id!).includes(ASK), c.id).toBe(listed.includes(c.id));
    const html = draw("2024-12-03", "streak-jnj-200d");
    expect(barOf(html)).toBe("|Name the cause first|Show the rest|");
    expect(html).toContain("Recording a call also shows the rest of this card.");
    expect(html).not.toMatch(/the explanation|Before reading why/);
    expect(html).toContain("No cause is given: this brief was written by code.");
    expect(html).toContain("Hides the rest of this card again.");
  });

  it("is not asked where code wrote the brief and lists nothing else, or where nothing is written: those cards keep their bar and their words", () => {
    const code = draw("2024-12-03", "volume-ktos"), unwritten = draw("2024-10-11", "size-acn", {}, false);
    for (const html of [code, unwritten]) {
      expect(html).not.toContain(ASK);
      expect(html).not.toContain(OPENS);
      // Nothing is written on why, so the question does not speak of reading it.
      expect(html).toContain("Before you read on: where does it go from here?");
    }
    expect(barOf(code)).toBe("|Record your call to see more|Show the rest|");
    expect(barOf(unwritten)).toBe("|Record your call to see more|Show the rest|");
  });

  it("the box can be in no request: it has no name and stands outside every form", () => {
    const html = draw("2024-10-11", "size-acn");
    const box = /<textarea[^>]*>/.exec(html)![0];
    expect(box).not.toMatch(/ name=| form=/);
    expect(box).toMatch(/ autoComplete="off"/i);
    expect(box).toMatch(/ maxLength="500"/i);
    expect(html.slice(0, html.indexOf(box))).not.toContain("<form");
  });
});

describe("the call on a card that asks", () => {
  it("says what recording does, only to a reader who can record", () => {
    expect(draw("2024-10-11", "size-acn")).toContain(OPENS);
    for (const off of [{ enabled: false }, { readerOnly: true }, { enabled: false, over: true }]) expect(draw("2024-10-11", "size-acn", off)).not.toContain(OPENS);
  });

  it("on a day that is over is folded shut, its line and the practice switch above the fold, what recording does inside it", () => {
    const html = draw("2024-10-11", "size-acn", { over: true }), [, open, inside] = fold(html)!;
    expect(open).not.toContain("open");
    expect(inside).toContain("<summary>Make a call from now</summary>");
    expect(inside).toContain(OPENS);
    expect(inside).toContain("Record my call");
    for (const above of ["This day is over.", "data-practice-switch"]) {
      expect(inside).not.toContain(above);
      expect(html).toContain(above);
    }
    expect(fold(draw("2024-10-11", "size-acn", { over: true, enabled: false }))).not.toBeNull();
    expect(fold(draw("2024-10-11", "size-acn"))).toBeNull();
  });
});

describe("how to use the reader's words", () => {
  it("beside the cause, or where none was found beside what else is listed, and never judged", () => {
    expect(compareLine(true, true)).toBe("Compare it with the cause below. The page does not judge it.");
    expect(compareLine(true, false)).toBe(compareLine(true, true));
    expect(compareLine(false, true)).toBe("No cause was found to compare it with. Set it beside what else happened that day. The page does not judge it.");
    expect(compareLine(false, false)).toBe("No cause was found to compare it with. The page does not judge it.");
    // Code wrote the brief: nothing was found wanting, so it does not say that nothing was found.
    expect(compareLine("none given", true)).toBe("There is no cause here to compare it with. Set it beside what else happened that day. The page does not judge it.");
  });
});

describe("the way back", () => {
  it("ends the card, and says before the press what it does and what it leaves", () => {
    const line = (html: string) => /Practise this card again<\/button><p[^>]*>([^<]*)<\/p><\/div>(?:<\/div>)+<\/article>/.exec(html)?.[1];
    expect(line(draw("2024-10-11", "size-acn"))).toBe("Hides this explanation again. Calls you recorded stay.");
    expect(line(draw("2024-10-11", "size-acn", { readerOnly: true }))).toBe("Hides this explanation again.");
    expect(line(draw("2024-12-03", "volume-ktos", null))).toBe("Hides the rest of this card again.");
    expect(againLine({ noCause: false, words: true, records: true, story: true }))
      .toBe("Hides this explanation again and clears what you wrote. Calls you recorded stay. The day’s story stays open, and it may name the cause.");
  });
});
