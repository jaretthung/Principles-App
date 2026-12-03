import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import packs from "@/fixtures/briefs.json";
import rendered from "@/fixtures/rendered-briefs.json";
import retimes from "@/fixtures/brief-retimes.json";
import { CardDetail } from "@/components/CardView";
import { cardId } from "@/lib/describe";
import type { Card, Completeness } from "@/lib/types";
import type { WrittenRow } from "@/lib/written";
import {
  NEVER_SERVED_TEXT, causeFitText, neverServedText, etDateTime, matchRetimes, readRetime, timingText, type Retime,
} from "@/lib/retime";
import { lateClosesText } from "@/lib/provenance";

const DATE = "2024-10-11";
const day = packs.briefs.find((b) => b.date === DATE)! as unknown as { pack_hash: string; data_pack: { cards: Card[] } };
const HASH = day.pack_hash;
const rows = (retimes as unknown as { rows: Record<string, unknown>[] }).rows;
const rowFor = (id: string) => structuredClone(rows.find((r) => r.card_id === id)!);
const cardOf = (id: string) => day.data_pack.cards.find((c) => cardId(c) === id)!;
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("brief_retimes: which rows show", () => {
  it("matches on date, card id and the day's current pack hash", () => {
    const m = matchRetimes(rows, DATE, HASH);
    expect([...m.keys()].sort()).toEqual(["size-ma", "streak-pep-200d"]);
    expect(m.get("streak-pep-200d")!.outcome).toBe("retimed");
    expect(m.get("size-ma")!.outcome).toBe("never_served");
  });

  it("never shows a row stored against another pack hash, even for the same date and card", () => {
    expect(matchRetimes(rows, DATE, HASH).has("size-intc")).toBe(false);
    const other = { ...rowFor("streak-pep-200d"), pack_hash: "sha256:older" };
    expect(matchRetimes([other], DATE, HASH).size).toBe(0);
    // The older pack's own rows match only that pack.
    expect([...matchRetimes(rows, DATE, (rowFor("size-intc").pack_hash as string)).keys()]).toEqual(["size-intc"]);
  });

  it("shows nothing for another date, or when the day has no pack hash", () => {
    expect(matchRetimes(rows, "2024-10-14", HASH).size).toBe(0);
    expect(matchRetimes(rows, DATE, null).size).toBe(0);
    expect(matchRetimes(rows, DATE, "").size).toBe(0);
    expect(matchRetimes([], DATE, HASH).size).toBe(0);
  });

  it("drops a row that isn't whole, or that this page can't word", () => {
    const ok = rowFor("streak-pep-200d");
    expect(readRetime(ok)).not.toBeNull();
    for (const bad of [
      null, "row", [], { ...ok, outcome: "maybe" }, { ...ok, timing: null }, { ...ok, timing: "ok" },
      { ...ok, retimed_at: "soon" }, { ...ok, retimed_at: null }, { ...ok, pack_hash: "" }, { ...ok, card_id: null },
      { ...ok, retime_version: "retime/2" }, { ...ok, retime_version: undefined },
    ]) expect(readRetime(bad)).toBeNull();
  });

  it("two rows for one card show neither", () => {
    expect(matchRetimes([rowFor("streak-pep-200d"), rowFor("streak-pep-200d")], DATE, HASH).size).toBe(0);
  });

  it("a never-served row carries no cause check", () => {
    const r = readRetime({ ...rowFor("size-ma"), cause_fit: { verdict: "fits", reason: "x" } })!;
    expect(r.cause_fit).toBeNull();
  });
});

describe("brief_retimes: words", () => {
  it("gives the retime in ET, like the rest of the page", () => {
    expect(etDateTime("2024-10-12T11:02:00Z")).toBe("Oct 12, 2024, 7:02 a.m. ET");
    expect(etDateTime("2024-12-03T21:30:00Z")).toBe("Dec 3, 2024, 4:30 p.m. ET");
    expect(etDateTime("2024-10-12T04:00:00Z")).toBe("Oct 12, 2024, 12:00 a.m. ET");
  });

  it("says the new timing in one sentence", () => {
    expect(timingText(readRetime(rowFor("streak-pep-200d"))!.timing)).toBe("Half the move was in place by 11:05 a.m. ET, later in the morning.");
    expect(timingText({ status: "ok", reached: { p50: "2024-10-11T10:00:00-04:00" }, reached_phase: { p50: "first_30_minutes" } }))
      .toBe("Half the move was in place by 10:00 a.m. ET, in the first 30 minutes.");
    expect(timingText({ status: "ok", reached: { p50: "2024-10-11T13:15:00-04:00" }, reached_phase: { p50: "afternoon" } }))
      .toBe("Half the move was in place by 1:15 p.m. ET, in the afternoon.");
    expect(timingText({ status: "ok", reached: { p50: "overnight" } })).toBe("Half the move was already in place at the open: it came overnight.");
    expect(timingText({ status: "small_move", reason: "the move was under 1%" })).toBe("Too small to time: the move was under 1%.");
    expect(timingText({ status: "unavailable", reason: "PEP: no 5-minute bars stored" })).toBe("Timing still unavailable: PEP: no 5-minute bars stored.");
    expect(timingText({ applicable: false, reason: "a 200-day streak has no single day to time" })).toBe("Not timed: a 200-day streak has no single day to time.");
  });

  it("words the cause check only for a verdict it knows", () => {
    expect(causeFitText({ verdict: "fits", reason: "a cause before the open, and 41% of the move came overnight" }))
      .toBe("Checked again with the new timing: the brief’s cause fits this timing (a cause before the open, and 41% of the move came overnight).");
    expect(causeFitText({ verdict: "too_late" })).toBe("Checked again with the new timing: most of the move came before the brief’s cause.");
    expect(causeFitText({ verdict: "something_new", reason: "x" })).toBeNull();
    expect(causeFitText(null)).toBeNull();
    // A reason that isn't text is left out, never called on.
    expect(causeFitText({ verdict: "fits", reason: 3 as unknown as string })).toBe("Checked again with the new timing: the brief’s cause fits this timing.");
  });
});

