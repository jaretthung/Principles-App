import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import real from "@/fixtures/pack-2026-11-24.real.json";
import type { Brief, Chance, DataPack } from "@/lib/types";
import { ChancePanel } from "@/components/ChancePanel";
import { referenceSections } from "@/components/Context";
import { DayView } from "@/components/DayView";
import { textOf } from "./text";

/* A day's first line counts flags: the page says what was counted, what a flag is, and calls the cards by that name.
   "Events" are releases and results, never the moves on the cards. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeAll(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
afterAll(() => vi.unstubAllEnvs());

const days = fixtures.briefs as unknown as Brief[];
const draw = async (brief: Brief, over: Partial<Chance> = {}) => {
  const data_pack = { ...brief.data_pack, chance: { ...brief.data_pack.chance, ...over } } as DataPack;
  return renderToStaticMarkup(await DayView({ brief: { ...brief, data_pack, written: undefined } as Brief, sp: {}, at: `/days/${brief.date}` }));
};
const part = (html: string, id: string, tag = "p") => textOf(new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)</${tag}>`).exec(html)![1]!).trim();
const chanceOf = (day: string) => days.find((b) => b.date === day)!.data_pack.chance;

describe("what was counted", () => {
  it("the line under the date says how many tests the flags come from", async () => {
    const day = days.find((b) => b.date === "2024-10-11")!;
    expect(part(await draw(day), "head-chance")).toBe("14 flags in 517 tests for anything unusual, about 5 expected by chance");
    expect(part(await draw(day, { flags: 1, tests: 1517, expected: 0.2 }), "head-chance"))
      .toBe("1 flag in 1,517 tests for anything unusual, fewer than 1 expected by chance");
  });

  it("where that line leads, a flag is explained before anything is counted", () => {
    const html = renderToStaticMarkup(<ChancePanel chance={chanceOf("2024-10-11")} hasCards />);
    expect(part(html, "flag-meaning"))
      .toBe("A flag marks a reading, such as a price move, a run of days or the shares traded, that was far from its usual and also among the rarest in its own past.");
    expect(html).toMatch(/data-testid="flag-meaning">A <button[^>]*data-term-id="flag"/);
    expect(html.indexOf("flag-meaning")).toBeGreaterThan(html.indexOf("Against chance</h2>"));
    expect(html.indexOf("flag-meaning")).toBeLessThan(html.indexOf("517 tests"));
  });

  it("the cards are the day’s flags on a busy or unusual day, and keep their own words on a quiet one", async () => {
    for (const day of days) {
      const html = await draw(day);
      const title = textOf(/<h2 id="cards-title"[^>]*>(.*?)<\/h2>/.exec(html)![1]!);
      expect(title, day.date).toBe(day.data_pack.chance.verdict === "quiet" ? "This day’s rarest moves, within chance" : "The day’s flags, rarest first");
      expect(textOf(html), day.date).not.toMatch(/flagged events/i);
    }
  });

  it("the row of sections names the events panel by its own title", async () => {
    // A day with releases: the sample days of briefs.json have none, so their row holds no such link.
    const day = { ...days[0]!, date: real.date, data_pack: real as unknown as DataPack } as Brief;
    const nav = /<nav class="section-nav"[\s\S]*?<\/nav>/.exec(await draw(day))![0];
    const link = /<a[^>]*href="\/days\/2026-11-24\?ref=events"[^>]*>([\s\S]*?)<\/a>/.exec(nav)![1]!;
    expect(textOf(link)).toBe("Events and reactions");
    expect(textOf(nav)).not.toMatch(/Events(?! on | and )/);
    expect(referenceSections(day.data_pack, day.date, new Set()).find((s) => s.id === "events")!.title).toBe("Events and reactions");
  });

  it("“How the checks work” sends a reader to the fold by the words on it, and to where it stands", () => {
    const { data_pack, date } = days.find((b) => b.date === "2024-10-11")!;
    const checks = textOf(renderToStaticMarkup(<>{referenceSections(data_pack, date, new Set()).find((s) => s.id === "checks")!.body}</>)).replace(/\s+/g, " ");
    expect(checks).toContain("This day’s flags for each check are at the foot of the page, under “See all 517 tests, and the count by check”.");
    expect(checks).not.toContain("top of the page");
    const panel = renderToStaticMarkup(<ChancePanel chance={data_pack.chance} hasCards />);
    expect(textOf(/<summary>(.*?)<\/summary>/.exec(panel)![1]!)).toBe("See all 517 tests, and the count by check");
  });
});
