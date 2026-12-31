import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import { CardTile } from "@/components/CardView";
import { LastCard } from "@/components/LastCard";
import { afterCards } from "@/lib/day-events";
import { cardId } from "@/lib/describe";
import type { Card, EventExplainers } from "@/lib/types";
import { checkWritten, noCause, type WrittenRow } from "@/lib/written";

/* What comes after a day's last card. When the line shows, and where its link lands, is the browser's
   (tests/e2e/practise-again.spec.ts, calls-live.spec.ts). */

const briefs = (rendered as unknown as { briefs: WrittenRow[] }).briefs;
const written = (date: string) => {
  const b = fixtures.briefs.find((x) => x.date === date)! as unknown as { data_pack: { cards: Card[] }; pack_hash?: string };
  return { cards: b.data_pack.cards, w: checkWritten(briefs.find((x) => x.date === date)!, date, b.data_pack.cards.map(cardId), b.pack_hash) };
};
const events = { items: [{ id: "cpi-2026-02-25" }] } as unknown as EventExplainers, none = { items: [] } as unknown as EventExplainers;

describe("where the last card leads", () => {
  it("to the day's cause where the model wrote one, whatever its releases", () => {
    const { w } = written("2023-12-19");
    for (const e of [events, none, null]) expect(afterCards(w, e)).toEqual({ id: "day-cause-title", text: "What drove the day" });
  });

  it("to the releases where code wrote the day, or no brief is shown; nowhere where there are none", () => {
    for (const w of [written("2024-12-03").w, { state: "none" as const }, { state: "withheld" as const, reasons: [] }]) {
      expect(afterCards(w, events)).toEqual({ id: "events", text: "This day’s releases" });
      for (const e of [none, null]) expect(afterCards(w, e)).toBeNull();
    }
  });

  it("the server never says that every card is open: only the reader's own browser knows", () => {
    expect(renderToStaticMarkup(<LastCard date="2023-12-19" cards={[]} at="/days/2023-12-19" to={{ id: "events", text: "x" }} />)).toBe("");
  });
});

it("a day written by code: its tiles leave out the sentence the story says once; the model's keep their cause line", () => {
  const tiles = (date: string) => {
    const { cards, w } = written(date);
    if (w.state !== "shown") throw new Error(`${date}: ${w.state}`);
    return cards.map((c, i) => renderToStaticMarkup(
      <CardTile card={c} rank={i + 1} status="validated" date={date} written={{ card: w.byCard.get(cardId(c))!, sources: w.brief.sources, none: noCause(w.brief) }} />));
  };
  expect(tiles("2024-12-03").length).toBeGreaterThan(0);
  for (const t of tiles("2024-12-03")) expect(t).not.toMatch(/written by code|data-testid="cause-line"/);
  for (const t of tiles("2023-12-19")) expect(t).toContain('data-testid="cause-line"');
});
