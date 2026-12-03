import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { GLOSSARY, glossaryEntries } from "@/lib/glossary";
import { sourceFiles, termUses } from "./source-scan";

const entries = glossaryEntries();
const sentences = (s: string) => s.split(/(?<=[.!?])\s+(?=[A-Z0-9“])/).filter(Boolean);
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Entries the pages do not open yet: the industries and principles pages' terms, which the second part of this unit
 * (G2, by page) puts there. The list only shrinks; an entry left here at the end of G2 is glossary-only by ruling.
 */
const NOT_ON_A_PAGE_YET = new Set([
  "days-as-extreme", "r2", "typical-move", "tended-to", "no-detectable-link", "base-rate",
  "hit-rate", "n", "p-value", "ranges", "sides", "vs-spx", "percentage-point", "session", "window", "withheld",
  "provisional", "retimed", "practice-mode", "stale", "old-price-basis",
]);

describe("the glossary: one wording per term", () => {
  it("each short is one sentence of about 25 words or fewer; a read is at most two", () => {
    for (const e of entries) {
      expect(sentences(e.short), e.id).toHaveLength(1);
      expect(words(e.short), e.id).toBeLessThanOrEqual(26);
      if (e.read) expect(sentences(e.read).length, e.id).toBeLessThanOrEqual(2);
    }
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

  it("every term a page names exists, and every entry is used on a page or listed as not yet", async () => {
    const uses = await termUses();
    // The scan reads the code: it finds what it must, or it proves nothing.
    expect(uses.some((u) => u.id === "robust-z" && u.at.endsWith("CardView.tsx"))).toBe(true);
    expect(uses.filter((u) => !GLOSSARY.has(u.id))).toEqual([]);
    const used = new Set(uses.map((u) => u.id));
    for (const e of entries) {
      expect(used.has(e.id) || NOT_ON_A_PAGE_YET.has(e.id), `${e.id} is on no page`).toBe(true);
      // A listed entry that a page has started to use comes off the list.
      expect(used.has(e.id) && NOT_ON_A_PAGE_YET.has(e.id), `${e.id} is used: take it off the list`).toBe(false);
    }
  });
});
