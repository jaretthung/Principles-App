import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import v5 from "@/fixtures/rendered-briefs-v5.json";
import type { Card, DataPack, EventExplainer, EventExplainers } from "@/lib/types";
import { checkWritten, refusedOf, type Rendered, type WrittenRow } from "@/lib/written";
import { CONSENSUS_TODAY_TEXT, PROXY_TODAY_TEXT, REFUSED_TEXT, TONE_TODAY_TEXT, basisTag, explainersOf, joinSteps, readEvent } from "@/lib/events";
import { cardId } from "@/lib/describe";
import { EventDetail } from "@/components/EventDetail";
import { EventsBand } from "@/components/EventsBand";

// The analyst's brief-draft/5 fixture (mca.brief.sample_explainers.v5_fixtures): two rows over one pack,
// "ordinary" and "guard", each stored as the nightly writer stores it.
type Row = WrittenRow & { case: string; data_pack: DataPack };
const rows = (v5 as unknown as { briefs: Row[] }).briefs;
const fresh = (which: string): Row => structuredClone(rows.find((r) => r.case === which)!);
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function check(row: Row) {
  const section = explainersOf(row.data_pack)!;
  const ids = section.items.filter((e) => e.status === "pass").map((e) => e.id);
  return checkWritten(row, row.date, row.data_pack.cards.map((c: Card) => cardId(c)), row.pack_hash, ids);
}

function why(row: Row, edit: (r: Rendered) => void): string {
  edit(row.rendered!);
  const w = check(row);
  return w.state === "withheld" ? w.reasons.join("; ") : w.state;
}

/** One event as the page reads it, with the row's brief. */
function read(row: Row, id: string) {
  const section = explainersOf(row.data_pack)!;
  const w = check(row);
  if (w.state !== "shown") throw new Error(`withheld: ${w.state === "withheld" ? w.reasons.join("; ") : "none"}`);
  const e = section.items.find((x) => x.id.startsWith(id))!;
  const reading = readEvent(e, section, { explainer: w.byEvent.get(e.id), refused: w.refused.get(e.id) });
  return { e, section, reading, sources: w.brief.sources };
}

function panel(row: Row, id: string): string {
  const { e, section, reading, sources } = read(row, id);
  return renderToStaticMarkup(<EventDetail e={e} section={section} reading={reading} sources={sources} />);
}

