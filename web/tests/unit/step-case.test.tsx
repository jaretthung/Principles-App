import { readFileSync, readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventDetail } from "@/components/EventDetail";
import { readEvent, storedName } from "@/lib/events";
import { IN_LINE, LEAD, PANEL_CASE, TURNED, caseFor, notOffered, shownOf } from "@/lib/step-practice";
import type { ChainStep, EventExplainer, EventExplainers } from "@/lib/types";
import { withoutPopovers } from "./text";

/**
 * An event's steps are stored for one result ("if inflation came in hotter"). On another result the panel says so once,
 * and gives this result's direction before a sentence that is about the other. The case is read from the stored signs
 * by the function the practice page uses, never from the words.
 */
const json = (f: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8"));
const sections = (o: unknown): EventExplainers[] => {
  if (!o || typeof o !== "object") return [];
  const own = (o as { event_explainers?: EventExplainers }).event_explainers;
  return [...(own?.items ? [own] : []), ...Object.entries(o).filter(([k]) => k !== "event_explainers").flatMap(([, v]) => sections(v))];
};
const SECTION = sections(json("event-explainers.json"))[0]!;
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

/** CPI as stored (hotter), its steps turned to another result as the analyst's code would store them. */
function cpi(result: "written" | "opposite" | "neither" | "unread", change: (e: EventExplainer) => void = () => {}): EventExplainer {
  const e = structuredClone(SECTION.items.find((x) => x.id.startsWith("cpi-"))!);
  e.direction!.word = { written: "above", opposite: "below", neither: "inline", unread: null }[result];
  for (const s of e.chain!.steps) {
    if (!s.instrument || result === "written") continue;
    if (result === "neither") Object.assign(s, { expected: "little change", verdict: "not_judged", verdict_reason: "in line: no move expected either way" });
    else if (result === "unread") Object.assign(s, { expected: null, verdict: "not_judged", verdict_reason: "no reading" });
    else Object.assign(s, { expected: s.expected === "up" ? "down" : "up", verdict: s.verdict === "fits" ? "against" : s.verdict === "against" ? "fits" : s.verdict });
  }
  change(e);
  return e;
}
const draw = (e: EventExplainer) => {
  const html = renderToStaticMarkup(<EventDetail e={e} section={SECTION} />);
  const said = /data-testid="event-case">([^<]*)</.exec(html)?.[1] ?? null;
  const lines = [...html.matchAll(/<li data-testid="event-step"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => text(m[1]!));
  return { html, said, lines, tlt: lines.find((l) => l.includes("Long Treasury bond prices fall"))! };
};

describe("the event panel says which result its steps are for", () => {
  it("written for this result: the chain of reasons stays in front, then the direction and the move", () => {
    const { said, lines, tlt } = draw(cpi("written"));
    expect(said).toBe("This result came in that way.");
    expect(lines[0]).toBe("Inflation looks stickier than thought");
    expect(tlt).toMatch(/^Long Treasury bond prices fall ?Usual direction on a result like this: down\. .*TLT.* moved .*: fits the usual direction/);
    expect(lines.join(" ")).not.toContain("On the opposite result");
  });

  it("the opposite result: this result's direction and move first, the stored sentence behind them with its lead", () => {
    const { said, lines, tlt } = draw(cpi("opposite"));
    expect(said).toBe("This result came in the other way, so each step that has a usual direction gives this result’s first.");
    expect(lines[0]).toBe("On the opposite result: Inflation looks stickier than thought");
    expect(tlt).toMatch(/^Usual direction on a result like this: up\. .*TLT.* moved .*: went the other way.*\. On the opposite result: Long Treasury bond prices fall$/);
    // No stored sentence stands without its lead.
    for (const l of lines) expect(l).toContain("On the opposite result: ");
  });

  it("neither: little change is usual, said first", () => {
    const { said, lines, tlt } = draw(cpi("neither"));
    expect(said).toBe(IN_LINE);
    expect(tlt).toMatch(/^Usual on a result like this: little change\. .*TLT.* moved .* In the case above: Long Treasury bond prices fall$/);
    for (const l of lines) expect(l).toContain("In the case above: ");
  });

  it("where the page cannot know: no sentence, no lead, and the order the steps had", () => {
    const unread = cpi("unread"), noSign = cpi("opposite", (e) => { for (const s of e.chain!.steps) delete (s as Partial<ChainStep>).sign; });
    for (const e of [unread, noSign]) {
      const { said, lines, html } = draw(e);
      expect(said).toBeNull();
      expect(html).not.toMatch(/On the opposite result|In the case above/);
      expect(lines.map((l, i) => l.startsWith(e.chain!.steps[i]!.text))).toEqual(lines.map(() => true));
    }
  });

  it("a fired guard on the opposite result: the case is still said, and no step is judged", () => {
    const g = "not judged: the day's move is far larger than a release of this size usually makes";
    const { said, html, lines } = draw(cpi("opposite", (e) => { e.guard = { fired: true, text: g }; }));
    expect(said).toBe(PANEL_CASE.opposite);
    expect(html).not.toMatch(/data-verdict="(fits|against|flat)"/);
    expect(lines.filter((l) => l.includes(g))).toHaveLength(6);
  });

  it("a step that goes on from the one before it takes it in front only behind a lead", () => {
    const joined = (e: EventExplainer) => { e.chain!.steps[2]!.text = "and long bond prices fall"; };
    const at = (r: "written" | "opposite") => draw(cpi(r, joined)).lines[2]!;
    expect(at("written")).toMatch(/^and long bond prices fall/);
    expect(at("opposite")).toMatch(/On the opposite result: The market prices fewer rate cuts or more hikes; the 2-year Treasury yield rises and long bond prices fall$/);
  });

  it("no fixed direction is said once: by the verdict, or by the step where its verdict does not say it", () => {
    const spy = (change: (s: ChainStep) => void) => draw(cpi("written", (e) => {
      const s = e.chain!.steps.find((x) => x.instrument === "SPY")!;
      Object.assign(s, { sign: 0, expected: "no fixed direction", verdict: "not_judged", verdict_reason: "no fixed direction" });
      change(s);
    })).lines.at(-1)!;
    expect(spy(() => {}).match(/no fixed direction/g)).toHaveLength(1);
    expect(spy((s) => Object.assign(s, { held_back: true, observed: null }))).toContain("This step has no fixed direction. The price of");
  });
});

it("the panel and the practice page give the same case, for every stored event that is offered", () => {
  const PRACTICE = { written: null, opposite: TURNED, neither: IN_LINE };
  const said = new Set<string>(), offered = new Set<string>();
  for (const f of readdirSync(new URL("../../fixtures/", import.meta.url)).filter((x) => x.endsWith(".json"))) {
    for (const section of sections(json(f))) for (const e of section.items) {
      const r = readEvent(e, section), which = caseFor(r);
      const html = renderToStaticMarkup(<EventDetail e={e} section={section} reading={r} />);
      const line = /data-testid="event-case">([^<]*)</.exec(html)?.[1] ?? null;
      if (line) said.add(which!);
      expect(line, `${f} ${e.id}`).toBe(which && e.chain && e.status === "pass" ? PANEL_CASE[which] : null);
      if (!e.chain || notOffered(e, r, {}) !== null) continue;
      const asked = r.steps.filter((s) => s.instrument);
      const shown = shownOf(e, r, section, Object.fromEntries(asked.map((s) => [s.instrument!, "up"])), "", storedName);
      expect(which, `${f} ${e.id}`).not.toBeNull();
      expect(shown.turned, `${f} ${e.id}`).toBe(PRACTICE[which!]);
      if (LEAD[which!]) for (const m of shown.markets) expect(m.why).toContain(LEAD[which!]);
      offered.add(which!);
    }
  }
  // The samples hold all three; the one in line is not offered for practice there (tests/unit/step-practice.test.tsx has it).
  expect([...said].sort()).toEqual(["neither", "opposite", "written"]);
  expect([...offered].sort()).toEqual(["opposite", "written"]);
});
