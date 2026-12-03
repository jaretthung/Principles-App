import { describe, expect, it } from "vitest";
import { HIDE_WHY_SCRIPT } from "@/lib/hide-why";

// The head script is sent as text and runs before anything else on the page, so it must stand on its own:
// these run it against a bare stand-in for the document, as the browser would, before the page's code.
function run(stored: Record<string, string>) {
  const attrs = new Set<string>();
  const listeners: string[] = [];
  const env = {
    document: {
      documentElement: {
        setAttribute: (k: string) => attrs.add(k),
        removeAttribute: (k: string) => attrs.delete(k),
        hasAttribute: (k: string) => attrs.has(k),
      },
      addEventListener: (type: string) => listeners.push(type),
    },
    localStorage: { getItem: (k: string) => stored[k] ?? null, setItem: () => undefined },
  };
  new Function("document", "localStorage", HIDE_WHY_SCRIPT)(env.document, env.localStorage);
  return { attrs, listeners };
}

describe("the practice-mode head script", () => {
  it("is self-contained and turns practice mode on unless it was turned off", () => {
    expect(run({}).attrs).toEqual(new Set(["data-js", "data-hide-why"]));
    expect(run({ "mca.hideWhy": "1" }).attrs).toEqual(new Set(["data-js", "data-hide-why"]));
    expect(run({ "mca.hideWhy": "0" }).attrs).toEqual(new Set(["data-js"]));
  });

  it("answers the page's buttons itself until the page's code is running", () => {
    expect(run({}).listeners.sort()).toEqual(["DOMContentLoaded", "click"]);
  });
});
