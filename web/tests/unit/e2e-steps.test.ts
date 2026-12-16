import { describe, expect, it } from "vitest";
import { withCleanup, within } from "../e2e/steps";

describe("withCleanup", () => {
  it("runs the cleanup after a body that passes, and returns the body's value", async () => {
    const ran: string[] = [];
    expect(await withCleanup(async () => { ran.push("body"); return 7; }, async () => { ran.push("cleanup"); })).toBe(7);
    expect(ran).toEqual(["body", "cleanup"]);
  });

  it("reports the body's error when the cleanup fails too, with the cleanup's first line added", async () => {
    const body = new Error("the click's response: not done within 15000 ms");
    const err = await withCleanup(async () => { throw body; }, async () => { throw new Error("Test timeout of 90000ms exceeded.\nmore"); })
      .catch((e: unknown) => e);
    expect(err).toBe(body);
    expect((err as Error).message).toBe(
      "the click's response: not done within 15000 ms\n(the cleanup failed too: Test timeout of 90000ms exceeded.)");
  });

  it("still runs the cleanup after a failing body, and a cleanup that fails alone is reported", async () => {
    const ran: string[] = [];
    await expect(withCleanup(async () => { throw new Error("body"); }, async () => { ran.push("cleanup"); })).rejects.toThrow("body");
    expect(ran).toEqual(["cleanup"]);
    await expect(withCleanup(async () => 1, async () => { throw new Error("cleanup"); })).rejects.toThrow("cleanup");
  });
});

describe("within", () => {
  it("passes a value through in time, and names the step when it is late", async () => {
    expect(await within(Promise.resolve("ok"), 50, "step")).toBe("ok");
    await expect(within(new Promise(() => {}), 20, "the page's document")).rejects.toThrow("the page's document: not done within 20 ms");
  });

  it("passes the promise's own failure through", async () => {
    await expect(within(Promise.reject(new Error("own")), 50, "step")).rejects.toThrow("own");
  });
});
