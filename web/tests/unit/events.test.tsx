import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import dev from "@/fixtures/event-explainers.json";
import type { DataPack, EventExplainer, EventExplainers } from "@/lib/types";
import {
  explainersOf, headlineOutcome, moveText, previousText, readingAfter, rowState, sharedText, swingsText, usuallyText, verdictText, withUnits,
} from "@/lib/events";
import { EventsBand } from "@/components/EventsBand";
import { EventDetail } from "@/components/EventDetail";
import { MINUS } from "@/lib/format";

// The analyst's synthetic fixture, built by explainers.build and surprises.build (see its note).
const section = (dev as unknown as { event_explainers: EventExplainers }).event_explainers;
const date = (dev as unknown as { date: string }).date;
const item = (id: string) => section.items.find((e) => e.id.startsWith(id))!;
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/**
 * The text exempt from the wording rule: the general rule (chain.if), the
 * steps and the glossary, which describe what usually happens, not today; and for earnings, the
 * pack's label, which names Finnhub. Everything about today stays under the rule.
 */
function exempt(e: EventExplainer): string[] {
  const g = e.glossary;
  // The glossary is general too: what the event is, the same every time it happens.
  const out = [e.chain?.if ?? "", ...(e.chain?.steps ?? []).map((s) => s.text),
    ...(g ? [g.what, g.who, g.when, g.why, ...g.watch] : [])];
  if (e.kind === "earnings" && e.expectations?.basis === "provider_estimate") out.push(e.direction?.label ?? "");
  return out.filter(Boolean).sort((x, y) => y.length - x.length);
}

function ownWords(html: string, e: EventExplainer): string {
  let t = text(html);
  for (const s of exempt(e)) {
    t = t.split(s).join(" ");
    t = t.split(s[0]!.toUpperCase() + s.slice(1)).join(" ");
  }
  // The schema's own basis note denies a consensus; saying so is not claiming one.
  return t.split("not a consensus forecast").join(" ");
}

describe("events today: words", () => {
  it("reads the section only when it built", () => {
    expect(explainersOf({ event_explainers: section } as unknown as DataPack)).toBe(section);
    expect(explainersOf({ event_explainers: { ...section, error: "failed" } } as unknown as DataPack)).toBeNull();
    expect(explainersOf({} as DataPack)).toBeNull();
  });

  it("says what came out in a few words, from the pack's numbers only", () => {
    expect(headlineOutcome(item("cpi"))).toBe("Core CPI, m/m: 0.39% (previous 0.2%, revised to 0.26%)");
    expect(headlineOutcome(item("jobs"))).toBe("Payrolls, monthly change: 260 thousand (previous 178.3 thousand, revised to 180.5 thousand)");
    expect(headlineOutcome(item("jobless-claims"))).toBe("Initial jobless claims: 246,000 claims (previous 203,510 claims, revised to 199,025 claims)");
    expect(headlineOutcome(item("fomc"))).toBeNull();
    expect(headlineOutcome(item("new-survey"))).toBeNull();
    expect(headlineOutcome(item("earnings-adi"))).toBe("EPS $2.10; Finnhub's EPS estimate $1.95");
    expect(headlineOutcome(item("earnings-txn"))).toBe("EPS not out yet; Finnhub's EPS estimate $1.21");
  });

  it("a revised previous number says so; units and moves as the pack gives them", () => {
    const r = { ...item("cpi").outcome!.rows![1]!, previous: 0.3, previous_now: 0.2, revision: -0.1 };
    expect(previousText(r)).toBe("0.3%, revised to 0.2%");
    expect(withUnits(-1250.5, "thousands")).toBe(`${MINUS}1,251 thousand`);
    expect(moveText({ move: 12, units: "bp", swings: 2.38 })).toBe("+12.0 bp");
    expect(moveText({ move: -2, units: "%", swings: -2.02 })).toBe(`${MINUS}2.00%`);
    expect(swingsText({ move: -2, units: "%", swings: -2.02 })).toBe("2.0 times its usual daily swing");
    expect(swingsText({ move: 0.8, units: "%", swings: 1 })).toBe("1.0 times its usual daily swing");
    expect(swingsText({ move: 0.8, units: "%", swings: null })).toBeNull();
    expect(verdictText("flat", null, 0.5)).toBe("flat: under 0.5 times its usual daily swing");
    expect(verdictText("not_judged", "no fixed direction")).toBe("not judged: no fixed direction");
  });

  it("numbers keep no more precision than a release has; a step's direction is a sentence", () => {
    expect(withUnits(203509.938, "claims")).toBe("203,510 claims");
    expect(withUnits(178.255, "thousands")).toBe("178.3 thousand");
    expect(withUnits(0.207, "%")).toBe("0.21%");
    expect(withUnits(4.3, "%")).toBe("4.3%");
    expect(usuallyText("up")).toBe("Usual direction on a result like this: up.");
    expect(usuallyText("little change")).toBe("Usual on a result like this: little change.");
    expect(usuallyText("no fixed direction")).toBe("This step has no fixed direction.");
    expect(usuallyText(null)).toBeNull();
  });

  it("states: withheld, pending, reacted; a shared session names the others", () => {
    expect(rowState(item("new-survey"))).toBe("withheld");
    expect(rowState(item("earnings-txn"))).toBe("pending");
    expect(rowState(item("cpi"))).toBe("reacted");
    expect(sharedText(item("fomc"), section.items)).toMatch(/^The same trading day also reacted to Consumer prices \(CPI\), January 2026, .* so the moves cannot be put down to this event alone\.$/);
  });
});

