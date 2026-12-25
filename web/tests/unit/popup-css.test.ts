import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// On a closed pop-up this one declaration kept Safari's engine from drawing the page until all of its code had arrived
// (tests/e2e/day-layout.spec.ts opens such a page; this holds the cause on every machine).
describe("the stylesheet's pop-ups", () => {
  it("position-try stands only in rules for an open pop-up", () => {
    const css = readFileSync(join(__dirname, "../../app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(","), body: m[2]! })).filter((r) => /position-try/.test(r.body));
    expect(rules).not.toHaveLength(0);
    for (const s of rules.flatMap((r) => r.selectors)) expect(s).toContain(":popover-open");
  });
});
