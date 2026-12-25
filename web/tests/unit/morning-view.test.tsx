import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixture from "@/fixtures/morning-briefs.json";
import { eventDayOf, readEdition, type Edition } from "@/lib/morning";
import { MorningUnavailable, MorningView } from "@/components/MorningView";
import { READING_LABEL } from "@/lib/past-cases";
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
/** Read on its own day unless `on` says otherwise; `newest`: as /morning shows it, not /morning/<date>. */
const html = (e: Edition, ids: string[] = [], canCall = false, on: { today?: string; newest?: boolean } = {}) =>
  renderToStaticMarkup(
    <MorningView e={e} older={null} newer={null} eventDay={eventDayOf(e.agenda.day, ids)} canCall={canCall} today={on.today ?? e.date} newest={on.newest ?? false} />,
  );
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

  it("is left out with its link when the edition tells no cause: written by code, so no opener and no story", () => {
    const code = edition(clone((fixture.editions as unknown as Raw[]).find((x) => x.written_by === "code")!));
    expect(code.markets.basis_date).not.toBeNull();
    expect(html(code)).not.toContain("morning-practice");
    expect(link(html(code, [], true))).toBeNull();
    // Any part that can tell a cause brings it back.
    for (const part of [{ opener: e.opener }, { stories: e.stories }, { quick_hits: e.quick_hits }]) {
      expect(html({ ...code, ...part }), Object.keys(part)[0]).toContain('data-testid="morning-practice"');
    }
  });
});

// What a story's sources reported comes first and is cited; what the writer makes of it (its reading, and how it could
// reach prices, none of it cited) comes after, under the label and the dashed rule the evening brief's reading has.
describe("a story keeps what was reported apart from the writer's reading", () => {
  const e = edition();
  const h = html(e);
  const story = (key: string, from = h) => from.split(`data-story="${key}"`)[1]!.split("</article>")[0]!;
  const readingAt = (st: string) => st.indexOf('<div class="cause-reading"');

  it("every story: one label, and all of the chain after it; what happened and why before it", () => {
    expect(e.stories.length).toBeGreaterThan(0);
    for (const s of e.stories) {
      const st = story(s.key);
      expect(textOf(st).split(READING_LABEL).length - 1, s.key).toBe(1);
      const at = readingAt(st);
      expect(at, s.key).toBeGreaterThan(-1);
      const [before, after] = [textOf(st.slice(0, at)), textOf(st.slice(at))];
      expect(before).toContain("What happened");
      expect(before).toContain("Why");
      expect(after.startsWith(READING_LABEL), s.key).toBe(true);
      for (const w of ["How it reaches prices", "Cause:", s.chain!.cause_type.label, textOf(s.chain!.channel.flat().map((x) => x.text).join(""))]) {
        expect(before, `${s.key} ${w}`).not.toContain(w);
        expect(after, `${s.key} ${w}`).toContain(w);
      }
      // Nothing under the label is cited: a citation there would be a report on the wrong side of the line.
      expect(st.slice(at).split('class="mstory__principles"')[0]).not.toContain("morning-cite");
    }
  });

  it("a story with a reading of its own and one without: both have the label the evening brief has", () => {
    const [own, none] = [e.stories.find((s) => s.reading)!, e.stories.find((s) => !s.reading)!];
    expect(own.reading!.label).toBe(READING_LABEL);
    for (const s of [own, none]) expect(story(s.key)).toContain(`<p class="cause-reading__label">${READING_LABEL}</p>`);
  });

  it("the markets a story bears on could be affected; the page never says they moved", () => {
    const s = e.stories.find((x) => x.chain!.moved.length > 0)!;
    expect(textOf(story(s.key))).toContain(`Could affect: ${s.chain!.moved.map((m) => m.label).join(", ")}`);
    expect(textOf(h)).not.toContain("Moved:");
  });

  it("no reading and no chain: no label over nothing", () => {
    const r = raw();
    const st = (r.stories as Raw[])[0]!;
    st.reading = null; st.chain = null;
    const out = html(edition(r));
    expect(story(String(st.key), out)).not.toContain(READING_LABEL);
  });
});

