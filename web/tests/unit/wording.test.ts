import { describe, expect, it } from "vitest";
import { SIDES_RELEASE } from "@/lib/library";

// The thing a principle names is a principle, never a "claim": the planner's rule. Jobless claims are the release,
// and stay. Stored text a page prints verbatim is the build session's, and is not checked here.

import { shownStrings, idLike } from "./source-scan";

describe("wording the front end owns", () => {
  it("no string a page could show calls a principle a claim", async () => {
    const strings = await shownStrings();
    // The scan reads the code: it finds what it must, or it proves nothing.
    expect(strings.some((s) => s.text.includes("Each principle’s hit rate"))).toBe(true);
    const bad = strings.filter((s) => !idLike(s.text) && /\bclaims?\b/i.test(s.text.replace(/\bjobless claims\b/gi, "")));
    expect(bad.map((s) => `${s.at}: ${s.text.trim()}`)).toEqual([]);
  });

  it("the sides sentence, as ruled", () => {
    expect(SIDES_RELEASE).toBe(
      "Today’s figure decided; measured from the stored history, this release falls on the other side of the principle’s threshold.",
    );
  });
});
