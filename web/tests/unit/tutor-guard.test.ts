import { describe, expect, it } from "vitest";
import { checkOwner, checkRequest, refusalResponse, siteOrigin, type OwnerClient } from "@/lib/tutor/guard";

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
