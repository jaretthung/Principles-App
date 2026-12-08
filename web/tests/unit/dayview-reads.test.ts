import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fixtures from "@/fixtures/briefs.json";
import type { Brief } from "@/lib/types";
import { cardId } from "@/lib/describe";

// The day view reads the industries board's tickers only for a panel whose fund names link to it (Sectors, the day
// at a glance): a plain day view, a card, an event or any other panel makes no board read.
const tickers = vi.fn(async (): Promise<ReadonlySet<string>> => new Set(["XLK"]));
vi.mock("@/lib/boards-read", async (orig) => ({ ...(await orig<typeof import("@/lib/boards-read")>()), industryTickers: () => tickers() }));

const { DayView } = await import("@/components/DayView");
const brief = fixtures.briefs[0] as unknown as Brief;
const at = `/days/${brief.date}`;

describe("the day view's industries board read", () => {
  beforeEach(() => {
    vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
    tickers.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("none for the day itself, a card, or a panel without fund names", async () => {
    const card = cardId(brief.data_pack.cards[0]!);
    for (const sp of [{}, { ref: "drivers" }, { ref: "checks" }, { ref: "nonsense" }, { card }, { card, ref: "sectors" }]) {
      await DayView({ brief, sp, at });
      expect(tickers, JSON.stringify(sp)).not.toHaveBeenCalled();
    }
  });

  it("one for the Sectors panel and one for the day at a glance", async () => {
    for (const ref of ["sectors", "glance"]) {
      tickers.mockClear();
      await DayView({ brief, sp: { ref }, at });
      expect(tickers, ref).toHaveBeenCalledTimes(1);
    }
  });
});
