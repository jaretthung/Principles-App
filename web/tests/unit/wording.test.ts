import { describe, expect, it } from "vitest";
import { SIDES_RELEASE } from "@/lib/library";

// The thing a principle names is a principle, never a "claim": the planner's rule. Jobless claims are the release,
// and stay. Stored text a page prints verbatim is the build session's, and is not checked here.

import { shownStrings, stringsIn, idLike, type Shown } from "./source-scan";

// The release figure's one name is "simple stand-in" ("the stand-in"): never a forecast, in any words a reader sees.
// "…, not a consensus forecast" as the contrast is fine.
const standInForecast = (strings: Shown[]) =>
  strings.filter((s) => (s.child || !idLike(s.text)) && /\bstand-ins? forecasts?\b/i.test(s.text)).map((s) => `${s.at}: ${s.text.trim()}`);

// "Credit" (the strip row and the industries driver) is a return gap, HYG's minus IEF's, never a spread: no shown words
// call it one. "Credit spread", the entry for the real spread, is its own name and passes.
const creditSpread = (strings: Shown[]) =>
  strings.filter((s) => /\bCredit\b(?! spread)[^.;]*\bspread\b/.test(s.text)).map((s) => `${s.at}: ${s.text.trim()}`);

const claimWords = (strings: Shown[]) =>
  strings.filter((s) => (s.child || !idLike(s.text)) && /\bclaims?\b/i.test(s.text.replace(/\bjobless claims\b/gi, "")))
    .map((s) => `${s.at}: ${s.text.trim()}`);

describe("wording the front end owns", () => {
  it("no string a page could show calls a principle a claim", async () => {
    const strings = await shownStrings();
    // The scan reads the code: it finds what it must, or it proves nothing.
    expect(strings.some((s) => s.text.includes("Read each principle against its base rate"))).toBe(true);
    expect(claimWords(strings)).toEqual([]);
    // Its own timeout: this first call parses every source file, and the time grows with machine load
    // (0.6 s on an idle machine, 1.7 to 2.0 s at a load average of 10 to 15, 3.0 to 3.9 s at 25 to 28), close to vitest's 5 s default.
  }, 20_000);

  it("the guard catches a bare label and a label passed in a component's own prop", async () => {
    const src = `export const L = "Claim";
      export const A = () => <Row heading="Claim: oil up" className="claim" data-testid="claim-row" href="/principles?claim=x" />;
      export const B = ({ ok }: { ok: boolean }) => <tr><th>claims</th><td>{"claim"}</td><td>{ok ? "claims" : null}</td><td>{ok && \`claim\`}</td></tr>;
      export const C = () => <a href={hrefFor("claim")} data-x={"claim"}>{label("claim")}</a>;`;
    expect(claimWords(await stringsIn(src, "probe.tsx"))).toEqual([
      "probe.tsx: Claim", "probe.tsx: Claim: oil up", "probe.tsx: claims", "probe.tsx: claim", "probe.tsx: claims", "probe.tsx: claim",
    ]);
    // Ids and URL pieces stay exempt.
    for (const id of ["claim", "?claim=", "claim_id", "claims-up"]) expect(idLike(id), id).toBe(true);
    expect(idLike("Claim")).toBe(false);
  });

  it("no string a page could show calls the stand-in a forecast", async () => {
    const strings = await shownStrings();
    expect(strings.some((s) => s.text.includes("simple stand-in, not a consensus forecast"))).toBe(true);
    expect(standInForecast(strings)).toEqual([]);
    // The guard catches it in a constant, a template and a child; the contrast alone passes.
    const src = `export const A = "read against the stand-in forecast";
      export const B = (v: string) => \`against a stand-in forecast of \${v}\`;
      export const C = () => <p>Read against a stand-in forecast</p>;
      export const D = "a simple stand-in, not a consensus forecast";`;
    expect(standInForecast(await stringsIn(src, "probe.tsx")).length).toBe(3);
  });

  it("no string a page could show calls the Credit row a spread", async () => {
    const strings = await shownStrings();
    expect(strings.some((s) => s.text.includes("is HYG’s return minus IEF’s"))).toBe(true);
    expect(creditSpread(strings)).toEqual([]);
    const src = `export const A = "Credit is the high-yield spread";
      export const B = () => <p>Credit: the spread between HYG and IEF</p>;
      export const C = "Credit spread";
      export const D = "Credit is HYG’s return minus IEF’s; the high-yield spread is printed beside it.";`;
    expect(creditSpread(await stringsIn(src, "probe.tsx")).length).toBe(2);
  });

  it("the sides sentence, as ruled", () => {
    expect(SIDES_RELEASE).toBe(
      "Today’s figure decided; measured from the stored history, this release falls on the other side of the principle’s threshold.",
    );
  });
});
