import { test, expect } from "@playwright/test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Nothing about the tutor's model call may reach a browser: not the key's name,
// not a key, not the SDK, not the API's host. The build the other specs use
// (playwright.config.ts builds it before any test runs) is read from disk.
const STATIC = fileURLToPath(new URL("../../.next/static", import.meta.url));
const NEEDLES = ["ANTHROPIC_API_KEY", "sk-ant-", "@anthropic-ai/sdk", "api.anthropic.com"];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test("the browser bundle holds nothing of the tutor's model call", () => {
  const all = files(STATIC);
  expect(all.some((p) => p.endsWith(".js"))).toBe(true);
  const hits = all.flatMap((p) => {
    const text = readFileSync(p, "utf8");
    return NEEDLES.filter((n) => text.includes(n)).map((n) => `${relative(STATIC, p)}: ${n}`);
  });
  expect(hits).toEqual([]);
});
