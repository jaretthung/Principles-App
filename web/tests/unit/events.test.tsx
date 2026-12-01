import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import dev from "@/fixtures/event-explainers.dev.json";
import type { DataPack, EventExplainer, EventExplainers } from "@/lib/types";
import {
  explainersOf, headlineOutcome, moveText, previousText, rowState, sharedText, swingsText, verdictText, withUnits,
} from "@/lib/events";
import { EventsBand } from "@/components/EventsBand";
import { EventDetail } from "@/components/EventDetail";
import { MINUS } from "@/lib/format";

// Built by the analyst's explainers.build on its synthetic test panel (see the fixture's note).
const section = (dev as unknown as { event_explainers: EventExplainers }).event_explainers;
const date = (dev as unknown as { date: string }).date;
const item = (id: string) => section.items.find((e) => e.id.startsWith(id))!;
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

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
    expect(headlineOutcome(item("cpi"))).toBe("Core CPI, m/m: 0.4% (previous 0.3%)");
    expect(headlineOutcome(item("jobs"))).toBe("Payrolls, monthly change: 250 thousand (previous 150 thousand)");
    expect(headlineOutcome(item("jobless-claims"))).toBeNull();
    expect(headlineOutcome(item("fomc"))).toBeNull();
    expect(headlineOutcome(item("new-thing"))).toBeNull();
    expect(headlineOutcome(item("earnings-nvda"))).toBe("EPS $0.80; Finnhub's EPS estimate $0.95");
    expect(headlineOutcome(item("earnings-txn"))).toBe("EPS not out yet; Finnhub's EPS estimate $1.50");
  });

  it("a revised previous number says so; units and moves as the pack gives them", () => {
    const r = { ...item("cpi").outcome!.rows![1]!, previous: 0.3, previous_now: 0.2, revision: -0.1 };
    expect(previousText(r)).toBe("0.3%, revised to 0.2%");
    expect(withUnits(-1250.5, "thousands")).toBe(`${MINUS}1,250.5 thousand`);
    expect(moveText({ move: 12, units: "bp", swings: 2.38 })).toBe("+12.0 bp");
    expect(moveText({ move: -2, units: "%", swings: -2.02 })).toBe(`${MINUS}2.00%`);
    expect(swingsText({ move: -2, units: "%", swings: -2.02 })).toBe(`${MINUS}2.0 usual daily swings`);
    expect(verdictText("flat", null, 0.5)).toBe("flat: under 0.5 of a usual daily swing");
    expect(verdictText("not_judged", "no fixed direction")).toBe("not judged: no fixed direction");
  });

  it("states: withheld, pending, reacted; a shared session names the others", () => {
    expect(rowState(item("new-thing"))).toBe("withheld");
    expect(rowState(item("earnings-txn"))).toBe("pending");
    expect(rowState(item("cpi"))).toBe("reacted");
    expect(sharedText(item("fomc"), section.items)).toMatch(/^The same session also reacted to Consumer prices \(CPI\), October 2026, .* so the moves cannot be put down to this event alone\.$/);
  });
});

describe("events today: the band", () => {
  const html = renderToStaticMarkup(<EventsBand section={section} date={date} />);

  it("lists each event with the pack's label and what came out, opening its panel", () => {
    expect(html.match(/data-testid="event-row"/g)).toHaveLength(section.items.length);
    const t = text(html);
    expect(t).toContain("Above the proxy : Core CPI, m/m: 0.4% (previous 0.3%) (naive proxy, not a consensus forecast)");
    expect(t).toContain("Missed Finnhub's estimate : EPS $0.80; Finnhub's EPS estimate $0.95");
    expect(t).toContain("after the close, reacts next session");
    expect(t).toContain("Not shown: no glossary entry for this event.");
    expect(html).toContain(`href="/days/${date}?event=cpi-${date}"`);
  });

  it("shows the day's moves once, for the day, never under an event", () => {
    expect(html.match(/data-testid="day-moves"/g)).toHaveLength(1);
    expect(text(html)).toContain("2-year Treasury yield (DGS2) +12.0 bp +2.4");
  });

  it("a day with no event says so", () => {
    const none = renderToStaticMarkup(<EventsBand section={{ ...section, items: [], note: "no event reacted today", more_earnings: 0 }} date={date} />);
    expect(text(none)).toBe("No event reacted today.");
    const bare = renderToStaticMarkup(<EventsBand section={{ ...section, items: [], note: null }} date={date} />);
    expect(text(bare)).toBe("No scheduled release or tracked company result reacted today.");
  });
});

describe("events today: the panel", () => {
  const render = (e: EventExplainer) => renderToStaticMarkup(<EventDetail e={e} section={section} />);

  it("CPI: the numbers as first printed, read against the proxy, each step with its move, the caveat", () => {
    const html = render(item("cpi"));
    const t = text(html);
    expect(t).toContain("Read against a proxy, 0.3% (mean of the last 3 first prints): a naive proxy, not a consensus forecast.");
    expect(t).toContain("Above the proxy : hotter than the average of the last 3 releases");
    expect(t).toContain("2-year Treasury yield moved +12.0 bp ( +2.4 usual daily swings ):");
    expect(html.match(/data-verdict="fits"/g)!.length).toBeGreaterThan(0);
    expect(t).toContain("Fits or not, this does not show the release caused the move.");
  });

  it("earnings: EPS against Finnhub's estimate, named and linked; the run-up before; pending has no moves", () => {
    const t = text(render(item("earnings-adi")));
    expect(t).toContain("EPS $2.10 Finnhub's EPS estimate $1.95 ( Finnhub earnings calendar )");
    expect(t).toContain("Over the 20 sessions before it, the stock moved");
    const p = render(item("earnings-txn"));
    expect(text(p)).toContain("EPS not out yet");
    expect(p).toContain('data-testid="event-pending"');
    expect(p).not.toMatch(/moved <span class="num">/);
  });

  it("FOMC and an unread release say nothing was read; usually_small is said as a fact", () => {
    expect(text(render(item("fomc")))).toContain("No number is read by code for this event.");
    const claims = text(render(item("jobless-claims")));
    expect(claims).toContain("Not read against anything: the headline was not read: not tracked.");
    expect(claims).toContain("Markets rarely move much on this release.");
  });

  it("a withheld event shows only why", () => {
    const html = render(item("new-thing"));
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
