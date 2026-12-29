import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { YourCall } from "@/components/YourCall";
import { callTargetOf, checkTarget, parseCall, typedValues, type CallState } from "@/lib/calls";

/*
 * After a refusal the form comes back with what was posted. A recorded call can never be edited or deleted, so the form
 * never answers for a reader who has already answered: a posted answer that is none of its own choices comes back with
 * nothing chosen and its error beside it, and posting that form again is refused on the same field.
 */

const said = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  useActionState: () => [said.state, () => {}, false],
}));
vi.mock("@/app/calls/actions", () => ({ recordCall: () => {} }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ refresh() {} }), useSearchParams: () => new URLSearchParams() }));

const target = callTargetOf("fear_gauge", "VIX");
const GOOD = { instrument: "SPY", direction: "up", horizon: "20", reason: "A line", cause_type: "none" };

const FIELDS = ["instrument", "direction", "horizon", "cause_type"] as const;

/** Post the form as the page's action reads it, then draw it again with the answer. */
function posted(fields: Partial<Record<keyof typeof GOOD, string | null>>) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...GOOD, ...fields })) if (v !== null) form.set(k, v);
  const read = parseCall(form);
  const errors = read.ok ? checkTarget(read.row, target) : read.errors;
  said.state = { status: "invalid", errors, values: typedValues(form) } satisfies CallState;
  const html = renderToStaticMarkup(<YourCall date="2024-07-16" cardId="fear-gauge-vix" target={target} startsAt={null} benchmarks={["SPY"]} enabled />);
  const checked = (name: string) => [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0])
    .filter((i) => i.includes('type="radio"') && i.includes(`name="${name}"`) && /\schecked=""/.test(i))
    .map((i) => /value="([^"]*)"/.exec(i)![1]!);
  /** The same form pressed again, untouched: a group with nothing checked posts nothing. */
  const again = () => posted(Object.fromEntries(FIELDS.map((k) => [k, checked(k)[0] ?? null])));
  return { html, errors, checked, again };
}

describe("a refused call comes back with the reader's own answers, never the form's", () => {
  beforeEach(() => { said.state = null; });

  it("this card offers two things to call", () => {
    expect(target.instruments).toEqual(["VIX", "SPY"]);
  });

  it("listed answers are kept", () => {
    const r = posted({ instrument: "SPY", horizon: "60", direction: "" });
    expect(r.errors).toEqual({ direction: "Choose a direction." });
    expect(r.checked("instrument")).toEqual(["SPY"]);
    expect(r.checked("horizon")).toEqual(["60"]);
    expect(r.checked("direction")).toEqual([]);
  });

  it("an instrument not in the list: nothing chosen, the error beside it, and refused again", () => {
    const r = posted({ instrument: "QQQ" });
    expect(r.errors).toEqual({ instrument: "This card takes a call on VIX or SPY only." });
    expect(r.html).toContain("This card takes a call on VIX or SPY only.");
    expect(r.checked("instrument")).toEqual([]);
    expect(r.again().errors).toEqual({ instrument: "Choose what the call is about." });
  });

  it("a number of days not in the list: the same", () => {
    const r = posted({ horizon: "7" });
    expect(Object.keys(r.errors)).toEqual(["horizon"]);
    expect(r.html).toContain(r.errors.horizon!);
    expect(r.checked("horizon")).toEqual([]);
    expect(Object.keys(r.again().errors)).toEqual(["horizon"]);
  });
});