describe("brief-draft/5: whether it may be shown", () => {
  it("both fixture rows pass, with each event's words and the validator's refusals", () => {
    for (const which of ["ordinary", "guard"]) {
      const w = check(fresh(which));
      expect(w.state, which).toBe("shown");
      if (w.state !== "shown") continue;
      expect([...w.byEvent.keys()]).toEqual([
        "cpi-2026-02-25", "jobs-2026-02-25", "jobless-claims-2026-02-25", "fomc-2026-02-25", "earnings-adi-2026-02-24",
      ]);
      expect(Object.fromEntries(w.refused)).toEqual({ "jobless-claims-2026-02-25": ["consensus"] });
    }
  });

  it("an explainer about an event the pack doesn't have, or one that was withheld, withholds the brief", () => {
    expect(why(fresh("ordinary"), (r) => { r.explainers![0]!.event = "cpi-2026-02-26"; }))
      .toContain(`explainer "cpi-2026-02-26" is not one of the day's events`);
    expect(why(fresh("ordinary"), (r) => { r.explainers![0]!.event = "new-survey-2026-02-25"; }))
      .toContain("is not one of the day's events");
    expect(why(fresh("ordinary"), (r) => { r.explainers!.push(structuredClone(r.explainers![0]!)); }))
      .toContain(`explainer "cpi-2026-02-25" appears twice`);
  });

  it("the writer's own consensus, guidance or tone is never read: a stored one withholds the brief", () => {
    for (const k of ["consensus", "guidance", "fomc_tone"]) {
      expect(why(fresh("ordinary"), (r) => { (r.explainers![1] as unknown as Record<string, unknown>)[k] = { value: 9 }; }))
        .toContain(`carries the writer's own ${k}`);
    }
  });

  it("an accepted value must be whole: a listed source, a quote of at most 40 words and 400 characters, a number, a known direction", () => {
    const cpi = (r: Rendered) => r.explainers![0]!.code!;
    expect(why(fresh("ordinary"), (r) => { cpi(r).consensus!.source = 9; })).toContain("consensus cites a source that is not listed");
    // Whole sentences are quoted: at most 40 words and at most 400 characters, as the analyst's schema has it.
    expect(why(fresh("ordinary"), (r) => { cpi(r).consensus!.quote = "word ".repeat(40); })).toBe("shown");
    expect(why(fresh("ordinary"), (r) => { cpi(r).consensus!.quote = "word ".repeat(41); })).toContain("longer than 40 words");
    expect(why(fresh("ordinary"), (r) => { cpi(r).consensus!.quote = "a".repeat(400); })).toBe("shown");
    expect(why(fresh("ordinary"), (r) => { cpi(r).consensus!.quote = "a".repeat(401); })).toContain("longer than 400 characters");
    expect(why(fresh("ordinary"), (r) => { cpi(r).consensus!.quote = " "; })).toContain("consensus has no quote");
    expect(why(fresh("ordinary"), (r) => { (cpi(r).consensus as unknown as { value: unknown }).value = "0.3"; }))
      .toContain("consensus has no number");
    expect(why(fresh("ordinary"), (r) => { (r.explainers![4]!.code!.guidance as unknown as { direction: string }).direction = "boosted"; }))
      .toContain("guidance has an unknown direction");
    expect(why(fresh("ordinary"), (r) => { (r.explainers![3]!.code!.fomc_tone as unknown as { direction: string }).direction = "hot"; }))
      .toContain("FOMC tone has an unknown direction");
  });

  it("the words are checked like any other text; a source must be about something in the brief", () => {
    expect(why(fresh("ordinary"), (r) => { r.explainers![0]!.what_happened = [{ text: " " }]; }))
      .toContain("says nothing about what happened");
    expect(why(fresh("ordinary"), (r) => { r.explainers![0]!.why_it_mattered[0]!.text = "[?]"; })).toContain("did not render");
    expect(why(fresh("ordinary"), (r) => { r.sources[0]!.about = ["somewhere-else"]; })).toContain("source 1 is about something that is not in the brief");
    expect(why(fresh("ordinary"), (r) => { r.explainers = "none" as unknown as Rendered["explainers"]; })).toContain("explainers are not a list");
  });

  it("a refusal, or a value the verifier couldn't confirm, is read by explainer and key, never by its value", () => {
    expect(Object.fromEntries(refusedOf([
      { where: "explainers.fomc-2026-02-25.fomc_tone", rule: "fomc_tone_refused", detail: "…" },
      { where: "explainers.fomc-2026-02-25.fomc_tone", rule: "fomc_tone_unverified", detail: "…" },
      { where: "explainers.earnings-adi-2026-02-24.guidance", rule: "guidance_unverified" },
      { where: "explainers.cpi-2026-02-25.what_happened", rule: "sourced_claim" },
      { where: "cards.x.reported", rule: "consensus_refused" },
      null,
    ], ["fomc-2026-02-25", "earnings-adi-2026-02-24", "cpi-2026-02-25"]))).toEqual({ "fomc-2026-02-25": ["fomc_tone"], "earnings-adi-2026-02-24": ["guidance"] });
    // Matched on the ids as stored: an id with other characters keeps its notice, and a prefix doesn't steal it.
    expect(Object.fromEntries(refusedOf([
      { where: "explainers.earnings-BRK.B-2026-02-24.guidance", rule: "guidance_refused" },
      { where: "explainers.cpi-2026-02-25.consensus", rule: "consensus_refused" },
      { where: "explainers.unknown-id.consensus", rule: "consensus_refused" },
    ], ["earnings-BRK", "earnings-BRK.B-2026-02-24", "cpi-2026-02-25"]))).toEqual({
      "earnings-BRK.B-2026-02-24": ["guidance"], "cpi-2026-02-25": ["consensus"],
    });
  });

  it("an explainer the independent check withheld: that event reads as the pack gives it; the rest of the brief stands", () => {
    const marks: ((row: Row) => void)[] = [
      (row) => { (row.validator as Record<string, unknown>).withheld_explainers = [{ event: "jobless-claims-2026-02-25", reason: "…" }]; },
      (row) => { (row.validator!.warnings as unknown[]).push({ where: "explainers.jobless-claims-2026-02-25", rule: "explainer_withheld" }); },
      (row) => { (row.validator!.warnings as unknown[]).push({ where: "explainers.jobless-claims-2026-02-25.what_happened", rule: "explainer_withheld" }); },
    ];
    for (const [i, mark] of marks.entries()) {
      const where = `mark ${i}`;
      const row = fresh("ordinary");
      mark(row);
      // Never shown, so its words aren't held to the checks: a broken one doesn't withhold the brief.
      row.rendered!.explainers![2]!.what_happened = [{ text: "[?]" }];
      const w = check(row);
      expect(w.state, where).toBe("shown");
      if (w.state !== "shown") continue;
      expect(w.byEvent.has("jobless-claims-2026-02-25")).toBe(false);
      expect(w.refused.has("jobless-claims-2026-02-25")).toBe(false);
      expect(w.byEvent.has("cpi-2026-02-25")).toBe(true);
      const html = panel(row, "jobless-claims");
      expect(html).not.toContain("event-written");
      expect(html).not.toContain("event-refused");
      expect(html).toContain("event-proxy-note");
    }
    // The independent check failed closed (verifier.ok false): every event reads as the pack gives it.
    const failed = fresh("ordinary");
    (failed.validator as Record<string, unknown>).verifier = { ok: false, model: "m", claims: [], paragraphs: [] };
    (failed.validator as Record<string, unknown>).withheld_explainers = [];
    const f = read(failed, "cpi");
    expect(f.reading.words).toBeNull();
    expect(f.reading.consensus).toBeNull();
    // Ids as bare strings are read too.
    const bare = fresh("ordinary");
    (bare.validator as Record<string, unknown>).withheld_explainers = ["fomc-2026-02-25"];
    expect(read(bare, "fomc").reading.words).toBeNull();
    // Left out of the render altogether: no written row, so the pack's own reading, as before.
    const left = fresh("ordinary");
    (left.validator as Record<string, unknown>).withheld_explainers = [{ event: "fomc-2026-02-25", reason: "…" }];
    left.rendered!.explainers = left.rendered!.explainers!.filter((e) => e.event !== "fomc-2026-02-25");
    const fomc = read(left, "fomc").reading;
    expect(fomc.words).toBeNull();
    expect(fomc.tone).toBeNull();
    // Its id is still checked: one for an event the pack doesn't have withholds the brief.
    const row = fresh("ordinary");
    (row.validator!.warnings as unknown[]).push({ where: "explainers.nope-2026-02-25", rule: "explainer_withheld" });
    row.rendered!.explainers![2]!.event = "nope-2026-02-25";
    expect(check(row).state).toBe("withheld");
  });
});

