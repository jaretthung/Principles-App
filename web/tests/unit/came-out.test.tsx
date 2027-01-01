import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { referenceSections } from "@/components/Context";
import { CardDetail } from "@/components/CardView";
import type { FactsPack } from "@/lib/card-facts";
import { eventOfCalendar } from "@/lib/day-links";
import { calendarParts, cameOut } from "@/lib/when-moved";
import type { CalendarEvent, DataPack } from "@/lib/types";
import real from "@/fixtures/pack-2026-11-24.real.json";
import { withoutPopovers } from "./text";

/**
 * A card counts the companies whose results came out between the two closes and sends the reader to "Events and
 * reactions" for them. That list said neither which of its rows came out in the stretch nor which came after it, and left
 * out those of the evening before. Both now read one placing (lib/when-moved.ts).
 */
const REAL = real as unknown as DataPack;
const DATE = "2026-11-24";
const eventsOf = (pack: DataPack, date = DATE) => referenceSections(pack, date).find((s) => s.id === "events")!;
const htmlOf = (pack: DataPack) => renderToStaticMarkup(<>{eventsOf(pack).body}</>);
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** Each part's heading and its rows. */
const partsOf = (html: string) => Object.fromEntries([...html.matchAll(/<h3 class="ctx__sub" id="(calendar-\d)">(.*?)<\/h3><ul class="plain-list events" aria-labelledby="\1">(.*?)<\/ul>/g)]
  .map((m) => [text(m[2]!), [...m[3]!.matchAll(/<li>(.*?)<\/li>/g)].map((r) => text(r[1]!))]));
const companies = (pack: DataPack) => Number(/^([\d,]+) compan/.exec(cameOut(pack)!.results!.before)![1]);
const [IN, AFTER, UNTIMED, BEFORE] = ["Between the last close and this one", "After this day’s close", "With no time given, so perhaps outside that stretch", "Before the last close"] as const;
const results = (ticker: string, time: string | null, date = DATE): CalendarEvent =>
  ({ event_key: `EARNINGS:${ticker}`, name: `${ticker} quarterly results`, date: `${date}T00:00:00`, time_et: time, unit: "EPS" });

describe("Events and reactions, set against the two closes", () => {
  it("the real day: what the move could react to, and what came after it", () => {
    const parts = partsOf(htmlOf(REAL));
    expect(Object.keys(parts)).toEqual([IN, AFTER]);
    expect(parts[IN]![0]).toMatch(/^09:15 ET Industrial Production/);
    expect(parts[IN]!.slice(1, 4).every((r) => r.startsWith("After the close on Nov 23 "))).toBe(true);
    expect(parts[IN]!.slice(4).every((r) => r.startsWith("Before the open "))).toBe(true);
    expect(parts[IN]).toHaveLength(9);
    expect(parts[AFTER]).toHaveLength(4);
    expect(parts[AFTER]!.every((r) => r.startsWith("After the close ") && !r.includes("Nov"))).toBe(true);
    for (const t of ["A", "HPE", "J"]) expect(parts[IN]!.join(" "), t).toContain(` ${t} earnings (`);
    for (const t of ["ADSK", "DELL", "HPQ", "WDAY"]) expect(parts[AFTER]!.join(" "), t).toContain(` ${t} earnings (`);
    expect(eventsOf(REAL).hint).toBe("13 releases and results");
  });

  it("the card's number is the number of companies in the first part: on the real day, with one that has no time, and on a half day", () => {
    const untimed = { ...REAL, events_today: [...REAL.events_today!, results("ZZZ", null)] } as DataPack;
    // The close at 1 p.m.: results given as 2 p.m. come after it.
    const half = { ...REAL, session: { ...REAL.session, close: `${DATE}T13:00:00-05:00` }, events_today: [...REAL.events_today!, results("ZZZ", "14:00")] } as DataPack;
    for (const [name, pack] of [["real", REAL], ["untimed", untimed], ["half day", half]] as const) {
      const first = calendarParts(pack)![0]!;
      expect(first.heading).toBe(IN);
      expect(first.events.filter((e) => e.unit === "EPS"), name).toHaveLength(companies(pack));
      expect(companies(pack), name).toBe(8);
    }
    expect(partsOf(htmlOf(untimed))[UNTIMED]).toEqual(["Time not given ZZZ quarterly results"]);
    expect(partsOf(htmlOf(half))[AFTER]!.some((r) => r.startsWith("14:00 ET ZZZ"))).toBe(true);
  });

  it("what an earlier day's list holds from before the last close is left out; one of the day's own list from before the stretch stands last, under its own words", () => {
    const early = { ...REAL, events_prior: [...REAL.events_prior!, results("YYY", "bmo", "2026-11-23")] } as DataPack;
    expect(htmlOf(early)).toBe(htmlOf(REAL));
    const odd = partsOf(htmlOf({ ...REAL, events_today: [...REAL.events_today!, results("XXX", "bmo", "2026-11-20")] } as DataPack));
    expect(Object.keys(odd)).toEqual([IN, AFTER, BEFORE]);
    expect(odd[BEFORE]).toEqual(["Before the open on Nov 20 XXX quarterly results"]);
    expect(odd[IN]).toHaveLength(9);
  });

  it("without the two closes the day's own list stands in one piece, as it did", () => {
    const html = htmlOf({ ...REAL, session: undefined } as unknown as DataPack);
    expect(partsOf(html)).toEqual({});
    expect(html.match(/class="event__when"/g)).toHaveLength(REAL.events_today!.length);
  });

  it("counts what it lists in its own words", () => {
    const hint = (events_today: CalendarEvent[]) => eventsOf({ ...REAL, events_today, events_prior: [], reactions: [] } as unknown as DataPack).hint;
    const release = REAL.events_today!.find((e) => e.unit !== "EPS")!;
    expect(hint([release])).toBe("1 release");
    expect(hint([release, release])).toBe("2 releases");
    expect(hint([results("A", "bmo")])).toBe("1 result");
    expect(hint([results("A", "bmo"), results("B", "bmo"), results("C", "amc")])).toBe("3 results");
    expect(hint([])).toBe("None in the data");
  });
});

