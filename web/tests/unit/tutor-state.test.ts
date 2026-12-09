import { describe, expect, it } from "vitest";
import { TUTOR_LINES, tutorPageState } from "@/lib/tutor/state";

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
});
