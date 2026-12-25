import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataQuality, HOLDS, SCREEN } from "@/components/DataQuality";
import { WHY_BY_CODE } from "@/components/MorningView";

// The page says the analyst's stored reasons in its own words, by their keys. A key or phrase changed there would reach
// a reader as stored, so the two are held together here, through the one file the analyst writes them to and tests
// against its own code (analyst/src/mca/reason_words.py). The Web jobs run when that file changes.
type Held = { key: string; phrase?: string; screen: boolean; sentences: string[] };
const FILE = join(__dirname, "../../../analyst/fixtures/reason-words.json");
const words = JSON.parse(readFileSync(FILE, "utf8")) as { held_back: Held[]; other: string; morning: { reason: string; text: string }[] };
const CHANGED = "the analyst's words changed: read analyst/fixtures/reason-words.json, then the page's words for them";
const sorted = (keys: Iterable<string>) => [...keys].sort();
const keysOf = (rows: Held[]) => sorted(rows.map((r) => r.key));

describe("the analyst's reasons and the page's words for them", () => {
  const screen = words.held_back.filter((r) => r.screen), holds = words.held_back.filter((r) => !r.screen);

  it("every key a held-back name can have is in the list it belongs to, and the key for none of them in neither", () => {
    expect(sorted(Object.keys(SCREEN)), CHANGED).toEqual(keysOf(screen));
    expect(sorted(Object.keys(HOLDS)), CHANGED).toEqual(keysOf(holds));
    expect(words.held_back.map((r) => r.key)).not.toContain(words.other);
  });

  it("every other reason begins with the phrase the page looks for", () => {
    for (const r of holds) expect(HOLDS[r.key]!.begins, CHANGED).toBe(r.phrase);
  });

  it("every stored sentence is said in the page's words, never as stored", () => {
    for (const { key, sentences } of words.held_back) {
      expect(sentences.length, key).toBeGreaterThan(0);
      for (const reason of sentences) {
        const row = { ticker: "XYZ", return: 0.5, reason, reason_keys: [key] };
        const page = renderToStaticMarkup(createElement(DataQuality, { rows: [row] })).replaceAll("&#x27;", "'");
        expect(page, `${CHANGED}: ${reason}`).not.toContain(reason);
        const said = key in SCREEN ? SCREEN[key]!.words : HOLDS[key]!.words;
        if (said !== null) expect(page, `${CHANGED}: ${reason}`).toContain(said);
      }
    }
  });

  it("every reason a morning edition can be written by code for has its sentences, the first as stored", () => {
    expect(sorted(WHY_BY_CODE.keys()), CHANGED).toEqual(sorted(words.morning.map((m) => m.reason)));
    for (const { reason, text } of words.morning) {
      const stored = `${WHY_BY_CODE.get(reason)![0]} This edition was written by code from stored data: yesterday’s close and today’s calendar.`;
      expect(stored.replaceAll("’", "'"), CHANGED).toBe(text);
    }
  });
});
