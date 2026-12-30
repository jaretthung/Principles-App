import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import type { Brief, CheckResult } from "@/lib/types";
import { DayView } from "@/components/DayView";
import { cardId, describe as sentenceOf } from "@/lib/describe";

/* A stored day is read long after it is over: its page says which day it is, and never calls it today. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeEach(() => vi.stubEnv("MCA_DATA_SOURCE", "fixtures"));
afterEach(() => vi.unstubAllEnvs());

const DAY = "2024-05-07";
const brief = fixtures.briefs.find((b) => b.date === DAY) as unknown as Brief;
const page = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await DayView({ brief, sp, at: `/days/${DAY}` }));

describe("a past day", () => {
  it("names its day over the markets", async () => {
    expect(await page()).toContain(">Markets on May 7</h2>");
  });

  it("says its day in every panel, which on a phone covers the page's own heading", async () => {
    for (const sp of [{ card: cardId(brief.data_pack.cards[0]!) }, { ref: "sectors" }] as Record<string, string>[]) {
      expect(await page(sp), JSON.stringify(sp)).toContain('data-testid="panel-day">May 7, 2024</span>');
    }
  });

  it("marks its own path among the past cases by its date", async () => {
    const card = brief.data_pack.cards.find((c) => c.past_cases?.items.length)!;
    const html = await page({ card: cardId(card) });
    expect(html).toContain("past days of CPER’s own with a move like the one on May 7, 2024.");
    expect(html).toContain("May 7, 2024, this card’s day</span>");
  });
});

describe("a volume card without its 20-day average", () => {
  const volume = (ratio_to_20d: unknown) => ({ check: "volume", subject: "KTOS", detail: { ratio_to_20d } }) as unknown as CheckResult;
  it("says in words that the figure is not there", () => {
    for (const missing of [null, undefined, Number.NaN]) {
      expect(sentenceOf(volume(missing), "Kratos")).toBe("How Kratos’s trading volume compared with its 20-day average is not in this day’s data.");
    }
  });
  it("with the figure, says it as before", () => {
    expect(sentenceOf(volume(3.24), "Kratos")).toBe("Kratos traded 3.2× its 20-day average volume.");
  });
});