// /morning shows the newest briefing there is, which is not always today's: before the day's is written, or when there
// is none for the day. It must not read as today's then (the edition's own "today" is its own date, not the reader's).
describe("a briefing read on another day than its own", () => {
  const STALE = "This is the newest briefing. There isn’t one for today.";
  const e = edition();
  const closedRaw = () => clone((fixture.editions as unknown as Raw[]).find((x) => x.date === "2023-12-25")!);
  const closed = edition(closedRaw());
  const at = (x: Edition, today: string, newest = true) => textOf(html(x, [], false, { today, newest }));

  it("the newest, on its own day: today's calendar, and no line about a missing one", () => {
    const t = at(e, "2024-12-04");
    expect(t).toContain("On today’s calendar");
    expect(t).not.toContain(STALE);
  });

  it("the newest, a day later: the line says so, and the calendar goes by its date", () => {
    const t = at(e, "2024-12-05");
    expect(t).toContain(STALE);
    expect(t).toContain("On the calendar for Wednesday, December 4, 2024");
    expect(t).not.toContain("On today’s calendar");
  });

  it("asked for by its date: no line about the newest, and the calendar goes by its date", () => {
    const t = at(e, "2024-12-05", false);
    expect(t).not.toContain(STALE);
    expect(t).toContain("On the calendar for Wednesday, December 4, 2024");
  });

  it("a closed day's, on the trading day its calendar is for: that calendar is today's", () => {
    const t = at(closed, "2023-12-26");
    expect(t).toContain(STALE);
    expect(t).toContain("On today’s calendar");
  });

  it("a holiday's note: as stored on the day, by its date after it", () => {
    expect(at(closed, "2023-12-25")).toContain(closed.closed!.text);
    const after = at(closed, "2023-12-26");
    expect(after).toContain("US markets were closed on Monday, December 25, 2023, for Christmas Day.");
    expect(after).not.toContain("closed today");
  });

  it("the practice line says yesterday only of the day before the reader's; otherwise it names the day the briefing reads from", () => {
    const own = "Practice mode: reading this first gives away yesterday’s causes.";
    expect(e.markets.basis_date).toBe("2024-12-03");
    expect(at(e, "2024-12-04")).toContain(own);
    const later = at(e, "2024-12-05");
    expect(later).toContain("Practice mode: reading this first gives away the causes behind the moves of Tuesday, December 3, 2024.");
    expect(later).not.toContain("yesterday’s causes");
    // On its own day too, when the close it reads from is older than yesterday's (after a weekend, or one not saved yet).
    expect(closed.markets.basis_date).toBe("2023-12-19");
    expect(at(closed, "2023-12-25")).toContain("the causes behind the moves of Tuesday, December 19, 2023.");
  });

  it("a weekend's note the same; a reason this page doesn't know gives the date alone", () => {
    const as = (c: Raw) => { const x = closedRaw(); x.closed = c; return at(edition(x), "2023-12-26"); };
    expect(as({ reason: "weekend", holiday_name: null, text: "US markets are closed today for the weekend." }))
      .toContain("US markets were closed on Monday, December 25, 2023, for the weekend.");
    expect(as({ reason: "storm", holiday_name: null, text: "US markets are closed today for a storm." }))
      .toContain("US markets were closed on Monday, December 25, 2023.");
  });
});

