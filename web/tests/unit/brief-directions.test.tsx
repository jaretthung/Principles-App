import { readFileSync, readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventDetail } from "@/components/EventDetail";
import { directed, explainersOf, joinSteps, readEvent, storedName } from "@/lib/events";
import { askedMarkets, caseFor, notOffered } from "@/lib/step-practice";
import type { ChainStep, DataPack, EventExplainer } from "@/lib/types";
import type { CodeStep, WrittenExplainer } from "@/lib/written";
import { withoutPopovers } from "./text";

/**
 * Each step's usual direction is given in one place, from its stored sign and the stored word of the result. What is
 * stored lacks it in some cases. Read by a brief (its consensus, or the Fed's tone it quotes): a result in line, a
 * step of sign 0, and a held step, which keeps the stand-in's. Read by the day's own data: a held step of sign 0, or
 * one on a result in line.
 */
type Row = { date: string; data_pack: DataPack; rendered?: { explainers?: WrittenExplainer[] } };
const rows = (f: string): Row[] => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8")).briefs;
const DAY = rows("rendered-briefs-v5.json")[0]!;
const SECTION = explainersOf(DAY.data_pack)!;
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

/** An event of the day and its brief, after a change to both. */
function event(id: string, change: (e: EventExplainer, w: WrittenExplainer) => void = () => {}) {
  const e = structuredClone(SECTION.items.find((x) => x.id.startsWith(id))!);
  const w = structuredClone(DAY.rendered!.explainers!.find((x) => x.event === e.id)!);
  change(e, w);
  const r = readEvent(e, SECTION, { explainer: w });
  return { e, r, ways: Object.fromEntries(r.steps.filter((s) => s.instrument).map((s) => [s.instrument, s.expected])) };
}
/** As the analyst's code stores a result it read as in line (consensus.py:669-677, :729, :741). */
const inLine = (label: string) => (_: EventExplainer, w: WrittenExplainer) => {
  w.code!.direction = { word: "inline", label };
  for (const s of w.code!.steps!) Object.assign(s, { expected: null, verdict: "not_judged", verdict_reason: s.expected === null ? "no fixed direction" : "in line: no move expected either way" });
};
const panel = (x: ReturnType<typeof event>) => renderToStaticMarkup(<EventDetail e={x.e} section={SECTION} reading={x.r} />);

