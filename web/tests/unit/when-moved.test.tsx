import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import packs from "@/fixtures/briefs.json";
import { CardDetail } from "@/components/CardView";
import { cardId } from "@/lib/describe";
import type { CalendarEvent, Card, DataPack } from "@/lib/types";
import type { CardTiming, Retime } from "@/lib/retime";
import type { FactsPack } from "@/lib/card-facts";
import { CLOCK_ONLY, FIVE_MINUTES, calendarParts, cameOut, clockOf, movedAt, movedSoFar, type NamedLine } from "@/lib/when-moved";
import real from "@/fixtures/pack-2026-11-24.real.json";
import { withoutPopovers } from "./text";

// Every card, event and figure here is made up.
const DAY = "2024-12-03", BEFORE = "2024-12-02";
const card = (check: string, more: Record<string, unknown> = {}, detail: Record<string, unknown> = {}) =>
  ({ check, ticker: "AAA", label: "x", subject: "AAA", members: [], lead: { check, subject: "AAA", detail }, ...more }) as unknown as Card;
const at = (time: string, phase: string): CardTiming =>
  ({ applicable: true, status: "ok", reached: { p50: time === "overnight" ? time : `${DAY}T${time}:00-05:00` }, reached_phase: { p50: phase } });
const said = (c: Card, t: CardTiming | null | undefined, pack?: Partial<FactsPack>) => movedAt(c, t, pack as FactsPack)?.text ?? null;
const own = card("own_way", {}, { driver: "SPY" });

describe("when in the day the move came", () => {
  it("one sentence per phase, the same for a size and a streak card", () => {
    for (const c of [card("size"), card("streak")]) {
      expect(said(c, at("09:40", "first_30_minutes"))).toBe("Half of AAA’s move that day was first in place by 9:40 a.m. ET, in the first 30 minutes.");
      expect(said(c, at("11:05", "rest_of_morning"))).toBe("Half of AAA’s move that day was first in place by 11:05 a.m. ET, later in the morning.");
      expect(said(c, at("13:15", "afternoon"))).toBe("Half of AAA’s move that day was first in place by 1:15 p.m. ET, in the afternoon.");
      expect(said(c, at("15:35", "last_30_minutes"))).toBe("Half of AAA’s move that day was first in place by 3:35 p.m. ET, in the last 30 minutes.");
      expect(said(c, at("overnight", "overnight"))).toBe("Half of AAA’s move that day was already in place at the open: it came overnight.");
      expect(said(c, { applicable: true, status: "small_move" })).toBe("AAA ended that day too close to where it started to say when the move came.");
    }
    expect(said(card("size"), at("12:00", "a_new_phase")), "a phase this page doesn't know").toBe("Half of AAA’s move that day was first in place by 12:00 p.m. ET.");
  });
  it("an own-way card times the part beyond its usual link, and names the driver", () => {
    const rest = "The part of AAA’s move beyond its usual link to SPY";
    expect(said(own, at("09:40", "first_30_minutes"))).toBe(`${rest}: half of it was first in place by 9:40 a.m. ET, in the first 30 minutes.`);
    expect(said(own, at("overnight", "overnight"))).toBe(`${rest}: half of it was already in place at the open: it came overnight.`);
    expect(said(own, { applicable: true, status: "small_move" })).toBe(`${rest} ended the day too close to zero to say when it came.`);
    expect(said(card("own_way"), at("09:40", "first_30_minutes")), "no driver").toBeNull();
  });
  it("unavailable says so without the stored reason", () => {
    for (const c of [card("size"), own]) {
      expect(said(c, { applicable: true, status: "unavailable", reason: "AAA: no 5-minute bars stored" }))
        .toBe("When in the day it moved is not known: the prices within the day are missing or could not be used.");
    }
  });
  it("says nothing where there is nothing to time or to read", () => {
    const ok = at("09:40", "first_30_minutes"), c = card("size");
    expect(said(c, null)).toBeNull();
    expect(said(c, undefined)).toBeNull();
    expect(said(card("volume"), { applicable: false, reason: "about trading volume" })).toBeNull();
    for (const chk of ["volume", "broken_pair", "news_spike"]) expect(said(card(chk), ok), chk).toBeNull();
    expect(said(card("size", { ticker: null }), ok)).toBeNull();
    expect(said(c, { applicable: true, status: "a_new_status", reached: ok.reached })).toBeNull();
    for (const p50 of [null, "", "soon", `${DAY}T99:40:00-05:00`]) expect(said(c, { ...ok, reached: { p50 } }), String(p50)).toBeNull();
    expect(said(c, { applicable: true, status: "ok" })).toBeNull();
  });
  it("says nothing on a change over more than one session, or a price held back", () => {
    const ok = at("09:40", "first_30_minutes");
    expect(said(card("size", { spans: 2, spans_reason: "a close is missing in between" }), ok)).toBeNull();
    expect(said(card("size"), ok, { held: new Set(["AAA"]) })).toBeNull();
    expect(said(own, ok, { held: new Set(["SPY"]) })).toBeNull();
    expect(said(card("size"), ok, { held: new Set(["BBB"]) })).not.toBeNull();
  });
  it("prints the stored clock time and never rounds it", () => {
    expect(["2024-10-11T09:35:00-04:00", "00:05", "9:05", "12:00", "23:59"].map(clockOf)).toEqual(["9:35 a.m.", "12:05 a.m.", "9:05 a.m.", "12:00 p.m.", "11:59 p.m."]);
    expect(["bmo", "", "24:00", "10:61"].map(clockOf)).toEqual([null, null, null, null]);
  });
});

