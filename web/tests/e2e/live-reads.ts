import { expect, type Page, type Request, type Route } from "@playwright/test";
import { STEP_MS, within } from "./steps";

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

/** A prefetch, by its request headers: the router marks every prefetch with one of these. */
const PREFETCH = ["next-router-prefetch", "next-router-segment-prefetch"];
const isPrefetch = (headers: Record<string, string>) => PREFETCH.some((h) => h in headers);
/**
 * The click's own server request: a router request (_rsc in its address) that is no prefetch. The one test of it, used
 * both to hold prefetches and to take the click's end, so the two can never disagree about a request.
 */
export const isClickRequest = (q: Request) => new URL(q.url()).searchParams.has("_rsc") && !isPrefetch(q.headers());

/** The headers a response read whole is passed on with: its body is now decoded and complete, so no encoding or length. */
const RESENT = new Set(["content-encoding", "content-length", "transfer-encoding"]);

/**
 * A window for counting one click's reads. From now until release():
 * - Every prefetch the page starts waits in the browser, so no prefetch's server render reads while the click's does.
 * - The click's own server request (isClickRequest) is sent by the test, not the browser (route.fetch), and its
 *   response is read whole before the browser gets it. `end` is the moment the server closed that response. A server
 *   render cannot close its response before its last read, so every read of the click starts at or before `end`.
 *   This is a real event, not a quiet spell that a slow read could outlast.
 * The caller then waits for the log to go quiet and requires no read after `end`: no straggler from the click's
 * render, and no read the page makes in the browser once it has the response (there is none today).
 *
 * The browser gets the response in one piece instead of streamed; what it holds is the same bytes, decoded (the
 * app server (next start) sends them gzipped: route.fetch decodes them, so the encoding and length headers are dropped
 * here and the browser takes the body as it is). Redirects are not followed here (maxRedirects 0): the browser sees
 * any redirect itself, as it would have.
 *
 * Held prefetches are released after the count and left out of it on purpose. They are the new page's own
 * background work, not the click's; the /morning view's background reads, prefetches included, are counted by
 * link-pending-live before any hold. That separation is what happens in production too: a prefetch is its own request
 * with its own render, made whether or not the link is clicked.
 */
export async function clickWindow(page: Page) {
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  let ended!: (t: number) => void;
  let failed!: (e: unknown) => void;
  const end = new Promise<number>((res, rej) => { ended = res; failed = rej; });
  end.catch(() => {}); // reported where it is awaited
  let marked = false;
  const handle = async (route: Route) => {
    const q = route.request();
    if (isPrefetch(q.headers())) {
      await gate;
      // The page may have gone by now (a failed test closes it): then there is nothing left to send.
      await route.continue().catch(() => {});
      return;
    }
    if (marked || !isClickRequest(q)) return route.fallback();
    marked = true;
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 0 });
      const body = await response.body();
      ended(Date.now());
      const headers = Object.fromEntries(Object.entries(response.headers()).filter(([k]) => !RESENT.has(k.toLowerCase())));
      await route.fulfill({ status: response.status(), headers, body }).catch(() => {});
    } catch (e) {
      failed(e);
      await route.abort().catch(() => {});
    }
  };
  await page.route("**/*", handle);
  return {
    /** When the server closed the click's response; rejects if the test could not read it. */
    end,
    async release() {
      go();
      await page.unroute("**/*", handle);
    },
  };
}

/**
 * The reads one click on `link` made, from a settled page: those the stand-in logged from the click to the moment the
 * server closed the click's response (clickWindow), with every prefetch held. Then the log must stay still: after
 * the page shows `content` and the log goes quiet, no read may start after that moment.
 */
export async function clickReads(page: Page, token: string, link: string, content: string): Promise<Read[]> {
  const tr = track(page, token);
  await tr.quiet();
  const n = (await reads(page, token)).length;
  const w = await clickWindow(page);
  try {
    const click = Date.now();
    const rsc = page.waitForRequest(isClickRequest);
    await page.locator(link).click();
    await within(rsc, STEP_MS, `the click on ${link}: its server request`);
    const end = await within(w.end, STEP_MS, `the click on ${link}: the server closing its response (read whole by the test)`);
    await expect(page.locator(content).first()).toBeVisible();
    await tr.quiet(); // prefetches are still held, so any read from here on is the click's or the page's own
    const r = (await reads(page, token)).slice(n);
    const late = r.filter((x) => x.at > end).map((x) => `${x.method} ${x.path}${decodeURIComponent(x.query)}`);
    expect(late, `no read after the click's response ended (the click on ${link})`).toEqual([]);
    expect(r.filter((x) => x.at < click).length, "no read before the click").toBe(0);
    return r;
  } finally {
    await w.release();
  }
}
