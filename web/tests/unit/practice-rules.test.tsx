/**
 * The answer of "Name the usual moves" for EVERY release that can be offered, in each of the three cases a result can
 * be: as the steps are written, the opposite, neither. The steps are the analyst's own, read (never copied) from
 * analyst/src/mca/explainers.toml, because no fixture holds a chain for each release. The Web workflow does not run
 * when that file alone changes: a new rule there is first tested at the next change in web/.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Answer } from "../../components/StepPractice";
import { explainersOf, readEvent } from "../../lib/events";
import { calledOn } from "../../lib/names";
import { RELEASE_NAMES } from "../../lib/principles";
import { DIRECTED_MIN, askedMarkets, notOffered, shownOf } from "../../lib/step-practice";
import type { ChainStep, DataPack, EventExplainer } from "../../lib/types";

type Step = { text: string; instrument?: string; sign?: number };
type Rule = { when: string; steps: Step[] };

const TOML = join(__dirname, "../../../analyst/src/mca/explainers.toml");
const STEP = /^ {2}\{ text = ("(?:[^"\\]|\\.)*")(?:, instrument = "([^"]+)", sign = (-?[01]))? \},$/;

/** The rules' cases and steps alone, in the one form the file writes them. Anything else stops the test: nothing is passed over. */
function rulesOf(toml: string): Map<string, Rule> {
  const rules = new Map<string, Rule>();
  let rule: Rule | null = null, inside = false;
  for (const [i, line] of toml.split("\n").entries()) {
    const at = `explainers.toml line ${i + 1}: ${line}`;
    const head = /^\[([A-Z_]+)\]$/.exec(line);
    if (head) {
      if (inside) throw new Error(`steps not closed before ${at}`);
      rule = { when: "", steps: [] };
      rules.set(head[1]!, rule);
    } else if (inside) {
      if (line === "]") { inside = false; continue; }
      const s = STEP.exec(line);
      if (!s) throw new Error(`a step this test cannot read, ${at}`);
      rule!.steps.push({ text: JSON.parse(s[1]!) as string, ...(s[2] ? { instrument: s[2], sign: Number(s[3]) } : {}) });
    } else if (/^\s*steps\b/.test(line)) {
      if (!rule || !/^steps = \[\]?$/.test(line)) throw new Error(`steps this test cannot read, ${at}`);
      inside = line === "steps = [";
    } else if (rule && line.startsWith("chain_if = ")) rule.when = JSON.parse(line.slice("chain_if = ".length)) as string;
  }
  if (inside) throw new Error("explainers.toml ends inside a list of steps");
  return rules;
}

const toml = readFileSync(TOML, "utf8");
const rules = rulesOf(toml);
const FIXTURES = join(__dirname, "../../fixtures");
const json = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), "utf8")) as unknown;
const day = (json("events-day-synthetic.json") as { briefs: { data_pack: DataPack }[] }).briefs[0]!.data_pack;
const called = calledOn(day);

/** The stored CPI event with another release's steps, read as code reads them (explainers.py _chain): sign times result. */
function eventOf(rule: Rule, result: 1 | -1 | 0) {
  const pack = structuredClone(day);
  const section = explainersOf(pack)!;
  const e = section.items.find((x) => x.event_key === "CPI")!;
  e.direction = { ...e.direction!, word: result > 0 ? "above" : result < 0 ? "below" : "inline" };
  e.chain = { ...e.chain!, if: rule.when, steps: rule.steps.map((s, i): ChainStep => {
    if (!s.instrument) return { text: s.text, instrument: null };
    const sign = s.sign!, up = sign * result > 0;
    // Moves of made-up size, one way and the other by turns, the third under the limit.
    const swings = [1.7, -1.2, 0.3][i % 3]!, units = s.instrument.startsWith("DGS") ? "bp" : "%";
    const judged = sign !== 0 && result !== 0;
    return {
      text: s.text, instrument: s.instrument, instrument_name: s.instrument, kind: units === "bp" ? "yield" : "price", sign,
      expected: sign === 0 ? "no fixed direction" : result === 0 ? "little change" : up ? "up" : "down",
      observed: { move: swings, units, swings } as ChainStep["observed"],
      verdict: !judged ? "not_judged" : Math.abs(swings) < 0.5 ? "flat" : (swings > 0) === up ? "fits" : "against",
      verdict_reason: sign === 0 ? "no fixed direction" : result === 0 ? "in line: no move expected either way" : null,
    };
  }) };
  const r = readEvent(e, section, undefined);
  return { e: e as EventExplainer, r, section, no: notOffered(e, r, pack) };
}

