import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOLDS, SCREEN } from "@/components/DataQuality";
import { WHY_BY_CODE } from "@/components/MorningView";

// The page says the analyst's stored reasons in its own words, by their keys. A key or phrase changed there would reach
// a reader as stored, so the two are held together here, read from the analyst's own files. A stopgap: the Web jobs do
// not run on a change to analyst/ alone, so such a change shows only at the next change to web/.
const read = (file: string) => readFileSync(join(__dirname, "../../../analyst/src/mca", file), "utf8");
const changed = (file: string) => `the analyst's words changed: read analyst/src/mca/${file}, then the page's words for them`;
function block(file: string, from: string, to: string): string {
  const src = read(file), at = src.indexOf(from), end = src.indexOf(to, at);
  if (at < 0 || end < 0) throw new Error(changed(file));
  return src.slice(at, end);
}
const sorted = (keys: Iterable<string>) => [...keys].sort();

describe("the analyst's reasons and the page's words for them", () => {
  const QUALITY = "stats/quality.py";

  it("every key a held-back name can have, each with the phrase its sentence begins with", () => {
    const list = block(QUALITY, "\nREASON_PHRASES = (", "\n)");
    // (re.compile(re.escape("no close today")), "no_close"), or a constant's name in place of the phrase.
    const entries = [...list.matchAll(/^ {4}\(re\.compile\((.+)\), "([a-z_]+)"\),$/gm)].map(([, phrase, key]) => ({ phrase: phrase!, key: key! }));
    expect(entries, changed(QUALITY)).toHaveLength(list.split("(re.compile(").length - 1);
    expect(sorted([...Object.keys(SCREEN), ...Object.keys(HOLDS)]), changed(QUALITY)).toEqual(sorted(entries.map((e) => e.key)));
    for (const { phrase, key } of entries.filter((e) => e.key in HOLDS)) {
      const said = /^re\.escape\((?:"(.+)"|([A-Z_]+))\)$/.exec(phrase);
      const text = said?.[1] ?? new RegExp(`^${said?.[2]} = "(.+)"$`, "m").exec(read(QUALITY))?.[1];
      expect(HOLDS[key]!.begins, changed(QUALITY)).toBe(text);
    }
  });

  it("the suspicious-move screen's parts, as it writes them", () => {
    const parts = [...block(QUALITY, "\ndef suspect_moves(", "\n    return pd.DataFrame(rows").matchAll(/reasons\.append\(f?"(.+)"\)$/gm)]
      .map((m) => m[1]!.replace("{SUSPECT_MOVE.get(cls, 0.45):.0%}", "45%").replace("{cls}", "equity_index"));
    expect(parts, changed(QUALITY)).toHaveLength(3);
    for (const [i, key] of ["suspect_move_size", "suspect_split_ratio", "suspect_stale_volume"].entries()) {
      expect(parts[i], changed(QUALITY)).toMatch(SCREEN[key]!.part);
    }
  });

  it("every reason a morning edition can be written by code for has its sentences", () => {
    const file = "morning/contract.py";
    const keys = [...block(file, "\nREASONS = {", "\n}").matchAll(/^ {4}"([a-z_]+)":/gm)].map((m) => m[1]!);
    expect(keys.length, changed(file)).toBeGreaterThan(0);
    expect(sorted(WHY_BY_CODE.keys()), changed(file)).toEqual(sorted(keys));
  });
});
