import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BriefStatus, BriefSummary } from "@/lib/types";

/* What the list of days tells a screen reader about each day's brief. No fixture day is stored with a status but the
   plainest, so the rows here are made: their shape is the live read's (tests/unit/sign-in.test.tsx pins it). */

const row = (date: string, status: BriefStatus, byCode: BriefSummary["byCode"]): BriefSummary =>
  ({ date, status, byCode, verdict: "quiet", flags: 2, expected: 5, tests: 100, spy: null });
vi.mock("@/lib/briefs", async (orig) => ({
  ...(await orig<typeof import("@/lib/briefs")>()),
  listBriefs: async () => [
    row("2024-12-06", "validated", "in_place"), row("2024-12-05", "validated", "by_design"), row("2024-12-04", "validated", null),
    row("2024-12-03", "rejected", "in_place"), row("2024-12-02", "stats_only", null),
  ],
}));

it("a day whose brief code wrote is not called an explanation that was checked", async () => {
  vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
  const { default: DaysPage } = await import("@/app/days/page");
  const html = renderToStaticMarkup(await DaysPage({ searchParams: Promise.resolve({}) }));
  const heard = html.split('data-testid="day-row"').slice(1).map((r) => /<\/a><span class="visually-hidden">, (.*?)<\/span>/.exec(r)?.[1] ?? null);
  expect(heard).toEqual([
    "Brief written by code, without the model",
    "Written brief, checked against the numbers",
    "Explanation checked against the numbers",
    "Explanation held back: it failed the number check",
    null,
  ]);
});
