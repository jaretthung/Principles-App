import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import causes from "@/fixtures/rendered-briefs-causes.json";
import type { Brief } from "@/lib/types";
import type { Rendered, WrittenRow } from "@/lib/written";
import { DayView } from "@/components/DayView";

/* The line at the top of a day says who wrote its brief: a reader weighs the "why" below by it. */

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
beforeAll(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
afterAll(() => vi.unstubAllEnvs());

const MODEL = "Written brief, checked against the numbers";
const CODE = '<a href="#brief">Brief written by code, without the model</a>';

const rowOf = (file: unknown, date: string) => structuredClone((file as { briefs: WrittenRow[] }).briefs.find((b) => b.date === date)!);
/** The day's page with this written brief: the status line's markup, and the page. */
async function top(row: WrittenRow, pack: Partial<Brief> = {}) {
  const stored = fixtures.briefs.find((b) => b.date === row.date) as unknown as Brief;
  const html = renderToStaticMarkup(await DayView({ brief: { ...stored, ...pack, written: row }, sp: {}, at: `/days/${row.date}` }));
  return { html, line: /<span data-testid="brief-status">(.*?)<\/span>/.exec(html)?.[1] };
}

describe("who wrote the brief, at the top of the day", () => {
  it("a brief code wrote in the model's place says so, and leads to the reason", async () => {
    const row = rowOf(rendered, "2024-12-03");
    expect([row.rendered!.written_by, row.rendered!.fallback_reason]).toEqual(["code", "guard"]);
    const { html, line } = await top(row);
    expect(line).toBe(CODE);
    expect(html).not.toContain(MODEL);
    // The link's place is the story's own section, and the reason is the first thing in it.
    expect(html).toMatch(/<section class="brief" id="brief"[^>]*><p class="brief__by-code" data-testid="written-by-code">Written by code, without the model, because /);
  });

  it.each(["incomplete", "guard", "failed", "unreachable", "a reason added later"])("whatever the stored reason (%s)", async (reason) => {
    const row = rowOf(rendered, "2024-12-03");
    (row.rendered as Rendered).fallback_reason = reason;
    expect((await top(row)).line).toBe(CODE);
  });

  it.each(["2024-10-11", "2024-07-16", "2024-05-07", "2023-12-19"])("a brief the model wrote keeps its line, to the character (%s)", async (date) => {
    const row = rowOf(rendered, date);
    expect(row.rendered!.written_by).toBe("model");
    expect((await top(row)).line).toBe(MODEL);
  });

  it("a day code writes by design, with no reason stored, keeps its line too", async () => {
    const row = rowOf(causes, "2024-09-24");
    expect([row.rendered!.written_by, row.rendered!.fallback_reason ?? null]).toEqual(["code", null]);
    // The fixture list has no such day: any stored pack with its cards taken out, and the row's own hash.
    const some = fixtures.briefs[0] as unknown as Brief;
    const { html, line } = await top(row, { ...some, date: row.date, pack_hash: row.rendered!.pack_hash, data_pack: { ...some.data_pack, cards: [] } });
    expect(html).toContain('id="brief-headline"');
    expect(line).toBe(MODEL);
  });
});