const session = { prior_date: BEFORE, prior_close: `${BEFORE}T16:00:00-05:00`, open: `${DAY}T09:30:00-05:00`, close: `${DAY}T16:00:00-05:00` };
const release = (name: string, time: string | null, date = DAY): CalendarEvent => ({ event_key: name.toUpperCase().replace(/\W/g, "_"), name, date, time_et: time });
const results = (ticker: string, time: string | null, date = DAY): CalendarEvent => ({ event_key: `EARNINGS:${ticker}`, name: `${ticker} earnings (Q4)`, date, time_et: time, unit: "EPS" });
const lists = (events: CalendarEvent[], s: Partial<typeof session> = {}, day = DAY) => ({
  session: { ...session, ...s }, events_today: events.filter((e) => e.date === day), events_prior: events.filter((e) => e.date !== day),
} as Pick<DataPack, "session" | "events_today" | "events_prior">);
/** Its lines as the card prints them (the page's own printing is read under "on the open card"). */
const line = (l: NamedLine | null) => l && `${l.before}${l.named.map((x) => x.name + x.after).join("; ")}${l.named.length ? "." : ""}`;
const out = (...of: Parameters<typeof lists>) => {
  const c = cameOut(lists(...of))!;
  return { ...c, releases: line(c.releases), untimed: line(c.untimed) };
};
const NONE = "No scheduled release between the last close and this one in this day’s data.";
const LIST = "Scheduled releases between the last close and this one: ";

