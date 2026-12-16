import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkSpan, isSpanOf, normaliseSpan, SPAN_MAX_CHARS, SPAN_MIN_CHARS } from "@/lib/tutor/span";

/** build's vectors (written by mca.chat_fixtures): the SQL rule and this copy of it must agree on every case. */
type Case = {
  name: string;
  message: string;
  span: string;
  norm_message: string;
  norm_span: string;
  span_ok: boolean;
  remember_ok: boolean;
  stored: string | null;
};
const vectors = JSON.parse(readFileSync(new URL("../../fixtures/span-vectors.json", import.meta.url), "utf8")) as {
  min_chars: number;
  max_chars: number;
  cases: Case[];
};

describe("span-vectors.json", () => {
  it("has the same length limits", () => {
    expect([vectors.min_chars, vectors.max_chars]).toEqual([SPAN_MIN_CHARS, SPAN_MAX_CHARS]);
  });

  it("has cases", () => {
    expect(vectors.cases.length).toBeGreaterThan(0);
  });

  describe.each(vectors.cases)("$name", (c) => {
    it("normalises both sides the same way", () => {
      expect(normaliseSpan(c.message)).toBe(c.norm_message);
      expect(normaliseSpan(c.span)).toBe(c.norm_span);
    });

    it("agrees on whether it is a span", () => {
      expect(isSpanOf(c.norm_span, c.norm_message)).toBe(c.span_ok);
    });

    it("agrees on whether it is remembered, and what is stored", () => {
      const got = checkSpan(c.span, [c.message]);
      expect(got.ok).toBe(c.remember_ok);
      expect(got.ok ? got.text : null).toBe(c.stored);
    });
  });
});
