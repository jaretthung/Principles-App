import { describe, expect, it } from "vitest";
import { isTutorPage, newNonce, tutorCsp } from "@/lib/tutor/csp";

describe("the tutor's Content Security Policy", () => {
  it("covers the tutor's pages only: not its API routes, not other pages", () => {
    for (const p of ["/tutor", "/tutor/memory"]) expect(isTutorPage(p)).toBe(true);
    for (const p of ["/tutor/api/turn", "/tutor/api/quiz/start", "/tutorial", "/days", "/", "/sign-in"]) expect(isTutorPage(p)).toBe(false);
  });

  it("in production: scripts and styles only with the nonce, no inline or eval, and nothing outside this site", () => {
    const csp = tutorCsp("abc123==", false);
    expect(csp).toContain("script-src 'self' 'nonce-abc123==' 'strict-dynamic'");
    expect(csp).toContain("style-src 'self' 'nonce-abc123=='");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/https?:/);
  });

  it("in development: eval for React's error stacks, inline styles for hot reload", () => {
    const csp = tutorCsp("n", true);
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  });

  it("a nonce is 128 random bits, fresh each time", () => {
    const a = newNonce();
    expect(atob(a)).toHaveLength(16);
    expect(new Set(Array.from({ length: 50 }, newNonce)).size).toBe(50);
  });
});