describe("brief_retimes: the card panel", () => {
  const writtenFor = (id: string) => {
    const r = (rendered as unknown as { briefs: WrittenRow[] }).briefs.find((b) => b.date === DATE)!.rendered!;
    return { card: r.cards.find((c) => c.id === id)!, sources: r.sources };
  };
  const panel = (id: string, retime: Retime | null, written = true) => renderToStaticMarkup(
    <CardDetail card={cardOf(id)} rank={1} status="stats_only" date={DATE} retime={retime} written={written ? writtenFor(id) : undefined} />,
  );

  it("puts the later timing beside the move, after the brief's own words", () => {
    const html = panel("streak-pep-200d", readRetime(rowFor("streak-pep-200d")));
    const numbers = html.slice(html.indexOf('data-testid="card-numbers"'));
    expect(numbers).toContain('data-testid="card-retime"');
    expect(text(numbers)).toContain(
      "Timed later, from bars published after the brief, on Oct 12, 2024, 7:02 a.m. ET. Half the move was in place by 11:05 a.m. ET, later in the morning.",
    );
    expect(html).toContain('dateTime="2024-10-12T11:02:00Z"');
    // The brief's own text is still there, unchanged, before the note.
    expect(html.indexOf('data-testid="what-happened"')).toBeLessThan(html.indexOf('data-testid="card-retime"'));
  });

  it("the cause check sits with the explanation, behind the gate, and only beside a written cause", () => {
    const r = readRetime(rowFor("streak-pep-200d"))!;
    const html = panel("streak-pep-200d", r);
    expect(html).toContain('data-testid="card-retime-fit"');
    // In the "Why it moved" section, behind the gate, which now comes after the move and the call.
    const why = html.indexOf('data-testid="card-why"');
    expect(why).toBeGreaterThan(html.indexOf('data-testid="card-numbers"'));
    expect(html.indexOf('data-testid="card-retime-fit"')).toBeGreaterThan(why);
    expect(panel("streak-pep-200d", r, false)).not.toContain("card-retime-fit");
    expect(panel("streak-pep-200d", { ...r, cause_fit: null })).not.toContain("card-retime-fit");
  });

  it("a never-served card says what it means for the reader", () => {
    const html = panel("size-ma", readRetime(rowFor("size-ma")));
    expect(text(html)).toContain(`${NEVER_SERVED_TEXT} MA: no 5-minute bars stored.`);
    expect(NEVER_SERVED_TEXT).not.toMatch(/never published/);
    // With no reason, or one that isn't text, the sentence stands alone.
    const r = readRetime(rowFor("size-ma"))!;
    expect(neverServedText({ ...r, timing: { status: "unavailable" } })).toBe(NEVER_SERVED_TEXT);
    expect(neverServedText({ ...r, timing: { status: "unavailable", reason: 7 as unknown as string } })).toBe(NEVER_SERVED_TEXT);
    expect(html).not.toContain("Timed later");
    expect(html).not.toContain("card-retime-fit");
  });

  it("with no retime the panel is as it was", () => {
    const html = panel("streak-pep-200d", null);
    expect(html).not.toContain("card-retime");
    expect(html).toBe(renderToStaticMarkup(
      <CardDetail card={cardOf("streak-pep-200d")} rank={1} status="stats_only" date={DATE} written={writtenFor("streak-pep-200d")} />,
    ));
  });
});

describe("late closes", () => {
  const c = (late: unknown): Completeness => ({ complete: true, late_closes: late as Completeness["late_closes"] });

  it("one line per name, without a run date the shape doesn't carry", () => {
    expect(lateClosesText(c({ names: { HLT: "2026-12-01", CPRT: "2026-12-01" }, reason: "the close the provider lacked" }))).toEqual([
      "CPRT: its close for Dec 1, 2026 arrived a day late and was added.",
      "HLT: its close for Dec 1, 2026 arrived a day late and was added.",
    ]);
  });

  it("nothing when the field is absent, empty or not a map of days", () => {
    expect(lateClosesText(null)).toEqual([]);
    expect(lateClosesText({ complete: true })).toEqual([]);
    expect(lateClosesText(c(null))).toEqual([]);
    expect(lateClosesText(c({ names: {}, reason: "x" }))).toEqual([]);
    expect(lateClosesText(c({ names: ["HLT"] }))).toEqual([]);
    expect(lateClosesText(c({ names: { HLT: "yesterday", "": "2026-12-01" } }))).toEqual([]);
  });
});
