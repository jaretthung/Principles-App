import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import lib from "@/fixtures/library.json";
import { withoutPopovers } from "./text";

// When the board read worked and no board matches the newest briefs, each page says so, and not that no board
// exists or that the read failed: the two lines differ (lib/boards-read.ts, "no-match" and "unavailable").

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ industries: null as unknown, library: null as unknown }));
vi.mock("@/lib/boards-read", () => ({
  BRIEF_DAYS: 10,
  readIndustries: async () => read.industries,
  readLibrary: async () => read.library,
}));
vi.mock("@/lib/briefs", () => ({ listBriefDates: async () => [], briefCardRefs: async () => [] }));
vi.mock("@/components/PanelLinks", () => ({ PanelLinks: () => null })); // a client hook with no router here

const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
async function industries(state: unknown) {
  read.industries = state;
  const { default: Page } = await import("@/app/industries/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
}
async function principles(noBoard: "no-days" | "no-match" | null) {
  read.library = { state: "ok", value: { versions: lib.library_versions, board: null, noBoard } };
  const { default: Page } = await import("@/app/principles/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
}
const line = (html: string, id: string) => text(html.match(new RegExp(`<p[^>]*data-testid="${id}"[^>]*>(.*?)</p>`, "s"))?.[1] ?? "");

describe("no board matches the newest briefs", () => {
  it("industries: no days, days but no match, and a failed read each say their own line", async () => {
    const empty = await industries({ state: "no-days" });
    expect(line(empty, "industries-no-days")).toBe("No days are stored yet.");
    expect(empty).not.toMatch(/data-testid="industries-(no-match|unavailable)"/);
    const none = await industries({ state: "no-match" });
    expect(none).not.toContain('data-testid="industries-no-days"');
    expect(line(none, "industries-no-match")).toBe("There is no up-to-date board for any of the last 10 days.");
    expect(none).not.toContain('data-testid="industries-unavailable"');
    const failed = await industries({ state: "unavailable" });
    expect(line(failed, "industries-unavailable")).toBe("Tonight’s board isn’t available.");
    expect(failed).not.toMatch(/data-testid="industries-no-(match|days)"/);
  });

  it("principles: the histories show under a line that says which", async () => {
    expect(line(await principles("no-days"), "library-no-board"))
      .toBe("No days are stored yet, so only each principle’s history is shown.");
    expect(line(await principles("no-match"), "library-no-board"))
      .toBe("There is no up-to-date board for any of the last 10 days, so only each principle’s history is shown.");
    expect(line(await principles(null), "library-no-board"))
      .toBe("Tonight’s board isn’t available, so only each principle’s history is shown.");
  });

  it("principles with no history either: no days or no match is said as such, only a failed read is unavailable", async () => {
    const page = async (state: unknown) => {
      read.library = state;
      const { default: Page } = await import("@/app/principles/page");
      return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    };
    const empty = await page({ state: "no-days" });
    expect(line(empty, "library-empty")).toBe("No days are stored yet.");
    expect(empty).not.toContain('data-testid="library-unavailable"');
    const none = await page({ state: "no-match" });
    expect(line(none, "library-empty")).toBe("There is no up-to-date board for any of the last 10 days.");
    expect(none).not.toContain('data-testid="library-unavailable"');
    const failed = await page({ state: "unavailable" });
    expect(line(failed, "library-unavailable")).toBe("The principles library isn’t available right now.");
    expect(failed).not.toContain('data-testid="library-empty"');
  });
});
