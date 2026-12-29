import { describe, expect, it } from "vitest";
import fixture from "@/fixtures/briefs.json";
import { MAX_MOVERS, QUIZ_PROMPTS, quizFacts, quizQuestion } from "@/lib/tutor/facts";
import type { DataPack } from "@/lib/types";

const packs = (fixture as unknown as { briefs: { data_pack: DataPack }[] }).briefs.map((b) => b.data_pack);

describe("a quiz's facts come only from the allowlist", () => {
  it("every fixture pack: only date, verdict, moves (ticker, return, z) and the calendar's numbers", () => {
    for (const p of packs) {
      const f = quizFacts(p);
      expect(Object.keys(f).sort()).toEqual(["chance", "date", "events", "glance", "movers"]);
      expect(f.date).toBe(p.date);
      for (const m of [...f.glance, ...f.movers]) expect(Object.keys(m).sort()).toEqual(["return", "ticker", "z"]);
      expect(f.movers.length).toBeLessThanOrEqual(MAX_MOVERS);
    }
  });

  it("never carries cause text, a card's check or label, news or a source URL", () => {
    for (const p of packs) {
      const out = JSON.stringify(quizFacts(p)) + quizQuestion(quizFacts(p));
      for (const c of p.cards ?? []) {
        expect(out).not.toContain(`"${c.check}"`);
        if (c.label.length > 3) expect(out).not.toContain(c.label);
      }
      expect(out).not.toMatch(/https?:\/\//);
      expect(out).not.toContain("cause");
    }
  });

  it("a card's move comes from the same ticker's rarity or glance row", () => {
    const p = packs.find((x) => (x.cards ?? []).length && (x.movers_by_rarity ?? []).length)!;
    const f = quizFacts(p);
    for (const m of f.movers) {
      const row = [...(p.movers_by_rarity ?? []), ...p.glance].find((r) => r.ticker === m.ticker)!;
      expect(m.return).toBe(row.return);
      expect(m.z).toBe(row.z);
    }
  });

  it("the calendar's name, time and numbers, never its source or link", () => {
    const p = {
      ...packs[0]!,
      events_today: [
        { id: "x", event_key: "cpi", name: "CPI", time_et: "08:30", actual: 2.7, expected: 2.6, prior: 2.5, unit: "%", source: "BLS", source_url: "https://www.bls.gov/x" },
        { name: "Fed speaker", time_et: null, actual: null, expected: null },
      ],
    } as unknown as DataPack;
    const f = quizFacts(p);
    expect(f.events).toEqual([
      { name: "CPI", time_et: "08:30", actual: 2.7, expected: 2.6, prior: 2.5, unit: "%" },
      { name: "Fed speaker", time_et: null, actual: null, expected: null, prior: null, unit: null },
    ]);
    const q = quizQuestion(f);
    expect(q).toContain("Data out that day: CPI at 08:30 ET: 2.7%, the estimate before the release was 2.6%; Fed speaker.");
    expect(q).not.toContain("bls");
  });

  it("a company's results: when they came out in words, and whose estimate it was", () => {
    const events_today = [{ name: "MSFT earnings (Q4 2026)", time_et: "amc", actual: 2.1, expected: 1.95, unit: "EPS" }];
    const q = quizQuestion(quizFacts({ ...packs[0]!, events_today } as unknown as DataPack));
    expect(q).toContain("Data out that day: MSFT earnings (Q4 2026) after the close: EPS $2.10, the provider’s estimate was $1.95.");
    const noon = [{ ...events_today[0]!, time_et: "12:00" }, { name: "CPI", time_et: "12:00", unit: "%" }];
    expect(quizQuestion(quizFacts({ ...packs[0]!, events_today: noon } as unknown as DataPack)))
      .toContain("MSFT earnings (Q4 2026) during market hours: EPS $2.10, the provider’s estimate was $1.95; CPI at 12:00 ET.");
  });
});

describe("the question", () => {
  it("states the day and its moves, then the four prompts", () => {
    const f = quizFacts(packs[0]!);
    const q = quizQuestion(f).split("\n");
    expect(q[0]).toMatch(/^\w+day, \w+ \d+, \d{4}\./);
    expect(q.slice(-QUIZ_PROMPTS.length)).toEqual([...QUIZ_PROMPTS]);
    // Confidence has its own input on the panel, so the question doesn't ask for it too.
    expect(q.join("\n")).not.toMatch(/confident/i);
  });
});

describe("a view quiz's question", () => {
  const v = { id: "m1", text: "the jobs data mattered more than the Fed", change_my_mind: "wages cool while yields keep rising", check_by: "2025-01-10", created_at: "2024-12-05T14:04:00+00:00" };

  it("quotes the owner's own words and dates, adds nothing from the data, and doesn't ask for confidence", async () => {
    const { viewQuestion } = await import("@/lib/tutor/facts");
    expect(viewQuestion(v).split("\n")).toEqual([
      "On Thursday, December 5, 2024, you said: “the jobs data mattered more than the Fed”.",
      "You said you’d change your mind if: “wages cool while yields keep rising”.",
      "Your check-by date was Friday, January 10, 2025.",
      "Does the view still hold?",
      "What in the app since then supports it or weakens it?",
    ]);
    expect(viewQuestion({ ...v, change_my_mind: null })).not.toContain("change your mind");
  });

  it("the facts are its words and dates only", async () => {
    const { viewFacts } = await import("@/lib/tutor/facts");
    expect(viewFacts(v)).toEqual({ memory: "m1", text: v.text, change_my_mind: v.change_my_mind, check_by: "2025-01-10", saved: "2024-12-05" });
  });
});