describe("brief-draft/5: each event as read", () => {
  it("CPI against a validated consensus: code's label and verdicts, the pack's moves and words", () => {
    const { e, reading } = read(fresh("ordinary"), "cpi");
    expect(reading.basis).toBe("consensus");
    expect(reading.direction?.label).toBe("hotter than expected");
    expect(reading.consensus).toMatchObject({ value: 0.3, units: "%", source: 1 });
    expect(reading.steps.map((s) => [s.instrument ?? null, s.verdict ?? null])).toEqual([
      [null, null], ["DGS2", "fits"], ["TLT", "fits"], ["UUP", "against"], ["GLD", "flat"], ["QQQ", "fits"], ["SPY", "fits"],
    ]);
    // The words-only step and every move are the pack's.
    expect(reading.steps[0]).toBe(e.chain!.steps[0]);
    expect(reading.steps.map((s) => s.observed)).toEqual(e.chain!.steps.map((s) => s.observed));
  });

  it("on the guard's day, every step is not judged, with the guard's words", () => {
    const { reading } = read(fresh("guard"), "cpi");
    expect(reading.guard?.fired).toBe(true);
    expect(new Set(reading.steps.filter((s) => s.instrument).map((s) => s.verdict))).toEqual(new Set(["not_judged"]));
    expect(reading.steps[1]!.verdict_reason).toMatch(/^not judged: the day's move is far larger/);
  });

  it("the page enforces a fired guard itself, whatever a step says", () => {
    const row = fresh("guard");
    for (const s of row.rendered!.explainers![0]!.code!.steps!) s.verdict = "fits";
    const { reading } = read(row, "cpi");
    expect(new Set(reading.steps.filter((s) => s.instrument).map((s) => s.verdict))).toEqual(new Set(["not_judged"]));
  });

  it("steps join by instrument: out of order, missing or repeated, the pack's own reading stands", () => {
    const { e } = read(fresh("ordinary"), "cpi");
    const code = fresh("ordinary").rendered!.explainers![0]!.code!.steps!;
    expect(joinSteps(e.chain!.steps, code)).not.toBeNull();
    expect(joinSteps(e.chain!.steps, [code[1]!, code[0]!, ...code.slice(2)])).toBeNull();
    expect(joinSteps(e.chain!.steps, code.slice(1))).toBeNull();
    expect(joinSteps(e.chain!.steps, [...code.slice(0, 5), code[0]!])).toBeNull();
    expect(joinSteps(e.chain!.steps, null)).toBeNull();

    const row = fresh("ordinary");
    row.rendered!.explainers![0]!.code!.steps!.reverse();
    const r = read(row, "cpi").reading;
    expect(r.basis).toBe("proxy");
    expect(r.consensus).toBeNull();
    expect(r.direction?.label).toBe("above the proxy");
  });

  it("no accepted consensus: the proxy, the pack's label and verdicts", () => {
    const row = fresh("ordinary");
    row.rendered!.explainers![0]!.code!.consensus = null;
    expect(read(row, "cpi").reading.basis).toBe("proxy");
    const claims = read(fresh("ordinary"), "jobless-claims").reading;
    expect(claims.basis).toBe("proxy");
    expect(claims.refused).toEqual(["consensus"]);
  });

  it("guidance and the FOMC's tone are read from code, with their quotes", () => {
    expect(read(fresh("ordinary"), "earnings-adi").reading.guidance).toMatchObject({ direction: "raised", source: 4 });
    expect(read(fresh("ordinary"), "fomc").reading.tone).toMatchObject({ direction: "hawkish", source: 3 });
  });

  it("FOMC read against the accepted tone: code's label and verdicts, tagged with the tone", () => {
    const { e, reading } = read(fresh("ordinary"), "fomc");
    expect(e.expectations?.basis).toBe("none");
    expect(reading.basis).toBe("tone");
    expect(reading.consensus).toBeNull();
    expect(reading.direction?.label).toBe("more hawkish than expected");
    const v = Object.fromEntries(reading.steps.filter((s) => s.instrument).map((s) => [s.instrument, s.verdict]));
    expect(v).toEqual({ DGS2: "fits", UUP: "against", TLT: "not_judged", QQQ: "fits", GLD: "flat", SPY: "fits" });
    expect(basisTag(reading, e)).toBe("read against the news’s reading of the Fed’s tone");
  });

  it("FOMC on the guard's day: a tone has no size, so the guard wins and every step is not judged", () => {
    const { reading } = read(fresh("guard"), "fomc");
    expect(reading.basis).toBe("tone");
    expect(reading.guard).toMatchObject({ fired: true, measure: "fomc_tone", value: null });
    expect(new Set(reading.steps.filter((s) => s.instrument).map((s) => s.verdict))).toEqual(new Set(["not_judged"]));
  });

  it("a tone basis without an accepted tone, or steps that don't join: the pack's own reading stands", () => {
    const dropped = fresh("ordinary");
    dropped.rendered!.explainers![3]!.code!.fomc_tone = null;
    expect(read(dropped, "fomc").reading.basis).toBe("none");
    const unjoined = fresh("ordinary");
    unjoined.rendered!.explainers![3]!.code!.steps!.reverse();
    const r = read(unjoined, "fomc").reading;
    expect(r.basis).toBe("none");
    expect(r.direction?.label ?? null).not.toBe("more hawkish than expected");
    expect(new Set(r.steps.filter((s) => s.instrument && s.verdict !== "not_judged").map((s) => s.verdict))).toEqual(new Set());
  });
});

describe("brief-draft/5: the panel and the band", () => {
  it("CPI: the news first, the consensus quoted word for word and cited, verdicts said against it", () => {
    const html = panel(fresh("ordinary"), "cpi");
    const at = (id: string) => html.indexOf(`data-testid="${id}"`);
    expect(at("event-written")).toBeGreaterThan(-1);
    expect(at("event-written")).toBeLessThan(at("event-what"));
    expect(text(html)).toContain("What the news said In this made-up market, core prices rose faster than forecasters expected [1] .");
    expect(text(html)).toContain("Why it mattered: It kept the question of rate cuts open [1] .");
    expect(text(html)).toContain(
      "The consensus forecast was 0.3% , as reported: economists expected core prices to rise 0.3% last month [1]",
    );
    expect(html).toContain('<q class="event-quote">economists expected core prices to rise 0.3% last month</q>');
    expect(html).toContain('href="https://example.com/synthetic/cpi-preview"');
    expect(text(html)).toContain("Hotter than expected");
    expect(text(html)).toContain(CONSENSUS_TODAY_TEXT);
    expect(html).not.toContain("event-proxy-note");
    expect(html).not.toContain('data-testid="event-basis"');
    // Every judged verdict says what it is read against; UUP went the other way.
    expect(text(html)).toContain("went the other way (read against the consensus)");
    expect(html.match(/data-testid="event-step-basis"/g)).toHaveLength(6);
    // Its sources, once each.
    expect(html.match(/data-testid="cause-source"/g)).toHaveLength(1);
  });

  it("on the guard's day: the guard once, no verdict tagged", () => {
    const html = panel(fresh("guard"), "cpi");
    expect(html.match(/data-testid="event-guard"/g)).toHaveLength(1);
    expect(html).not.toContain("event-step-basis");
  });

  it("claims: the proxy as before, and why there is no consensus, without the refused value", () => {
    const html = panel(fresh("ordinary"), "jobless-claims");
    expect(text(html)).toContain(REFUSED_TEXT.consensus);
    expect(text(html)).toContain(PROXY_TODAY_TEXT);
    expect(html).not.toContain("event-consensus");
    expect(text(html)).toContain("(read against the stand-in forecast)");
  });

  it("FOMC: the tone the news read, quoted; ADI: its guidance, quoted, with the estimate it beat", () => {
    expect(text(panel(fresh("ordinary"), "fomc")))
      .toContain("Tone, as the news read it: Hawkish. In this made-up story, investors read the Fed's statement as hawkish, with fewer cuts ahead. [3]");
    // The tone is the basis: it comes before code's reading, the note says so, and judged verdicts carry its tag.
    const fomcHtml = panel(fresh("ordinary"), "fomc");
    expect(fomcHtml.indexOf('data-testid="event-tone"')).toBeLessThan(fomcHtml.indexOf('data-testid="event-direction"'));
    const fomc = text(fomcHtml);
    expect(fomc).toContain("Hawkish. In this made-up story, investors read the Fed's statement as hawkish, with fewer cuts ahead. [3] More hawkish than expected");
    expect(fomc).toContain(TONE_TODAY_TEXT);
    expect(fomc).not.toContain("Not read against anything");
    expect(fomc).not.toContain(PROXY_TODAY_TEXT);
    expect(fomc).toContain("went the other way (read against the news’s reading of the Fed’s tone)");
    const adiHtml = panel(fresh("ordinary"), "earnings-adi");
    // The result first, then the guidance the news reported.
    expect(adiHtml.indexOf('data-testid="event-direction"')).toBeLessThan(adiHtml.indexOf('data-testid="event-guidance"'));
    const adi = text(adiHtml);
    expect(adi).toContain("Guidance: Raised. In this made-up story, ADI raised its outlook for the next quarter above its earlier range. [4]");
    expect(adi).toContain("Guidance is shown as the source states it. It isn’t scored: no verdict below is read against it.");
    expect(adi).toContain("(read against Finnhub's EPS estimate)");
  });

  it("without a brief, the panel is the pack's own and says nothing of the news", () => {
    const row = fresh("ordinary");
    const section = explainersOf(row.data_pack)!;
    const e = section.items.find((x) => x.id.startsWith("cpi"))!;
    const html = renderToStaticMarkup(<EventDetail e={e} section={section} />);
    expect(html).not.toContain("event-written");
    expect(html).not.toContain("event-consensus");
    expect(html).toContain("event-proxy-note");
  });

  it("the band: code's label and the consensus beside the number; the proxy's note only under a proxy", () => {
    const row = fresh("ordinary");
    const section = explainersOf(row.data_pack)! as EventExplainers;
    const readings = new Map(section.items.map((e: EventExplainer) => [e.id, read(row, e.id).reading]));
    const html = renderToStaticMarkup(<EventsBand section={section} date="2026-02-25" readings={readings} />);
    const line = (id: string) => text(html.split(`data-event="${id}"`)[1]!.split("</li>")[0]!);
    expect(line("cpi-2026-02-25")).toContain("Hotter than expected : Core CPI, m/m: 0.39% (consensus 0.3%, previous");
    expect(line("cpi-2026-02-25")).not.toContain("naive proxy");
    expect(line("jobless-claims-2026-02-25")).toContain("naive proxy, not a consensus forecast");
    // What code accepted from the news: ADI's guidance after its result; the Fed's tone on its own line.
    // Guidance stays on the row; the estimate's value goes to the panel (the compact band, the planner 2026-12-03).
    expect(line("earnings-adi-2026-02-24")).toContain("Beat Finnhub's estimate : EPS $2.10 ; guidance raised");
    expect(line("earnings-adi-2026-02-24")).not.toContain("$1.95");
    // FOMC: code's label read against the tone, said once.
    expect(line("fomc-2026-02-25")).toContain("More hawkish than expected , as the news read the Fed’s tone");
    expect(line("fomc-2026-02-25")).not.toContain("tone, as the news read it");
  });
});