describe("what came out between the last close and this one", () => {
  it("lists the releases in clock order, and names the day only where it is the one before", () => {
    expect(out([release("Rates", "14:00"), release("Orders", "9:15"), release("Minutes", "18:30", BEFORE), release("Survey", "10:00")]).releases)
      .toBe(`${LIST}Minutes, 6:30 p.m. ET (Dec 2); Orders, 9:15 a.m. ET; Survey, 10:00 a.m. ET; Rates, 2:00 p.m. ET.`);
  });
  it("the two closes are the edges: the day before from its close on, this day up to its close", () => {
    expect(out([release("Early", "15:59", BEFORE)]).releases).toBe(NONE);
    expect(out([release("Late", "16:00", BEFORE)]).releases).toBe(`${LIST}Late, 4:00 p.m. ET (Dec 2).`);
    expect(out([release("Last", "15:59")]).releases).toBe(`${LIST}Last, 3:59 p.m. ET.`);
    expect(out([release("After", "16:00"), release("Night", "18:00")]).releases, "every release after this close").toBe(NONE);
  });
  it("a half day ends at its own close, on either side", () => {
    expect(out([release("Late", "13:30")], { close: `${DAY}T13:00:00-05:00` }).releases).toBe(NONE);
    expect(out([release("Late", "13:30", BEFORE)], { prior_close: `${BEFORE}T13:00:00-05:00` }).releases).toBe(`${LIST}Late, 1:30 p.m. ET (Dec 2).`);
  });
  it("an event on a weekend or holiday between the two days is inside, whatever its time", () => {
    const s = { prior_date: "2024-11-29", prior_close: "2024-11-29T13:00:00-05:00", close: "2024-12-02T16:00:00-05:00" };
    const r = out([release("Speech", null, "2024-12-01"), release("Data", "8:30", "2024-11-30"), release("Older", "18:00", "2024-11-28")], s, "2024-12-02");
    expect(r.releases).toBe(`${LIST}Data, 8:30 a.m. ET (Nov 30); Speech (Dec 1).`);
    expect(r.untimed).toBeNull();
  });
  it("one with no time, on either day, stands on its own line and never in the stretch", () => {
    const r = out([release("Orders", "9:15"), release("Loans", null), release("Credit", null, BEFORE)]);
    expect(r.releases).toBe(`${LIST}Orders, 9:15 a.m. ET.`);
    expect(r.untimed).toBe("With no time given, so perhaps outside that stretch: Credit (Dec 2); Loans.");
    // With only those, "no release" would say more than is known.
    expect(out([release("Loans", "soon")])).toEqual({ releases: null, untimed: "With no time given, so perhaps outside that stretch: Loans.", results: null });
  });
  it("companies’ results are a count, never a name", () => {
    const r = out([results("AAA", "bmo"), results("BBB", "amc"), results("CCC", "amc", BEFORE), results("DDD", "bmo", BEFORE), results("EEE", "12:00")]);
    expect(r.results).toEqual({ before: "3 companies’ results also came out in this stretch: see ", after: "." });
    expect(r.releases).toBe(NONE);
    expect(JSON.stringify(r)).not.toMatch(/AAA|BBB|CCC|DDD|EEE|EPS/);
    expect(out([results("AAA", "bmo")]).results!.before).toBe("1 company’s results also came out in this stretch: see ");
    expect(out([results("AAA", "bmo"), results("BBB", null)]).results!.after).toBe(". 1 more, from that day or the day before, has no time given.");
    expect(out([results("AAA", "bmo"), results("BBB", null), results("CCC", null, BEFORE)]).results!.after).toBe(". 2 more, from that day or the day before, have no time given.");
    expect(out([results("BBB", null)]).results).toEqual({ before: "1 company’s results, from that day or the day before, have no time given: see ", after: "." });
    expect(out([results("BBB", "amc")]).results).toBeNull();
  });
  it("says nothing without the lists or the two closes", () => {
    expect(cameOut({ session })).toBeNull();
    expect(cameOut({ session, events_today: [] })).toBeNull();
    expect(cameOut({ events_today: [], events_prior: [] })).toBeNull();
    expect(cameOut({ session: { prior_date: BEFORE, close: session.close }, events_today: [], events_prior: [] })).toBeNull();
  });
  it("an empty calendar is nothing known, not nothing scheduled: one event anywhere, the coming days' included, makes it known", () => {
    const none = { session, events_today: [], events_prior: [] };
    expect(cameOut(none)).toBeNull();
    expect(cameOut({ ...none, events_next: [] })).toBeNull();
    expect(cameOut({ ...none, events_next: [release("Jobs", "8:30", "2024-12-06")] })).toEqual({ releases: { before: NONE, named: [] }, untimed: null, results: null });
  });
});