describe("the words for why an edition was written by code", () => {
  const codeRaw = () => clone((fixture.editions as unknown as Raw[]).find((x) => x.written_by === "code")!);
  /** The code edition as if for Friday, December 25, 2026, a holiday: by default Thursday's close and Monday's calendar. */
  const why = (today: string, { reason = "failed", basis = "2026-12-24" as string | null, day = "2026-12-28", text = "Stored words." } = {}) => {
    const e = { ...edition(codeRaw()), date: "2026-12-25", fallback: { reason, text } };
    const h = html({ ...e, markets: { ...e.markets, basis_date: basis, rows: [] }, agenda: { ...e.agenda, day } }, [], false, { today });
    return textOf(h.match(/<p[^>]*data-testid="morning-fallback"[^>]*>([\s\S]*?)<\/p>/)![1]!);
  };
  const [ON, LATER] = ["2026-12-25", "2026-12-30"];

  it("the stored words, when they are true: on its own day, with the day before's close and that day's calendar", () => {
    expect(why(ON, { day: ON })).toBe("Stored words.");
  });

  it("on its own day, but a day whose close was not yesterday's or whose calendar is another day's: that is said by date", () => {
    const start = "No story passed this morning’s checks, so none is shown. This edition was written by code from stored data: ";
    expect(why(ON)).toBe(`${start}yesterday’s close and the calendar for Monday, December 28, 2026.`);
    expect(why(ON, { basis: "2026-12-23", day: ON })).toBe(`${start}the close of Wednesday, December 23, 2026, and today’s calendar.`);
  });

  it("on a later day: that morning's checks, and both dates", () => {
    expect(why(LATER)).toBe("No story passed that morning’s checks, so none is shown. This edition was written by code from stored data: the close of Thursday, December 24, 2026, and the calendar for Monday, December 28, 2026.");
    // On the day its calendar is for, that calendar is today's, as its heading says.
    expect(why("2026-12-28")).toContain("the close of Thursday, December 24, 2026, and today’s calendar.");
  });

  it("each reason the page knows, on the day and later", () => {
    const first = (day: string, reason: string) => why(day, { reason }).split(" This edition was written by code")[0];
    expect(["morning_off", "writer_off", "unreachable", "guard"].map((r) => [first(ON, r), first(LATER, r)])).toEqual([
      ["The morning briefing is switched off, so overnight news was not looked for.", "The morning briefing was switched off, so overnight news was not looked for."],
      ["The writer is switched off, so overnight news was not looked for.", "The writer was switched off, so overnight news was not looked for."],
      ["The writing model could not be reached this morning, so overnight news was not looked for.", "The writing model could not be reached that morning, so overnight news was not looked for."],
      ["This morning’s spending limit was reached, so overnight news was not looked for.", "That morning’s spending limit was reached, so overnight news was not looked for."],
    ]);
  });

  it("a reason it doesn't know keeps the stored words; no markets' date, no close named", () => {
    for (const reason of ["something_new", "toString", ""]) expect(why(LATER, { reason }), reason).toBe("Stored words.");
    expect(why(LATER, { basis: null })).toMatch(/from stored data: the calendar for Monday, December 28, 2026\.$/);
  });

  it("word for word the stored sentence, but for the days: the page's own words can't drift from the analyst's", () => {
    const raw = codeRaw();
    const { reason, text } = raw.fallback as { reason: string; text: string };
    expect(why(ON, { reason, day: ON, basis: "2026-12-23" }).replace("the close of Wednesday, December 23, 2026, and", "yesterday's close and").replaceAll("’", "'")).toBe(text);
  });
});

describe("the note that few stories passed", () => {
  const few = (today: string, r = clone((fixture.editions as unknown as Raw[]).find((x) => x.few_stories_note)!)) =>
    textOf(html(edition(r), [], false, { today }).match(/<p[^>]*data-testid="morning-few"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "none");
  it("as stored on its own day; that morning's on a later one, with the count of the stories shown", () => {
    const r = clone((fixture.editions as unknown as Raw[]).find((x) => x.few_stories_note)!);
    expect(few("2023-12-25")).toBe(r.few_stories_note);
    expect(few("2023-12-26")).toBe("Only 2 stories passed that morning’s checks.");
    expect(few("2023-12-26", { ...r, stories: (r.stories as Raw[]).slice(0, 1) })).toBe("Only 1 story passed that morning’s checks.");
    expect(few("2023-12-26", { ...r, few_stories_note: null })).toBe("none");
  });
});
