import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MorningTeaser } from "@/components/MorningTeaser";
import type { Teaser } from "@/lib/morning-read";
import { textOf } from "./text";

// The front door's line about the newest briefing, in each state, with the read replaced.
const read = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/morning-read", () => ({ teaser: async () => read.value }));

const DATE = "2024-10-15";
const at = (day: string) => Date.parse(`${day}T12:00:00Z`);
const html = async (t: Teaser | null, day = DATE) => { read.value = t; return renderToStaticMarkup(await MorningTeaser({ now: at(day) })); };
const ready = (h: string) => { const m = h.match(/<p([^>]*)data-testid="morning-teaser-ready"[^>]*>([\s\S]*?)<\/p>/)!; return { attrs: m[1]!, text: textOf(m[2]!) }; };

const link = (h: string) => textOf(h.match(/<a[^>]*data-testid="morning-teaser-link"[^>]*>([\s\S]*?)<\/a>/)![1]!);

beforeEach(() => { read.value = null; });

describe("the home page's line about the newest briefing", () => {
  it("written by code: what the page has, and never that a briefing is ready; shown whether practice mode is on or off", async () => {
    const t = { date: DATE, opener: null, codeOnly: true };
    const today = await html(t);
    expect(ready(today).text).toBe("This morning’s page has markets and the calendar only.");
    expect(textOf(today)).not.toContain("ready");
    // No opener takes its place, so it has no class that hides it with practice mode off.
    expect(ready(today).attrs).not.toContain("mteaser__ready");
    expect(today).toContain('href="/morning"');
    // Nor does the link under it call the page a briefing.
    expect(link(today)).toBe("Open the morning page for Tuesday, October 15, 2024");
    expect(ready(await html(t, "2024-10-16")).text).toBe("The newest page is from Tuesday, October 15, 2024, with markets and the calendar only.");
  });

  it("any other: as before", async () => {
    for (const opener of ["An opener.", null]) {
      const t = { date: DATE, opener, codeOnly: false };
      expect(ready(await html(t)).text).toBe("This morning’s briefing is ready.");
      expect(ready(await html(t, "2024-10-16")).text).toBe("The newest briefing is from Tuesday, October 15, 2024.");
      expect(link(await html(t))).toBe("Read the morning briefing for Tuesday, October 15, 2024");
    }
  });

  it("no briefing: nothing", async () => {
    expect(await html(null)).toBe("");
  });
});