describe("events today: the band", () => {
  const html = renderToStaticMarkup(<EventsBand section={section} date={date} />);

  it("lists each event with the pack's label and what came out, opening its panel", () => {
    expect(html.match(/data-testid="event-row"/g)).toHaveLength(section.items.length);
    const t = text(html);
    expect(t).toContain("Above the stand-in : Core CPI, m/m: 0.39% (previous 0.2%, revised to 0.26%) (simple stand-in, not a consensus forecast)");
    expect(t).toContain("Mixed : Payrolls, monthly change: 260 thousand");
    // The compact band (the planner, 2026-12-03): the estimate's value is in the panel, not on the row.
    expect(t).toContain("Beat Finnhub's estimate : EPS $2.10");
    expect(t).not.toContain("Finnhub's EPS estimate $1.95");
    expect(t).toContain("Texas Instruments (TXN) quarterly results, Q4 2025 · after the close, reacts next trading day EPS not out yet");
    expect(t).toContain("1 more company result on this day, not listed.");
    expect(t).toContain("after the close, reacts next trading day");
    expect(t).toContain("Not shown: no glossary entry for this event.");
    expect(html).toContain(`href="/days/${date}?event=cpi-${date}"`);
  });

  it("shows the day's moves once, for the day, never under an event", () => {
    expect(html.match(/data-testid="day-moves"/g)).toHaveLength(1);
    expect(text(html)).toContain("2-year Treasury yield (DGS2) +12.0 bp +2.6");
  });

  it("a day with no event says so", () => {
    const none = renderToStaticMarkup(<EventsBand section={{ ...section, items: [], note: "no event reacted today", more_earnings: 0 }} date={date} />);
    expect(text(none)).toBe("No scheduled release or tracked company result reacted on this day.");
    const bare = renderToStaticMarkup(<EventsBand section={{ ...section, items: [], note: null }} date={date} />);
    expect(text(bare)).toBe("No scheduled release or tracked company result reacted on this day.");
  });
});

