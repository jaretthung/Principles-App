import { describe, expect, it } from "vitest";
import { parseViewKey, viewKey } from "@/lib/tutor/view-key";

const ID = "28cb2e60-c310-54e5-a13f-7666fd3fe562";

describe("a view quiz's key", () => {
  it("is the memory id and the day asked, and reads back the same", () => {
    expect(viewKey(ID, "2026-12-09")).toBe(`${ID}@2026-12-09`);
    expect(parseViewKey(viewKey(ID, "2026-12-09"))).toEqual({ memoryId: ID, askedOn: "2026-12-09" });
    expect(viewKey(ID, "2026-12-09").length).toBeLessThanOrEqual(200);
  });

  it("with no @ is the memory id alone, as build's fixture stores one", () => {
    expect(parseViewKey(ID)).toEqual({ memoryId: ID, askedOn: null });
  });

  it("whose date part isn't a real date is the no-date form, never thrown", () => {
    for (const bad of ["2026-13-45", "2026-02-30", "yesterday", "", "2026-12-09@2026-12-10"]) {
      expect(parseViewKey(`${ID}@${bad}`)).toEqual({ memoryId: ID, askedOn: null });
    }
    expect(() => parseViewKey("@")).not.toThrow();
  });

  it("is never made from a bad date or an id holding @", () => {
    expect(() => viewKey(ID, "2026-02-30")).toThrow(TypeError);
    expect(() => viewKey(`${ID}@x`, "2026-12-09")).toThrow(TypeError);
    expect(() => viewKey("", "2026-12-09")).toThrow(TypeError);
  });
});
