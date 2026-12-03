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
vi.mock("@/lib/briefs", () => ({ listBriefs: async () => [] }));
vi.mock("@/components/PanelLinks", () => ({ PanelLinks: () => null })); // a client hook with no router here

const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
async function industries(state: unknown) {
  read.industries = state;
  const { default: Page } = await import("@/app/industries/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
}
async function principles(noMatch: boolean) {
  read.library = { state: "ok", value: { versions: lib.library_versions, board: null, noMatch } };
  const { default: Page } = await import("@/app/principles/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
}
const line = (html: string, id: string) => text(html.match(new RegExp(`<p[^>]*data-testid="${id}"[^>]*>(.*?)</p>`, "s"))?.[1] ?? "");

describe("no board matches the newest briefs", () => {
  it("industries: no-match says so; a failed read says the board isn't available", async () => {
    const none = await industries({ state: "no-match" });
    expect(line(none, "industries-no-match")).toBe("No board matches the last 10 days’ briefs.");
    expect(none).not.toContain('data-testid="industries-unavailable"');
    const failed = await industries({ state: "unavailable" });
    expect(line(failed, "industries-unavailable")).toBe("Tonight’s board isn’t available.");
    expect(failed).not.toContain('data-testid="industries-no-match"');
  });

  it("principles: the histories show under a line that says which", async () => {
    expect(line(await principles(true), "library-no-board"))
      .toBe("No board matches the last 10 days’ briefs, so only each principle’s history is shown.");
    expect(line(await principles(false), "library-no-board"))
      .toBe("Tonight’s board isn’t available, so only each principle’s history is shown.");
  });
});