describe("on the open card", () => {
  const DATE = "2024-10-11";
  const stored = packs.briefs.find((b) => b.date === DATE)!.data_pack as unknown as DataPack & FactsPack;
  const sized = stored.cards.find((c) => c.check === "size" && c.timing?.status === "ok")!;
  const out = (e: CalendarEvent) => ({ ...e, date: DATE });
  const panel = (over: Partial<DataPack> = {}, retime: Retime | null = null, c: Card = sized) => renderToStaticMarkup(
    <CardDetail card={c} rank={1} status="stats_only" date={DATE} pack={{ ...stored, ...over } as FactsPack} retime={retime} />);
  const words = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");
  const block = (html: string) => {
    const i = html.indexOf('data-testid="card-timing"');
    return i < 0 ? "" : html.slice(i, html.indexOf("</section>", i));
  };

  it("stands under The move and before the explanation, with its two limits", () => {
    const html = panel({ events_today: [out(release("Orders", "9:15")), out(results(sized.ticker!, "bmo"))], events_prior: [] });
    const said = words(block(html));
    expect(said).toContain(`Half of ${sized.ticker}’s move that day was `);
    expect(said).toContain(FIVE_MINUTES);
    expect(said).toContain(`${LIST}Orders, 9:15 a.m. ET.`);
    expect(said).toContain("1 company’s results also came out in this stretch: see Events and reactions.");
    expect(said).toContain(CLOCK_ONLY);
    expect(block(html)).toContain(`href="/days/${DATE}?ref=events"`);
    expect(html.indexOf('data-testid="card-numbers"')).toBeLessThan(html.indexOf('data-testid="card-timing"'));
    expect(html.indexOf('data-testid="card-timing"')).toBeLessThan(html.indexOf('data-testid="card-why"'));
    // The card's own company is among the results: its name as a reporter stays behind the gate.
    expect(html.slice(0, html.indexOf('data-testid="card-why"'))).not.toContain("earnings (Q4)");
  });
  it("without a time there is one sentence and no list", () => {
    for (const status of ["small_move", "unavailable"]) {
      const said = words(block(panel({ events_today: [out(release("Orders", "9:15"))], events_prior: [] }, null, { ...sized, timing: { applicable: true, status } })));
      expect(said).not.toContain("Orders");
      expect(said).not.toContain(FIVE_MINUTES);
      expect(said).not.toContain(CLOCK_ONLY);
    }
    for (const c of packs.briefs.flatMap((b) => b.data_pack.cards as unknown as Card[]).filter((c) => c.timing?.applicable === false)) expect(panel({}, null, c)).not.toContain("card-timing");
    expect(panel({}, null, { ...sized, timing: undefined })).not.toContain("card-timing");
  });
  it("with an empty calendar the time and the two limits stand, and not a word on releases", () => {
    const said = words(block(panel({ events_today: [], events_prior: [], events_next: [] })));
    expect(said).toContain(`Half of ${sized.ticker}’s move that day was `);
    expect(said).toContain(`${FIVE_MINUTES} ${CLOCK_ONLY}`);
    expect(said).not.toMatch(/release|results/i);
  });
  it("a later timing takes the place of the pack's own, dated, in the same words", () => {
    const later: Retime = { date: DATE, card_id: cardId(sized), ticker: sized.ticker!, outcome: "retimed", timing: at("13:15", "afternoon"), cause_fit: null, bars: 78, pack_hash: "x", retimed_at: "2024-12-05T11:02:00Z" };
    const said = words(block(panel({}, later, { ...sized, timing: { applicable: true, status: "unavailable" } })));
    expect(said).toContain(`Timed later, from bars published after the brief, on Dec 5, 2024, 6:02 a.m. ET. Half of ${sized.ticker}’s move that day was first in place by 1:15 p.m. ET, in the afternoon.`);
    expect(said).not.toContain("not known");
    expect(said.match(/Half of/g)).toHaveLength(1);
    // Never served: its own words, in place of "not known".
    const never = words(panel({}, { ...later, outcome: "never_served", timing: { status: "unavailable" } }, { ...sized, timing: { applicable: true, status: "unavailable" } }));
    expect(never).toContain("were still not available two trading days later");
    expect(never).not.toContain("When in the day it moved is not known");
  });
});

