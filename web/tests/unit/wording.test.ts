import { describe, expect, it } from "vitest";
import { SIDES_RELEASE } from "@/lib/library";

// The thing a principle names is a principle, never a "claim": the planner's rule. Jobless claims are the release,
// and stay. Stored text a page prints verbatim is the build session's, and is not checked here.

import { shownStrings, stringsIn, idLike, type Shown } from "./source-scan";

const claimWords = (strings: Shown[]) =>
  strings.filter((s) => (s.child || !idLike(s.text)) && /\bclaims?\b/i.test(s.text.replace(/\bjobless claims\b/gi, "")))
    .map((s) => `${s.at}: ${s.text.trim()}`);

describe("wording the front end owns", () => {
  it("no string a page could show calls a principle a claim", async () => {
    const strings = await shownStrings();
    // The scan reads the code: it finds what it must, or it proves nothing.
    expect(strings.some((s) => s.text.includes("Read each principle against its base rate"))).toBe(true);
    expect(claimWords(strings)).toEqual([]);
  });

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

  it("the sides sentence, as ruled", () => {
    expect(SIDES_RELEASE).toBe(
      "Today’s figure decided; measured from the stored history, this release falls on the other side of the principle’s threshold.",
    );
  });
});