describe("a name in the calendar opens its event", () => {
  const items = REAL.event_explainers!.items, hrefs = (html: string) => [...html.matchAll(/href="([^"]*\?event=[^"]*)"/g)].map((m) => m[1]);
  it("each row by its key and its day, one that is withheld too; without a panel it is the name alone", () => {
    const html = htmlOf(REAL);
    const has = [...REAL.events_today!, ...REAL.events_prior!].filter((e) => items.some((x) => x.event_key === e.event_key));
    expect(hrefs(html)).toHaveLength(has.length);
    expect(has.length).toBeLessThan(13);
    expect(hrefs(html)).toContain(`/days/${DATE}?event=earnings-hpe-2026-11-23`);
    const withheld = structuredClone(REAL);
    withheld.event_explainers!.items.find((x) => x.event_key === "EARNINGS:HPE")!.status = "withheld";
    expect(hrefs(htmlOf(withheld))).toContain(`/days/${DATE}?event=earnings-hpe-2026-11-23`);
    expect(hrefs(htmlOf({ ...REAL, event_explainers: undefined } as unknown as DataPack))).toEqual([]);
  });
  it("one match only, and never the same company's results of another day", () => {
    const hpe = REAL.events_prior!.find((e) => e.event_key === "EARNINGS:HPE")!;
    expect(eventOfCalendar(hpe, items)!.id).toBe("earnings-hpe-2026-11-23");
    expect(eventOfCalendar({ ...hpe, date: `${DATE}T00:00:00` }, items)).toBeNull();
    expect(eventOfCalendar({ ...hpe, date: null }, items)).toBeNull();
    expect(eventOfCalendar(hpe, [...items, ...items])).toBeNull();
  });
  it("on a card the release's name is the link, its time stays outside it, and no company is named", () => {
    const txn = REAL.cards.find((c) => c.id === "size-txn")!;
    const card = (over: Partial<DataPack> = {}, at?: string) => renderToStaticMarkup(
      <CardDetail card={txn} rank={1} status="stats_only" date={DATE} at={at} pack={{ ...REAL, ...over } as unknown as FactsPack} events={items} />);
    const line = (html: string, id = "timing-releases") => new RegExp(`data-testid="${id}">(.*?)</p>`).exec(html)![1]!;
    const said = line(card());
    expect(said).toMatch(/: <a [^>]*href="\/days\/2026-11-24\?event=industrial-production-2026-11-24"[^>]*>Industrial Production[^<]*(<span[^>]*><\/span>)?<\/a>, 9:15 a\.m\. ET\.$/);
    expect(line(card({}, "/"))).toContain('href="/?event=industrial-production-2026-11-24"');
    // The sentence is as it was, link or no link; one with no time links in its own.
    expect(text(line(card({ event_explainers: undefined } as never)))).toBe(text(said));
    const untimed = { events_today: REAL.events_today!.map((e) => (e.event_key === "INDUSTRIAL_PRODUCTION" ? { ...e, time_et: null } : e)) };
    expect(line(card(untimed), "timing-untimed")).toContain("?event=industrial-production-2026-11-24");
    expect(line(card(), "timing-results")).not.toContain("?event=");
  });
});
