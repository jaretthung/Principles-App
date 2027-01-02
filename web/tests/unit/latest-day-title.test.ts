import { expect, it, vi } from "vitest";

/* The tab's title at "/": the page's name in the menu, then the day it shows. */
it("the front page's title names the latest day, its date and its verdict, and never calls it today", async () => {
  vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
  const { generateMetadata } = await import("@/app/page");
  expect(await generateMetadata()).toEqual({ title: "Latest day: Tuesday, December 3, 2024, quiet" });
});