describe("events today: the panel", () => {
  const render = (e: EventExplainer) => renderToStaticMarkup(<EventDetail e={e} section={section} />);

  it("CPI: the numbers as first printed, read against the proxy, each step with its move, the caveat", () => {
    const html = render(item("cpi"));
    const t = text(html);
    expect(t).toContain("Read against 0.2% (mean of the last 3 first prints): a simple stand-in, not a consensus forecast.");
    expect(t).toContain("0.21%, revised to 0.27%");
    expect(t).toContain("Above the stand-in : hotter than the average of the last 3 releases");
    expect(t).toContain("2-year Treasury yield moved +12.0 bp , 2.6 times its usual daily swing :");
    expect(html.match(/data-verdict="fits"/g)!.length).toBe(3 + 1);
    expect(html).toContain('data-verdict="against"');
    expect(html).toContain('data-verdict="flat"');
    expect(t).toContain("Fits or not, this does not show the release caused the move.");
  });

  it("the basis line names the figure once: by the stored note, old or new, or by the page's words when there is none", async () => {
    const { STAND_IN_NOTE } = await import("@/lib/surprises");
    const cpi = item("cpi");
    const basis = (e: EventExplainer) => text(render(e).match(/<p data-testid="event-basis">(.*?)<\/p>/s)?.[1] ?? "");
    const withEx = (ex: Partial<NonNullable<EventExplainer["expectations"]>>) => ({ ...cpi, expectations: { ...cpi.expectations!, ...ex } });
    expect(STAND_IN_NOTE).toBe("simple stand-in, not a consensus forecast");
    expect(basis(withEx({ note: STAND_IN_NOTE }))).toBe(`Read against 0.2% (mean of the last 3 first prints): a ${STAND_IN_NOTE}.`);
    for (const note of [null, "", "  "]) {
      expect(basis(withEx({ note })), String(note)).toBe(`Read against 0.2% (mean of the last 3 first prints): a ${STAND_IN_NOTE}.`);
    }
    expect(basis(withEx({ proxy_rule: null }))).toBe("Read against 0.2%: a simple stand-in, not a consensus forecast.");
    for (const e of [withEx({}), withEx({ note: null }), withEx({ note: STAND_IN_NOTE })]) expect(basis(e)).not.toMatch(/forecast.*forecast/);
  });

  it("earnings: EPS against Finnhub's estimate, named and linked; the run-up before; pending has no moves", () => {
    const t = text(render(item("earnings-adi")));
    expect(t).toContain("EPS $2.10 Finnhub's EPS estimate $1.95 ( Finnhub earnings calendar )");
    expect(t).toMatch(/Over the 20 trading days before it, the stock moved [+−][\d.]+% , [\d.]+ times its usual swing over 20 trading days \./);
    const p = render(item("earnings-txn"));
    expect(text(p)).toContain("EPS not out yet");
    expect(p).toContain('data-testid="event-pending"');
    expect(p).not.toMatch(/moved <span class="num">/);
  });

  it("FOMC says nothing was read; usually_small is said as a fact; a step with no fixed direction is not judged", () => {
    expect(text(render(item("fomc")))).toContain("No number is read by code for this event.");
    const claims = text(render(item("jobless-claims")));
    expect(claims).toContain("Markets rarely move much on this release.");
    expect(claims).toContain("SPY moved −1.20% , 1.3 times its usual daily swing : not judged: no fixed direction .");
    // Said once: the verdict says it.
    expect(claims).not.toContain("This step has no fixed direction");
  });

  it("the size guard is printed once at the top of the chain, as given; none on an ordinary day", () => {
    const g = "Not judged: the day's move is far larger than a release of this size usually makes, so another cause likely dominates.";
    const html = render({ ...item("cpi"), guard: { fired: true, text: g } });
    expect(html.match(/data-testid="event-guard"/g)).toHaveLength(1);
    expect(text(html)).toContain(g);
    expect(html.indexOf('data-testid="event-guard"')).toBeLessThan(html.indexOf('data-testid="event-rule"'));
    expect(render(item("cpi"))).not.toContain("event-guard");
    expect(render({ ...item("cpi"), guard: null })).not.toContain("event-guard");
  });

  it("a withheld event shows only why", () => {
    const html = render(item("new-survey"));
    expect(text(html)).toContain("Not shown: no glossary entry for this event.");
    expect(html).not.toContain("event-chain");
  });

  it("the general rule is marked as such, and under a proxy the note sits before today's verdicts", () => {
    const html = render(item("cpi"));
    const at = (id: string) => html.indexOf(`data-testid="${id}"`);
    expect(text(html)).toContain("The usual chain, in general");
    expect(at("event-rule")).toBeLessThan(at("event-proxy-note"));
    expect(at("event-proxy-note")).toBeLessThan(at("event-step"));
    expect(render(item("earnings-adi"))).not.toContain("event-proxy-note");
  });

  it("the page's own words, and the pack's words about today, never say expected, consensus, beat or missed", () => {
    for (const e of section.items) {
      const own = ownWords(render(e), e) + " " + ownWords(renderToStaticMarkup(<EventsBand section={{ ...section, items: [e] }} date={date} />), e);
      expect(own, e.id).not.toMatch(/\b(expected|expectations?|consensus|beat|missed)\b/i);
    }
  });
});

describe("the verdict's word before its sentence", () => {
  it("a jobs report whose two numbers disagree says \"mixed\" once", () => {
    const e = item("jobs");
    expect(e.direction).toMatchObject({ label: "mixed", reading: "mixed: payrolls and the unemployment rate point different ways" });
    const line = renderToStaticMarkup(<EventDetail e={e} section={section} date={date} />).match(/<p data-testid="event-direction">([\s\S]*?)<\/p>/)![1]!;
    expect(text(line)).toMatch(/^Mixed : payrolls and the unemployment rate point different ways \(/);
  });

  it("only the very label it prints, with its colon, whatever the case", () => {
    expect(readingAfter("mixed", "MIXED:  payrolls")).toBe("payrolls");
    expect(readingAfter("Mixed", "mixed: payrolls")).toBe("payrolls");
    // Nothing left to say after it, or the label over again.
    expect(readingAfter("mixed", "mixed: ")).toBeNull();
    expect(readingAfter("mixed", "mixed")).toBeNull();
    expect(readingAfter("mixed", null)).toBeNull();
    // Anything else stands whole.
    for (const s of ["mixed signals: payrolls rose", "unmixed: payrolls", "hotter than the previous release", "payrolls were mixed: see below"])
      expect(readingAfter("mixed", s)).toBe(s);
    expect(readingAfter("above the stand-in", "mixed: payrolls")).toBe("mixed: payrolls");
    expect(readingAfter("in line with the stand-in", "in line with the previous release")).toBe("in line with the previous release");
  });
});