const directed = (rule: Rule) => rule.steps.filter((s) => s.instrument && s.sign !== 0).length;
/** The releases the site knows by name, and of those the ones its own code offers. */
const known = Object.keys(RELEASE_NAMES);
const offered = known.filter((k) => rules.has(k) && eventOf(rules.get(k)!, 1).no === null);

describe("the analyst's rules, as this test reads them", () => {
  it("every release the site knows has a rule with steps, and every rule of a release is one the site knows", () => {
    for (const k of known) expect(rules.get(k)?.steps.length, k).toBeGreaterThan(0);
    // Rules about one company name it by a placeholder; those without steps can never be asked.
    const releases = [...rules].filter(([, r]) => r.steps.length > 0 && !r.steps.some((s) => s.instrument?.startsWith("$"))).map(([k]) => k);
    expect(releases.sort()).toEqual([...known].sort());
    expect(offered).toEqual(known.filter((k) => directed(rules.get(k)!) >= DIRECTED_MIN));
  });

  it("stops at a line it cannot read", () => {
    const odd = (from: string, to: string) => { expect(toml).toContain(from); return () => rulesOf(toml.replace(from, to)); };
    expect(odd('  { text = "The dollar firms", instrument = "UUP", sign = 1 },', '  { text = "The dollar firms", sign = 1, instrument = "UUP" },')).toThrow("a step this test cannot read");
    expect(odd("steps = [\n", "steps = [ # more\n")).toThrow("steps this test cannot read");
    expect(odd("]\n\n[CPI]", "\n[CPI]")).toThrow(/cannot read|not closed/);
  });

  it("where a stored day carries a release, its steps are the file's, word for word", () => {
    const seen = new Set<string>();
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (!o || typeof o !== "object") return;
      const e = o as Partial<EventExplainer>;
      if (typeof e.event_key === "string" && known.includes(e.event_key) && Array.isArray(e.chain?.steps)) {
        seen.add(e.event_key);
        const of = (s: Step | ChainStep) => [s.text, s.instrument ?? null, s.instrument ? s.sign : null];
        expect(e.chain.steps.map(of), e.event_key).toEqual(rules.get(e.event_key)!.steps.map(of));
      }
      Object.values(o).forEach(walk);
    };
    for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith(".json"))) walk(json(f));
    expect([...seen]).toEqual(expect.arrayContaining(["CPI", "JOBS", "JOBLESS_CLAIMS", "JOLTS", "FOMC", "PPI"]));
  });
});

// The page's words themselves, not its constants: without its lead a step says the opposite of what was usual that day.
const CASES = [
  [1, "as written", "", null],
  [-1, "the opposite", "On the opposite result: ", "This result came in the other way, so the usual directions below are the reverse."],
  [0, "neither", "In the case above: ", "This result was neither that nor its opposite, so little change is usual."],
] as const;
const text = (html: string) => html.replace(/<[^>]+>/g, "\n").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replaceAll("&quot;", '"');

describe.each(offered)("%s", (key) => {
  const rule = rules.get(key)!;
  it.each(CASES)("result %i, %s: each stored step once, whole, and never bare where it is not the case", (result, _, lead, turned) => {
    const { e, r, section } = eventOf(rule, result);
    const asked = askedMarkets(r, called);
    const shown = shownOf(e, r, section, Object.fromEntries(asked.map((m) => [m.instrument, "up"])), "", called);
    const page = text(renderToStaticMarkup(<Answer shown={shown} other={null} head={{ current: null }} note={<p>What a swing is</p>} here="/here" back="/event" onAgain={() => {}} />));
    expect(shown.turned).toBe(turned);
    expect(shown.steps).toEqual([]);
    expect(shown.markets).toHaveLength(rule.steps.filter((s) => s.instrument).length);
    expect(shown.rule.startsWith(`If ${rule.when} (`)).toBe(true);
    for (const [i, s] of rule.steps.entries()) {
      const m = shown.markets.find((x) => x.instrument === s.instrument);
      if (!m) { expect(shown.rule).toContain(s.text); continue; }
      const goesOn = /^[a-z]/.test(s.text);
      expect(m.why).toBe(lead + (goesOn ? `${rule.steps[i - 1]!.text} ` : "") + s.text);
      expect(m.why!.slice(lead.length)).toMatch(/^[A-Z]/);
      // Every fact of the row is on the page: the usual word, the move, its size and code's verdict.
      expect(m.how).toMatch(s.sign === 0 ? /^Moved \d/ : result === 0 ? /^Not judged: in line.*\. Moved \d/ : /^(Went the (usual|other) way: \d|Moved by under 0\.5 times.*\(0\.3 times\))/);
      for (const x of [m.label, m.usually, m.day, m.how!, m.why!]) expect(page).toContain(x);
    }
    for (const x of [shown.rule, turned, shown.basis, shown.caveat, "What a swing is"]) if (x) expect(page).toContain(x);
  });
});
