import { describe, expect, it } from "vitest";
import { TUTOR_LINES, TUTOR_OFF_LINES, tutorLine, tutorOffReason, tutorPageState } from "@/lib/tutor/state";

const PROD = { SITE_URL: "https://principles.example", VERCEL: "1", VERCEL_ENV: "production", ANTHROPIC_API_KEY: "k" };
const owner = { fixtures: false, owner: true };

describe("tutorPageState", () => {
  it("is ready for the owner on production with a key", () => {
    expect(tutorPageState(PROD, owner)).toBe("ready");
  });

  it("says a preview isn't available here, even though it has no key either", () => {
    expect(tutorPageState({ ...PROD, VERCEL_ENV: "preview" }, owner)).toBe("not_here");
    expect(tutorPageState({ ...PROD, VERCEL_ENV: "preview", ANTHROPIC_API_KEY: undefined }, owner)).toBe("not_here");
    expect(tutorPageState({ ...PROD, VERCEL_ENV: "development" }, owner)).toBe("not_here");
    expect(tutorPageState({ ...PROD, SITE_URL: undefined }, owner)).toBe("not_here");
    expect(tutorPageState({ ...PROD, SITE_URL: "http://principles.example" }, owner)).toBe("not_here");
    expect(tutorPageState(PROD, { fixtures: true, owner: false })).toBe("not_here");
  });

  it("is the owner's alone", () => {
    expect(tutorPageState(PROD, { fixtures: false, owner: false })).toBe("not_owner");
    expect(tutorPageState({ ...PROD, ANTHROPIC_API_KEY: undefined }, { fixtures: false, owner: false })).toBe("not_owner");
  });

  it("is off with no key or CHAT=off", () => {
    expect(tutorPageState({ ...PROD, ANTHROPIC_API_KEY: undefined }, owner)).toBe("off");
    expect(tutorPageState({ ...PROD, ANTHROPIC_API_KEY: "" }, owner)).toBe("off");
    expect(tutorPageState({ ...PROD, CHAT: "off" }, owner)).toBe("off");
    expect(tutorPageState({ ...PROD, CHAT: " OFF " }, owner)).toBe("off");
    expect(tutorPageState({ ...PROD, CHAT: "on" }, owner)).toBe("ready");
  });

  it("works locally on http://localhost with no VERCEL_ENV", () => {
    expect(tutorPageState({ SITE_URL: "http://localhost:3000", ANTHROPIC_API_KEY: "k" }, owner)).toBe("ready");
  });

  it("tells the off and not-here cases apart in words", () => {
    expect(TUTOR_LINES.off).toBe("The tutor is off.");
    expect(TUTOR_LINES.not_here).toBe("The tutor isn’t available here.");
    expect(new Set(Object.values(TUTOR_LINES)).size).toBe(3);
  });

  it("an off tutor tells the owner why: no key says what to do, CHAT=off says it was switched off", () => {
    const noKey = { ...PROD, ANTHROPIC_API_KEY: undefined };
    expect(tutorOffReason(noKey)).toBe("no_key");
    expect(tutorOffReason({ ...PROD, ANTHROPIC_API_KEY: "" })).toBe("no_key");
    expect(tutorLine("off", noKey)).toBe(
      "The tutor isn’t set up yet. This site has no API key for it. Add ANTHROPIC_API_KEY in the hosting settings (Production only), then redeploy.");
    expect(tutorOffReason({ ...PROD, CHAT: " OFF " })).toBe("switched_off");
    expect(tutorLine("off", { ...PROD, CHAT: "off" })).toBe("The tutor is switched off on this site.");
    // Switched off on purpose with no key as well: the deliberate state is the one named.
    expect(tutorOffReason({ ...noKey, CHAT: "off" })).toBe("switched_off");
    // A local fake address that isn't usable: the plain line.
    expect(tutorOffReason({ SITE_URL: "http://localhost:3000", ANTHROPIC_API_KEY: "k", TUTOR_FAKE_URL: "https://example.com" })).toBe("other");
    expect(TUTOR_OFF_LINES.other).toBe(TUTOR_LINES.off);
  });

  it("the other states keep their own lines, and no line carries a key's value", () => {
    const secret = "sk-ant-test-value-never-shown";
    const env = { ...PROD, ANTHROPIC_API_KEY: secret };
    expect(tutorLine("not_here", env)).toBe(TUTOR_LINES.not_here);
    expect(tutorLine("not_owner", env)).toBe(TUTOR_LINES.not_owner);
    for (const line of [...Object.values(TUTOR_LINES), ...Object.values(TUTOR_OFF_LINES)]) expect(line).not.toContain("sk-");
    expect(tutorLine("off", { ...env, CHAT: "off" })).not.toContain(secret);
  });
});
