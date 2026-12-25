import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixture from "@/fixtures/morning-briefs.json";
import { eventDayOf, readEdition, type Edition } from "@/lib/morning";
import { MorningUnavailable, MorningView } from "@/components/MorningView";
import { EVENT_ID_SLOTS, eventIdsFromRow, eventIdsOfPack } from "@/lib/events";
import { textOf } from "./text";

type Raw = Record<string, unknown>;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const raw = () => clone((fixture.editions as unknown as Raw[]).find((e) => e.date === "2024-12-04")!);
const edition = (r: Raw = raw()): Edition => {
  const read = readEdition(r, String(r.date));
  if ("withheld" in read) throw new Error(read.withheld);
  return read.edition;
};
const html = (e: Edition, ids: string[] = [], canCall = false) =>
  renderToStaticMarkup(<MorningView e={e} older={null} newer={null} eventDay={eventDayOf(e.agenda.day, ids)} canCall={canCall} />);
/** Each agenda item's markup, by its key. */
const agendaItems = (h: string) => new Map([...h.matchAll(/<li class="magenda__item" id="[^"]+" data-testid="morning-agenda-item" data-key="([^"]+)">([\s\S]*?)<\/li>/g)].map((m) => [m[1]!, m[2]!]));

describe("the calendar's links to how an event came out (M2)", () => {
  const e = edition();
  const keys = e.agenda.items.map((i) => i.key);

  it("a key that day's brief has an explainer for links to its panel; any other key is plain text", () => {
    const [match, ...others] = keys;
    const items = agendaItems(html(e, [match!, "some-other-event"]));
    expect(items.get(match!)).toContain(`href="/days/${e.agenda.day}?event=${match}"`);
    expect(textOf(items.get(match!)!)).toContain("How it came out");
    for (const k of others) {
      expect(items.get(k), k).not.toContain("?event=");
      expect(textOf(items.get(k)!), k).not.toContain("How it came out");
    }
  });

  it("no brief that day (no ids): no item links", () => {
    expect(html(e)).not.toContain("?event=");
  });

  it("a story's watch links to how it came out only when its key has an explainer", () => {
    const watch = e.stories.find((s) => s.watch)!.watch!;
    expect(html(e, [watch.key])).toContain(`(<a href="/days/${e.agenda.day}?event=${watch.key}">how it came out</a>)`);
    expect(html(e, keys.filter((k) => k !== watch.key))).not.toContain("how it came out");
  });

  it("more than 24 explainers that day: the first 24 keys link, the 25th and later stay plain, and nothing throws", () => {
    const n = EVENT_ID_SLOTS + 6;
    const ids = Array.from({ length: n }, (_, i) => `event-${i + 1}-${e.agenda.day}`);
    // The same limit both ways the page reads the ids: the light select's row, and a whole pack (fixtures mode).
    const row = Object.fromEntries([["date", e.agenda.day], ...ids.map((id, i) => [`e${i}`, id])]);
    const read = eventIdsFromRow(row);
    expect(read).toEqual(ids.slice(0, EVENT_ID_SLOTS));
    expect(eventIdsOfPack({ event_explainers: { items: ids.map((id) => ({ id })) } } as never)).toEqual(read);

    const r = raw();
    const agenda = r.agenda as Raw;
    const first = (agenda.items as Raw[])[0]!;
    agenda.items = ids.map((key, i) => ({ ...clone(first), key, name: `Event ${i + 1}` }));
    let h = "";
    expect(() => { h = html(edition(r), read); }).not.toThrow();
    const items = agendaItems(h);
    expect(items.size).toBe(n);
    ids.forEach((key, i) => {
      if (i < EVENT_ID_SLOTS) expect(items.get(key), key).toContain(`href="/days/${e.agenda.day}?event=${key}"`);
      else expect(items.get(key), key).not.toContain("?event=");
    });
  });

  it("eventDayOf never gives an address for a key it has no explainer for", () => {
    const d = eventDayOf("2024-12-04", ["ism-services-2024-12-04"]);
    expect([d.has("ism-services-2024-12-04"), d.href("ism-services-2024-12-04")]).toEqual([true, "/days/2024-12-04?event=ism-services-2024-12-04"]);
    expect([d.has("fomc-speaker-2024-12-04"), d.href("fomc-speaker-2024-12-04")]).toEqual([false, ""]);
  });
});

describe("an item in brief whose publication time isn't known says so (M1)", () => {
  it("from the stored flag: labelled when undated, nothing when timed", () => {
    const r = raw();
    const hits = r.quick_hits as Raw[];
    hits[0]!.undated = true;
    hits[1]!.undated = false;
    const h = html(edition(r));
    const items = [...h.matchAll(/<li data-testid="morning-hit"([^>]*)>([\s\S]*?)<\/li>/g)];
    expect(items).toHaveLength(2);
    expect(items[0]![1]).toContain("data-undated");
    expect(textOf(items[0]![2]!)).toContain("Publication time not known");
    expect(items[1]![1]).not.toContain("data-undated");
    expect(textOf(items[1]![2]!)).not.toContain("Publication time not known");
  });

  it("an absent flag is not undated: no label is inferred", () => {
    const r = raw();
    for (const q of r.quick_hits as Raw[]) delete q.undated;
    expect(html(edition(r))).not.toContain("Publication time not known");
  });
});

describe("/morning with nothing it can show (M3)", () => {
  it("a newest briefing the reader won't show: said so, with the way to the one before; never 'no briefing yet'", () => {
    const h = renderToStaticMarkup(<MorningUnavailable doubted="2024-12-04" older="2024-10-15" />);
    expect(textOf(h)).toContain("The newest briefing can’t be shown.");
    expect(textOf(h)).not.toContain("no morning briefing yet");
    expect(h).toContain('href="/morning/2024-10-15"');
    expect(textOf(h)).toContain("Earlier: Tuesday, October 15, 2024");
  });

  it("none at all: no briefing yet, and no link", () => {
    const h = renderToStaticMarkup(<MorningUnavailable doubted={null} older={null} />);
    expect(textOf(h)).toContain("There’s no morning briefing yet.");
    expect(h).not.toContain("<a ");
  });
});

describe("the practice line's link to the day the briefing reads from", () => {
  const e = edition();
  const link = (h: string) => h.match(/<a [^>]*data-testid="morning-calls-first"[^>]*>([\s\S]*?)<\/a>/);
  it("promises a call only to a reader who can record one", () => {
    expect(textOf(link(html(e, [], true))![1]!)).toBe("Make your calls first");
    expect(textOf(link(html(e, [], false))![1]!)).toBe("Try the cards first");
    expect(link(html(e))![0]).toContain(`href="/days/${e.markets.basis_date}"`);
  });
});
