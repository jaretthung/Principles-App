import { expect, type Page } from "@playwright/test";

// For the live specs on 3117 (MOCK_BOARDS=1 on 54400): sign in as the owner, then read this sign-in's /rest/v1 log
// (GET /mock/reads) and slow its reads (POST /mock/read-delay). Used by link-pending-live and read-order-live.

export const MOCK = "http://127.0.0.1:54400";
export type Read = { at: number; method: string; path: string; query: string };

export async function signIn(page: Page, from: string) {
  await page.goto(from);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`${from}$`));
}

/** This sign-in's access token, from the session cookie (@supabase/ssr: "base64-" and base64url JSON, maybe chunked). */
export async function accessToken(page: Page): Promise<string> {
  const parts = (await page.context().cookies())
    .filter((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name))
    .sort((a, b) => Number(a.name.split(".").pop()) - Number(b.name.split(".").pop()));
  const raw = parts.map((c) => c.value).join("");
  const json = raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64url").toString("utf8") : decodeURIComponent(raw);
  const token = (JSON.parse(json) as { access_token?: string }).access_token;
  expect(token).toBeTruthy();
  return token!;
}

export const auth = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
export async function reads(page: Page, token: string): Promise<Read[]> {
  const r = await page.request.get(`${MOCK}/mock/reads`, auth(token));
  expect(r.ok()).toBe(true);
  return r.json();
}
export async function readDelay(page: Page, token: string, ms: number) {
  expect((await page.request.post(`${MOCK}/mock/read-delay?ms=${ms}`, auth(token))).status()).toBe(204);
}

/**
 * When the page has settled: no request started and no read made for 1.5 s. Counted from the stand-in's read log, not
 * from the browser's "finished" events: a head prefetch's response can end without one (seen with reads slowed), and a
 * prefetch's server render can outlive its response.
 */
export function track(page: Page, token: string) {
  const last = { t: Date.now() };
  page.on("request", () => { last.t = Date.now(); });
  return {
    async quiet() {
      let n = -1;
      let since = Date.now();
      await expect.poll(async () => {
        const now = (await reads(page, token)).length;
        if (now !== n) { n = now; since = Date.now(); }
        return Date.now() - Math.max(since, last.t) >= 1500;
      }, { message: "no request and no read for 1.5 s", timeout: 20_000, intervals: [100] }).toBe(true);
    },
  };
}
