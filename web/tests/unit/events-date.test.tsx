import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { EventsBand } from "@/components/EventsBand";
import type { EventExplainer, EventExplainers } from "@/lib/types";

/**
 * The list "Events on Nov 24" holds what that session reacted to, so it holds results of the evening before too. Read as
 * "after the close" alone they pass for this evening's, and a reader puts them after the move they came before.
 */
const read = (f: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8"));
const find = (o: unknown): EventExplainers | null => {
  if (!o || typeof o !== "object") return null;
  const own = (o as { event_explainers?: EventExplainers }).event_explainers;
  if (own?.items) return own;
  for (const v of Object.values(o)) { const at = find(v); if (at) return at; }
  return null;
};
const DATE = "2026-11-24";
const REAL = find(read("pack-2026-11-24.real.json"))!;
const MADE_UP = find(read("event-explainers.json"))!;

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
/** Each row's words for when, by the event's id. */
const whens = (section: EventExplainers, date: string) => {
  const html = renderToStaticMarkup(<EventsBand section={section} date={date} />);
  return Object.fromEntries(html.split('data-event="').slice(1).map((row) =>
    [row.slice(0, row.indexOf('"')), text(/class="event-row__when">(.*?)<\/span>/s.exec(row)![1]!)]));
};
const one = (over: Partial<EventExplainer>, date = DATE) => {
  const base = REAL.items.find((e) => e.id === "earnings-hpe-2026-11-23")!;
  return whens({ ...REAL, items: [{ ...base, ...over }] }, date)[over.id ?? base.id];
};

describe("the events list says the day of what came out before it", () => {
  it("dates the three results of the evening before, and nothing of the day's own", () => {
    expect(whens(REAL, DATE)).toEqual({
      "industrial-production-2026-11-24": "· 9:15 a.m. ET",
      "earnings-adi-2026-11-24": "· before the open",
      "earnings-mdt-2026-11-24": "· before the open",
      "earnings-hpe-2026-11-23": "· after the close on Nov 23",
      "earnings-a-2026-11-23": "· after the close on Nov 23",
      "earnings-dltr-2026-11-24": "· before the open",
      "earnings-bby-2026-11-24": "· before the open",
      "earnings-j-2026-11-23": "· after the close on Nov 23",
      "earnings-sjm-2026-11-24": "· before the open",
      "earnings-dell-2026-11-24": "· after the close, reacts next trading day",
      "earnings-adsk-2026-11-24": "· after the close, reacts next trading day",
    });
  });

  it("gives the year when it is another than the page's", () => {
    expect(one({ date: "2025-12-31" }, "2026-01-02")).toBe("· after the close on Dec 31, 2025");
  });

  it("dates a clock time as well, as of a release on a day without trading", () => {
    expect(one({ date: "2026-11-21", when: "9:15 a.m. ET" })).toBe("· 9:15 a.m. ET on Nov 21");
  });

  it("without a stored time says the day, and that the time is not given", () => {
    for (const when of [null, undefined, ""]) expect(one({ when })).toBe("· Nov 23, time not given");
    expect(one({ when: null, date: DATE })).toBe("· time not given");
  });

  it("without a date that can be read says no more than the stored words", () => {
    for (const date of [null, undefined, "", "Nov 23"]) expect(one({ date })).toBe("· after the close");
  });

  it("a day later than the page's stays unsaid: the made-up sample's events are dated years after its page", () => {
    const days = MADE_UP.items.map((e) => e.date);
    expect(days.length).toBeGreaterThan(0);
    expect(days.every((d) => d! > "2023-12-19")).toBe(true);
    for (const said of Object.values(whens(MADE_UP, "2023-12-19"))) expect(said).not.toMatch(/ on |\d{4}/);
  });
});
