import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SwingNote } from "@/components/SwingNote";
import { glossaryEntries } from "@/lib/glossary";
import { ADDS_UP_TEXT, ONE_DAY_SWING, movedTimesText, timesText } from "@/lib/swings";
import { withoutPopovers } from "./text";

describe("a move's size against its usual daily swing: one form of words", () => {
  it("one decimal, never a sign, and never none", () => {
    expect([10.93, -3.77, 1, 0.96, 0.05].map((x) => timesText(x))).toEqual(
      ["10.9", "3.8", "1.0", "1.0", "0.1"].map((n) => `${n} times its usual daily swing`));
    for (const x of [0, -0, 0.04, -0.04]) expect(timesText(x)).toBe("under 0.1 times its usual daily swing");
  });

  it("with a verb where the size is all the pack holds, and no direction for one that prints as 0.0", () => {
    expect(movedTimesText(-3.77, ONE_DAY_SWING)).toBe("fell by 3.8 times one day’s usual swing");
    expect(movedTimesText(1)).toBe("rose by 1.0 times its usual daily swing");
    for (const x of [0, 0.04, -0.04]) expect(movedTimesText(x)).toBe("moved by under 0.1 times its usual daily swing");
  });

  it("what it is set against: the same words everywhere, and each path's own year before on the past cases' chart", () => {
    const words = (el: React.ReactElement) => withoutPopovers(renderToStaticMarkup(el)).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    expect(words(<SwingNote />)).toBe("Its usual daily swing is worked out from its past year. Over many years, about two days in three stay within it.");
    expect(renderToStaticMarkup(<SwingNote />)).toContain('data-term-id="usual-daily-swing"');
    // On the practice reply, which has no control: the words alone.
    expect(words(<SwingNote plain />)).toBe(words(<SwingNote />));
    expect(renderToStaticMarkup(<SwingNote plain />)).not.toContain("<button");
    expect(words(<SwingNote paths />)).toBe("Each path’s usual daily swing is worked out from the year before its own day. Over many years, about two days in three stay within it.");
  });

  it("is never called a normal day or a typical day's move, which are other things", () => {
    const own = [ADDS_UP_TEXT, timesText(2), movedTimesText(-2, ONE_DAY_SWING), ...glossaryEntries().filter((e) => e.id === "usual-daily-swing").flatMap((e) => [e.short, e.read ?? ""])];
    for (const t of own) expect(t).not.toMatch(/normal day|typical/i);
    // The old form, a count of swings, is left in no component; the pack's own sentences are not the page's.
    for (const f of readdirSync("components").filter((n) => n.endsWith(".tsx"))) {
      expect(readFileSync(`components/${f}`, "utf8"), f).not.toMatch(/\} usual daily swings|normal day|typical day[’']s move/);
    }
  });
});
