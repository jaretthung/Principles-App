import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import { longDate } from "@/lib/format";

// Industries, Principles and Search need the stored days' dates and nothing else of them: each asks for the dates
// alone, never the list, and says what it always said when they can't be read.
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
const store = vi.hoisted(() => ({ dates: null as Error | null, lists: 0 }));
vi.mock("@/lib/briefs", async (orig) => {
  const own = await orig<typeof import("@/lib/briefs")>();
  return {
    ...own,
    listBriefs: () => { store.lists++; return own.listBriefs(); },
    listBriefDates: async () => { if (store.dates) throw store.dates; return own.listBriefDates(); },
  };
});
const pages = {
  industries: (await import("@/app/industries/page")).default,
  principles: (await import("@/app/principles/page")).default,
  search: (await import("@/app/search/page")).default,
};
const draw = async (name: keyof typeof pages, sp: Record<string, string> = {}) =>
  renderToStaticMarkup(await pages[name]({ searchParams: Promise.resolve(sp) }));
const newest = fixtures.briefs.map((b) => b.date).sort().at(-1)!;

beforeEach(() => {
  vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
  store.dates = null; store.lists = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("the pages that need only the stored days' dates", () => {
  it("link to the days as before, and none reads the list", async () => {
    expect(await draw("industries")).toMatch(new RegExp(`<a[^>]*href="/days/${newest}"[^>]*>${longDate(newest)}`));
    // One of this principle's last five triggers fell on a stored day.
    expect(await draw("principles", { claim: "copper_gold_up_10y_up" })).toContain('href="/days/2024-07-16"');
    const found = await draw("search", { q: "2024" });
    for (const b of fixtures.briefs.filter((x) => x.date.startsWith("2024"))) expect(found, b.date).toContain(`href="/days/${b.date}"`);
    expect(store.lists).toBe(0);
  });

  it("the dates can't be read: Industries and Principles fail with the read's own error, Search says so of the days", async () => {
    store.dates = new Error("Could not load the day list: canceling statement");
    await expect(draw("industries")).rejects.toBe(store.dates);
    await expect(draw("principles")).rejects.toBe(store.dates);
    const found = await draw("search", { q: "oil" });
    expect(found).toContain("Days can’t be searched right now.");
    expect(found).toContain('data-testid="search-group-');
  });
});
