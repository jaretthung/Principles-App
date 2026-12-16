import { describe, expect, it } from "vitest";
import { checkOwner, checkRequest, MAX_BODY_BYTES, readJsonBody, refusalResponse, siteOrigin, type OwnerClient } from "@/lib/tutor/guard";

const ORIGIN = "https://principles.example";
const req = (method: string, headers: Record<string, string>) => ({ method, headers: new Headers(headers) });
const json = { "content-type": "application/json", origin: ORIGIN };

describe("siteOrigin", () => {
  it("keeps the origin of an https SITE_URL, or http on this machine", () => {
    expect(siteOrigin({ SITE_URL: "https://principles.example/some/path?x=1" })).toBe(ORIGIN);
    expect(siteOrigin({ SITE_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
    expect(siteOrigin({ SITE_URL: "http://127.0.0.1:3100/" })).toBe("http://127.0.0.1:3100");
  });
  it("is null when SITE_URL is missing, not https, or carries a password", () => {
    for (const v of [undefined, "", "nope", "http://principles.example", "https://u:p@principles.example", "ftp://x"]) {
      expect(siteOrigin({ SITE_URL: v })).toBeNull();
    }
  });
});

describe("checkRequest", () => {
  it("lets a same-origin JSON POST through", () => {
    expect(checkRequest(req("POST", json), ORIGIN)).toBeNull();
    expect(checkRequest(req("POST", { ...json, "content-type": "application/json; charset=utf-8" }), ORIGIN)).toBeNull();
  });
  it("refuses other methods (405), other bodies (415), and other or missing origins (403), in that order", () => {
    expect(checkRequest(req("GET", json), ORIGIN)).toEqual({ status: 405, reason: "method" });
    expect(checkRequest(req("PUT", {}), ORIGIN)).toEqual({ status: 405, reason: "method" });
    expect(checkRequest(req("POST", { ...json, "content-type": "text/plain" }), ORIGIN)).toEqual({ status: 415, reason: "content_type" });
    expect(checkRequest(req("POST", { origin: ORIGIN }), ORIGIN)).toEqual({ status: 415, reason: "content_type" });
    expect(checkRequest(req("POST", { ...json, "content-type": "multipart/form-data" }), ORIGIN)?.status).toBe(415);
    expect(checkRequest(req("POST", { "content-type": "application/json" }), ORIGIN)).toEqual({ status: 403, reason: "origin" });
    expect(checkRequest(req("POST", { ...json, origin: "https://evil.example" }), ORIGIN)).toEqual({ status: 403, reason: "origin" });
    expect(checkRequest(req("POST", { ...json, origin: `${ORIGIN}.evil.example` }), ORIGIN)?.status).toBe(403);
    expect(checkRequest(req("POST", { ...json, origin: "null" }), ORIGIN)?.status).toBe(403);
    expect(checkRequest(req("POST", json), null)).toEqual({ status: 403, reason: "no_site_origin" });
  });
});

function client(user: { id: string; is_anonymous?: boolean } | null | "throws", access: unknown): OwnerClient {
  return {
    auth: {
      getUser: async () => {
        if (user === "throws") throw new Error("network");
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "no session" } };
      },
    },
    rpc: async () => (access instanceof Error ? { data: null, error: access } : { data: access, error: null }),
  };
}

describe("checkOwner", () => {
  it("passes the owner only", async () => {
    expect(await checkOwner(client({ id: "u1" }, "owner"))).toEqual({ userId: "u1" });
    for (const a of ["reader", "none", null, "OWNER", new Error("rpc failed")]) {
      expect(await checkOwner(client({ id: "u1" }, a))).toEqual({ status: 403, reason: "not_owner" });
    }
  });
  it("refuses nobody signed in, an anonymous sign-in, and a failed check as signed out", async () => {
    for (const u of [null, "throws" as const, { id: "anon", is_anonymous: true }]) {
      expect(await checkOwner(client(u, "owner"))).toEqual({ status: 401, reason: "signed_out" });
    }
  });
});

describe("refusalResponse", () => {
  it("answers JSON, uncached, with Allow on a 405", async () => {
    const r = refusalResponse({ status: 405, reason: "method" });
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ ok: false, reason: "method" });
    expect(refusalResponse({ status: 403, reason: "origin" }).headers.get("allow")).toBeNull();
  });
});

describe("readJsonBody", () => {
  const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request("https://principles.example/tutor/turn", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  /** A body that streams `n` bytes in 4 KiB pieces and counts how many it was asked for. */
  function streamOf(n: number) {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= n) return c.close();
        const k = Math.min(4096, n - sent);
        sent += k;
        c.enqueue(new Uint8Array(k).fill(0x20));
      },
    });
    return { stream, sent: () => sent };
  }

  it("reads a JSON object", async () => {
    expect(await readJsonBody(post(JSON.stringify({ text: "é".repeat(8000) })))).toEqual({ body: { text: "é".repeat(8000) } });
  });
  it("refuses a body past 64 KiB with 413, reading at most a little past the cap", async () => {
    const big = streamOf(10 * MAX_BODY_BYTES);
    expect(await readJsonBody({ headers: new Headers(), body: big.stream })).toEqual({ status: 413, reason: "too_large" });
    expect(big.sent()).toBeLessThanOrEqual(MAX_BODY_BYTES + 2 * 4096);
    expect(await readJsonBody(post("x".repeat(MAX_BODY_BYTES + 1)))).toEqual({ status: 413, reason: "too_large" });
    expect(await readJsonBody({ headers: new Headers({ "content-length": String(MAX_BODY_BYTES + 1) }), body: null }))
      .toEqual({ status: 413, reason: "too_large" });
  });
  it("takes exactly 64 KiB", async () => {
    const text = "a".repeat(MAX_BODY_BYTES - '{"t":""}'.length);
    expect(await readJsonBody(post(JSON.stringify({ t: text })))).toEqual({ body: { t: text } });
  });
  it("refuses what isn't a JSON object with 400", async () => {
    for (const b of ["", "nope", "[1,2]", "null", "3", '"s"']) {
      expect(await readJsonBody(post(b)), b).toEqual({ status: 400, reason: "bad_json" });
    }
    expect(await readJsonBody(post(new Uint8Array([0x7b, 0xff, 0x7d])))).toEqual({ status: 400, reason: "bad_json" });
  });
});
