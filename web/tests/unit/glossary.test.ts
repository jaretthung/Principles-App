import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { GLOSSARY, glossaryEntries } from "@/lib/glossary";
import { sourceFiles, termUses } from "./source-scan";
import { CAVEATS } from "../caveats";

const entries = glossaryEntries();
const sentences = (s: string) => s.split(/(?<=[.!?])\s+(?=[A-Z0-9“])/).filter(Boolean);
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Entries no page opens, by the planner's ruling: each is listed on /glossary only. */
const GLOSSARY_ONLY = new Set([
  "percentage-point", "stale",
  // No page names high yield as a term of its own: the strip and the driver heads say "Credit", and the analogs
  // table's "High-yield credit spread" opens the credit spread's entry. Real yields and breakevens are on /principles
  // only; the board has no stable per-principle instrument field and the page does not parse test_spec, so their
  // attachment waits for build's optional id list on board entries (the planner's ruling, 17:25Z).
  "high-yield", "real-nominal", "breakeven",
]);

describe("the glossary: one wording per term", () => {
  it("each short is one sentence of about 25 words or fewer; a read is at most two", () => {
    for (const e of entries) {
      expect(sentences(e.short), e.id).toHaveLength(1);
      expect(words(e.short), e.id).toBeLessThanOrEqual(26);
      if (e.read) expect(sentences(e.read).length, e.id).toBeLessThanOrEqual(2);
    }
  });

  it("a caveat is one whole sentence of its entry's read, verbatim: still one wording", () => {
    for (const e of entries.filter((x) => x.caveat)) {
      expect(sentences(e.caveat!), e.id).toHaveLength(1);
      expect(sentences(e.read ?? ""), e.id).toContain(e.caveat);
    }
  });

  it("every entry with a caveat is listed with the views that must show it, and only those", () => {
    expect(entries.filter((e) => e.caveat).map((e) => e.id).sort()).toEqual(Object.keys(CAVEATS).sort());
    for (const [id, c] of Object.entries(CAVEATS)) expect(c.views.length + (c.stored?.length ?? 0), id).toBeGreaterThan(0);
  });

  it("no entry says one thing makes another happen; only the disclaimer \"not a cause\" names a cause", () => {
    const causal = /\b(cause[sd]?|causing|because|drives?|driven|drove|due to|led to|leads? to|results? in|resulted in|triggers?|triggered|sparked|made|makes|pushed|lifted)\b/i;
    for (const e of entries) {
      for (const t of [e.short, e.read ?? ""]) expect(t.replace(/\bnot a cause\b/g, ""), e.id).not.toMatch(causal);
    }
  });

  it("ids are unique, plain and match /glossary#id; names are unique", () => {
    expect(GLOSSARY.size).toBe(entries.length);
    for (const e of entries) expect(e.id).toMatch(/^[a-z0-9-]+$/);
    expect(new Set(entries.map((e) => e.name.toLowerCase())).size).toBe(entries.length);
  });

  it("no short is written a second time anywhere in the source: a page shows it through the glossary", () => {
    const flat = (s: string) => s.replace(/\s+/g, " ");
    for (const at of sourceFiles().filter((f) => !f.endsWith("lib/glossary.ts"))) {
      const src = flat(readFileSync(at, "utf8"));
      for (const e of entries) {
        // Its opening words are enough to catch a copy, even one reflowed across lines.
        const head = e.short.split(" ").slice(0, 7).join(" ");
        expect(src.includes(head), `${at} repeats the "${e.id}" entry`).toBe(false);
      }
    }
  });

  it("every term a page names exists, and every entry is used on a page or listed as glossary-only", async () => {
    const uses = await termUses();
    // The scan reads the code: it finds what it must, or it proves nothing.
    expect(uses.some((u) => u.id === "robust-z" && u.at.endsWith("CardView.tsx"))).toBe(true);
    expect(uses.filter((u) => !GLOSSARY.has(u.id))).toEqual([]);
    const used = new Set(uses.map((u) => u.id));
    for (const e of entries) {
      expect(used.has(e.id) || GLOSSARY_ONLY.has(e.id), `${e.id} is on no page`).toBe(true);
      // A glossary-only entry that a page starts to use comes off the list.
      expect(used.has(e.id) && GLOSSARY_ONLY.has(e.id), `${e.id} is used: take it off the list`).toBe(false);
    }
  });
});