describe("how far it had moved, at five points in the day", () => {
  const realDay = real as unknown as DataPack, txn = realDay.cards.find((c) => c.id === "size-txn")!, xlv = realDay.cards.find((c) => c.id === "own-way-xlv")!;
  const day = (date: string) => (packs.briefs as unknown as { date: string; data_pack: DataPack }[]).find((b) => b.date === date)!.data_pack;
  const cells = (c: Card, t: CardTiming | null | undefined = c.timing, pack: unknown = undefined) =>
    movedSoFar(c, t, pack as FactsPack)?.cells.map((x) => `${x.at} ${x.text}`) ?? null;
  const TXN = ["At the open \u22124.76%", "At 10:00 a.m. \u22127.48%", "At noon \u221210.03%", "At 3:30 p.m. \u221210.86%", "At the close \u221211.25%"];
  const changed = (t: CardTiming, over: Record<string, unknown>) => ({ ...t, ...over }) as CardTiming;

  it("a stored day keeps the five parts in alphabetical order: they are read by name, and end at the day's own move", () => {
    expect(Object.keys(txn.timing!.shares!)).toEqual(["afternoon", "first_30_minutes", "last_30_minutes", "overnight", "rest_of_morning"]);
    expect(movedSoFar(txn, txn.timing)!.heading).toBe("How far TXN had moved since the last close:");
    expect(cells(txn)).toEqual(TXN);
    expect(movedSoFar(txn, txn.timing)!.note).toBeNull();
  });

  it("in whatever order the parts are stored, the five points are the same", () => {
    const parts = Object.entries(txn.timing!.shares!);
    for (const order of [[4, 2, 0, 3, 1], [1, 3, 4, 0, 2], [3, 1, 4, 0, 2]]) {
      expect(cells(txn, changed(txn.timing!, { shares: Object.fromEntries(order.map((i) => parts[i]!)) }))).toEqual(TXN);
    }
  });

  it("an own-way card gives what its link left over, about, up to 3:30, and says why not the close", () => {
    const m = movedSoFar(xlv, xlv.timing)!;
    expect(m.heading).toBe("The size of that part during the day:");
    // It leans on the sentence above it, which names the part.
    expect(movedAt(xlv, xlv.timing)!.text).toMatch(/^The part of XLV’s move beyond its usual link to SPY: /);
    expect(cells(xlv)).toEqual(["At the open about +0.5%", "At 10:00 a.m. about +2.1%", "At noon about +2.8%", "At 3:30 p.m. about +3.4%"]);
    expect(m.note).toBe("Up to 3:30 p.m. only. The whole day’s figure is worked out slightly differently, so the gap between the two is not what the last half hour did.");
    expect(cells(day("2023-12-19").cards.find((c) => c.id === "own-way-smh")!)).toEqual(
      ["At the open about \u22124.6%", "At 10:00 a.m. about \u22125.3%", "At noon about \u22126.3%", "At 3:30 p.m. about \u22126.4%"]);
  });

  it("the times are the session's: a half day has 12:30 p.m. for 3:30", () => {
    const half = { open: "2026-11-27T09:30:00-05:00", close: "2026-11-27T13:00:00-05:00", half_day: true };
    expect(movedSoFar(txn, changed(txn.timing!, { session: half }))!.cells.map((c) => c.at)).toEqual(["At the open", "At 10:00 a.m.", "At noon", "At 12:30 p.m.", "At the close"]);
    expect(movedSoFar(xlv, changed(xlv.timing!, { session: half }))!.note).toMatch(/^Up to 12:30 p\.m\. only\./);
    for (const odd of [undefined, null, {}, { open: half.open }, { open: half.close, close: half.open }, { open: "soon", close: "later" }]) expect(cells(txn, changed(txn.timing!, { session: odd }))).toBeNull();
  });

  it("a part that is missing or no number prints no cells at all, never a partial row or a zero", () => {
    for (const name of Object.keys(txn.timing!.shares!)) {
      const { [name]: _, ...rest } = txn.timing!.shares! as Record<string, unknown>;
      for (const shares of [rest, { ...rest, [name]: null }, { ...rest, [name]: "0.1" }, { ...rest, [name]: Number.NaN }]) expect(cells(txn, changed(txn.timing!, { shares })), name).toBeNull();
    }
    for (const over of [{ shares: undefined }, { shares: null }, { move: undefined }, { move: null }, { status: "small_move" }, { status: "unavailable" }, { applicable: false }]) expect(cells(txn, changed(txn.timing!, over)), JSON.stringify(over)).toBeNull();
    expect(cells(txn, null)).toBeNull();
  });

  it("the last point is the timing's own move and the percent the card gives, or nothing is printed", () => {
    expect(cells(txn, changed(txn.timing!, { move: -0.1 })), "another move than the row above").toBeNull();
    expect(cells(txn, changed(txn.timing!, { shares: { ...txn.timing!.shares, afternoon: 0.5 } })), "parts that do not add up").toBeNull();
    expect(cells(xlv, changed(xlv.timing!, { shares: { ...xlv.timing!.shares, afternoon: 0.5 } }))).toBeNull();
  });

  it("a card with no such sentence has no cells: another check, more than one session, a price held back", () => {
    for (const check of ["volume", "broken_pair", "news_spike"]) expect(cells({ ...txn, check } as Card, txn.timing), check).toBeNull();
    expect(cells({ ...txn, spans: 2, spans_reason: "a close is missing in between" } as unknown as Card, txn.timing)).toBeNull();
    expect(cells(txn, txn.timing, { ...realDay, held: new Set(["TXN"]) })).toBeNull();
    expect(cells(xlv, xlv.timing, { ...realDay, held: new Set(["SPY"]) })).toBeNull();
  });

  it("every timed card of the stored days has them, and the last cell of a size or streak card is the percent in its row", () => {
    const shown: string[] = [];
    for (const pack of [realDay, ...(packs.briefs as unknown as { data_pack: DataPack }[]).map((b) => b.data_pack)]) for (const c of pack.cards ?? []) {
      const m = movedSoFar(c, c.timing, pack as unknown as FactsPack);
      expect(Boolean(m), `${pack.date} ${c.id}`).toBe(c.timing?.status === "ok");
      if (!m) continue;
      shown.push(c.id!);
      expect(m.cells, c.id!).toHaveLength(c.check === "own_way" ? 4 : 5);
      for (const x of m.cells) expect(x.text, c.id!).toMatch(c.check === "own_way" ? /^about [+\u2212]\d+\.\d%$/ : /^[+\u2212]\d+\.\d\d%$/);
    }
    expect(shown).toHaveLength(17);
  });

  it("on the card they stand under the sentence, before what came out and before the call; a later timing gives its own parts, never a mix", () => {
    const show = (c: Card, retime?: Retime) => renderToStaticMarkup(<CardDetail card={c} rank={1} status="stats_only" date={realDay.date} pack={realDay as unknown as FactsPack} retime={retime} />);
    const html = show(txn), order = ["card-timing", "timing-so-far", "timing-limits", "why-gate"].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("<dt>At the open</dt><dd>\u22124.76%</dd>");
    const again = (over: Record<string, unknown>): Retime => ({ date: realDay.date, card_id: "size-txn", ticker: "TXN", outcome: "retimed", timing: changed(txn.timing!, over), cause_fit: null, bars: 78, pack_hash: "x", retimed_at: "2026-11-25T06:00:00Z" });
    expect(show(txn, again({ shares: { overnight: 1, first_30_minutes: 0, rest_of_morning: 0, afternoon: 0, last_30_minutes: 0 } }))).toContain("<dt>At the open</dt><dd>\u221211.25%</dd>");
    // The later timing is the one in use: without its parts the first timing's do not stand in.
    expect(show(txn, again({ shares: null }))).not.toContain("timing-so-far");
  });
});