describe("the usual direction of each step", () => {
  it("in line with the consensus: little change for every market, and the panel says so", () => {
    const x = event("cpi-", inLine("in line with expectations"));
    expect(x.r.basis).toBe("consensus");
    expect(x.ways).toEqual({ DGS2: "little change", TLT: "little change", UUP: "little change", GLD: "little change", QQQ: "little change", SPY: "little change" });
    const said = text(panel(x));
    expect(said).toContain("This result was neither that nor its opposite, so little change is usual.");
    expect(said.match(/Usual on a result like this: little change\./g)).toHaveLength(6);
    // The move, the verdict and its reason are as stored.
    expect(said).toContain("Usual on a result like this: little change. TLT moved −1.60% , 1.6 times its usual daily swing : not judged: in line: no move expected either way");
    expect(x.r.steps.every((s) => !s.instrument || s.verdict === "not_judged")).toBe(true);
  });

  it("the Fed as expected, by its tone: the same, and the step with no fixed direction keeps having none", () => {
    const x = event("fomc-", inLine("as expected"));
    expect(x.r.basis).toBe("tone");
    expect(x.ways).toEqual({ DGS2: "little change", UUP: "little change", TLT: "no fixed direction", QQQ: "little change", GLD: "little change", SPY: "little change" });
    expect(text(panel(x))).toContain("so little change is usual.");
  });

  it("a step whose price is held back has the direction of its own chain, not the stand-in's", () => {
    // CPI above its stand-in and below the consensus: code keeps the held step as the pack has it, "down" among the others' "up".
    const x = event("cpi-", (e, w) => {
      const tlt = e.chain!.steps.find((s) => s.instrument === "TLT")!;
      Object.assign(tlt, { expected: "down", observed: null, verdict: "not_judged", verdict_reason: "held", held_back: true });
      w.code!.direction = { word: "below", label: "cooler than expected" };
      for (const s of w.code!.steps!) s.expected = s.instrument === "TLT" ? "down" : s.expected === "up" ? "down" : "up";
    });
    expect(x.ways).toEqual({ DGS2: "down", TLT: "up", UUP: "down", GLD: "up", QQQ: "up", SPY: "up" });
    const held = x.r.steps.find((s) => s.instrument === "TLT")!;
    expect(held).toMatchObject({ held_back: true, observed: null, verdict: "not_judged" });
    expect(caseFor(x.r)).toBe("opposite");
    expect(text(panel(x))).toContain("Usual direction on a result like this: up. The price of TLT is held back until confirmed");
  });

  it("the Fed's decision, a price held back: the tone gives that step the direction the day's data could not", () => {
    for (const [word, gold, yields] of [["hawkish", "down", "up"], ["dovish", "up", "down"]] as const) {
      const x = event("fomc-", (e, w) => {
        for (const ins of ["GLD", "DGS2"]) {
          const s = e.chain!.steps.find((x) => x.instrument === ins)!, c = w.code!.steps!.find((x) => x.instrument === ins)!;
          for (const o of [s, c]) Object.assign(o, { expected: null, observed: null, verdict: "not_judged", verdict_reason: "held", held_back: true });
        }
        w.code!.direction!.word = word;
      });
      expect(x.r.basis).toBe("tone");
      expect([x.ways.GLD, x.ways.DGS2, x.ways.TLT], word).toEqual([gold, yields, "no fixed direction"]);
    }
  });

  it("another word, none, or a step with no sign: what is stored stands", () => {
    const steps = SECTION.items.find((x) => x.id.startsWith("cpi-"))!.chain!.steps;
    for (const word of ["mixed", "beat", "miss", "toString", "", null, undefined]) expect(directed(steps, word), String(word)).toEqual(steps);
    const unsigned = steps.map(({ sign: _, ...s }) => s as ChainStep);
    expect(directed(unsigned, "below")).toEqual(unsigned);
    // A step in words only has no direction and gets none.
    expect(directed(steps, "below").filter((s) => !s.instrument)).toEqual(steps.filter((s) => !s.instrument));
    // And where the brief gave nothing to read the result by, the pack's own reading is untouched.
    const own = event("cpi-", (_, w) => { w.code!.consensus = null; w.code!.direction = { word: "inline", label: "in line with expectations" }; });
    expect(own.r.basis).toBe("proxy");
    expect(own.r.steps.map((s) => s.expected)).toEqual(steps.map((s) => s.expected));
  });

  it("read against the day's own stand-in, a held step says what is usual too: little change, or no fixed direction", () => {
    const hold = (s: ChainStep) => Object.assign(s, { expected: null, observed: null, verdict: "not_judged", verdict_reason: "held", held_back: true });
    const section = structuredClone(SECTION);
    const cpi = section.items.find((x) => x.id.startsWith("cpi-"))!, adi = section.items.find((x) => x.kind === "earnings")!;
    // In line with the stand-in, one price held back: code stores "little change" on the others and nothing on it.
    cpi.direction!.word = "inline";
    for (const s of cpi.chain!.steps) if (s.instrument) Object.assign(s, { expected: "little change", verdict: "not_judged", verdict_reason: "in line: no move expected either way" });
    hold(cpi.chain!.steps.find((s) => s.instrument === "TLT")!);
    expect(readEvent(cpi, section).steps.find((s) => s.instrument === "TLT")).toMatchObject({ expected: "little change", held_back: true, observed: null });
    expect(text(renderToStaticMarkup(<EventDetail e={cpi} section={section} />))).toContain("Usual on a result like this: little change. The price of TLT is held back until confirmed");
    // A company's beat, its sector fund held: that step has no fixed direction whatever the result.
    adi.direction!.word = "beat";
    const fund = adi.chain!.steps.find((s) => s.instrument && s.sign === 0)!;
    hold(fund);
    expect(readEvent(adi, section).steps.find((s) => s.instrument === fund.instrument)).toMatchObject({ expected: "no fixed direction", held_back: true });
    expect(text(renderToStaticMarkup(<EventDetail e={adi} section={section} />))).toContain(`This step has no fixed direction. The price of ${fund.instrument} is held back until confirmed`);
  });

  it("the practice page asks what its own steps now say: a result in line, and a market with no fixed direction", () => {
    const cpi = event("cpi-", inLine("in line with expectations")), fed = event("fomc-");
    expect(notOffered(cpi.e, cpi.r, {})).toBeNull();
    expect(askedMarkets(cpi.r, storedName)).toHaveLength(6);
    expect(fed.ways).toEqual({ DGS2: "up", UUP: "up", TLT: "no fixed direction", QQQ: "down", GLD: "down", SPY: "down" });
    expect(askedMarkets(fed.r, storedName).map((m) => m.instrument)).toEqual(["DGS2", "UUP", "TLT", "QQQ", "GLD", "SPY"]);
  });

  it("over every event of every sample, as the day's data has it: each stored direction is given back, and only held steps gain one", () => {
    let events = 0, same = 0;
    const gained: string[] = [];
    const walk = (o: unknown, f: string): void => {
      if (!o || typeof o !== "object") return;
      for (const e of ((o as { event_explainers?: { items?: EventExplainer[] } }).event_explainers?.items ?? [])) {
        if (!e.chain?.steps?.length) continue;
        events++;
        directed(e.chain.steps, e.direction?.word).forEach((s, i) => {
          const was = e.chain!.steps[i]!;
          expect({ ...s, expected: null }).toEqual({ ...was, expected: null });
          if (s.expected === was.expected) same += s.instrument ? 1 : 0;
          else { expect(was, `${f} ${e.id} ${s.instrument}`).toMatchObject({ held_back: true, expected: null }); gained.push(`${f} ${e.id} ${s.instrument}: ${s.expected}`); }
        });
      }
      for (const v of Object.values(o)) walk(v, f);
    };
    for (const f of readdirSync(new URL("../../fixtures/", import.meta.url)).filter((x) => x.endsWith(".json"))) walk(JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8")), f);
    const held = "explainers-held-back-postfix-synthetic.json cpi-2025-06-25";
    expect({ events, same, gained }).toEqual({ events: 51, same: 184, gained: [`${held} TLT: little change`, `${held} SPY: little change`] });
  });

  it("over every sample read by its brief: each stored direction is given back, and the steps without one have none by rule", () => {
    let same = 0, none = 0;
    for (const f of ["events-day-synthetic.json", "rendered-briefs-v5.json", "rendered-briefs-causes.json"]) {
      for (const b of rows(f)) {
        for (const w of b.rendered?.explainers ?? []) {
          const e = explainersOf(b.data_pack)?.items.find((x) => x.id === w.event);
          if (!e?.chain || !w.code?.steps || !["consensus", "tone"].includes(w.code.basis ?? "")) continue;
          const joined = joinSteps(e.chain.steps, w.code.steps as CodeStep[])!, got = directed(joined, w.code.direction!.word);
          got.forEach((s, i) => {
            expect({ ...s, expected: null }).toEqual({ ...joined[i], expected: null });
            if (!s.instrument || joined[i]!.held_back) return;
            if (joined[i]!.expected) { expect(s.expected, `${f} ${w.event} ${s.instrument}`).toBe(joined[i]!.expected); same++; }
            else { expect(s, `${f} ${w.event}`).toMatchObject({ sign: 0, expected: "no fixed direction" }); none++; }
          });
        }
      }
    }
    expect([same, none]).toEqual([44, 4]);
  });
});
