import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import type { Reader } from "@/lib/auth";
import type { QuizClient, RpcClient } from "@/lib/tutor/db";
import { dayOffer } from "@/lib/tutor/day-offer";

const SITE = "https://principles.example.com";
const ON = { SITE_URL: SITE, ANTHROPIC_API_KEY: "fake-key", VERCEL_ENV: "production" } as Record<string, string>;
const DATE = "2024-12-03";
const THREAD = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";

const owner: Reader = { kind: "user", email: "owner@example.com", access: "owner", guest: false };
const reader: Reader = { kind: "user", email: "reader@example.com", access: "reader", guest: false };
const guest: Reader = { kind: "user", email: null, access: "reader", guest: true };

function store(opts: { asked?: string[]; open?: unknown; fail?: "asked" | "open" } = {}) {
  const reads: string[] = [];
  const db = {
    rpc: async (fn: string) => {
      reads.push(fn);
      if (opts.fail === "open") return { data: null, error: { code: "PGRST000", message: "down" } };
      return { data: opts.open ?? { ok: true, open: false }, error: null };
    },
    selectAskedKeys: async (kind: string) => {
      reads.push(`asked:${kind}`);
      if (opts.fail === "asked") return { data: null, error: { code: "PGRST000", message: "down" } };
      return { data: (opts.asked ?? []).map((k) => ({ subject_key: k })), error: null };
    },
  } as unknown as RpcClient & QuizClient;
  return { reads, make: vi.fn(async () => db) };
}

describe("what a day page offers from the tutor", () => {
  it("the owner, with the tutor on and the day's brief shown: ask, and a quiz", async () => {
    const s = store();
    expect(await dayOffer({ env: ON, reader: owner, store: s.make }, DATE, true)).toEqual({ ask: `/tutor?day=${DATE}`, quiz: { state: "offer" } });
    expect(s.reads.sort()).toEqual(["asked:day", "chat_open_quiz"]);
  });

  it("nothing at all, and nothing read, for an invited reader, the guest, nobody signed in, or the synthetic copy", async () => {
    for (const r of [reader, guest, null, { kind: "fixtures" } as Reader]) {
      const s = store();
      expect(await dayOffer({ env: ON, reader: r, store: s.make }, DATE, true)).toBeNull();
      expect(s.make).not.toHaveBeenCalled();
    }
  });

  it("nothing where the tutor can't answer: a preview, no site address, no key, or switched off", async () => {
    const envs = [
      { ...ON, VERCEL_ENV: "preview" },
      { ...ON, SITE_URL: "" },
      { ...ON, ANTHROPIC_API_KEY: "" },
      { ...ON, CHAT: "off" },
    ];
    for (const env of envs) {
      const s = store();
      expect(await dayOffer({ env, reader: owner, store: s.make }, DATE, true)).toBeNull();
      expect(s.make).not.toHaveBeenCalled();
    }
  });

  it("no quiz on a day whose written brief isn't shown, and nothing read for it; the ask link stays", async () => {
    const s = store();
    expect(await dayOffer({ env: ON, reader: owner, store: s.make }, DATE, false)).toEqual({ ask: `/tutor?day=${DATE}`, quiz: null });
    expect(s.make).not.toHaveBeenCalled();
  });

  it("no quiz on a day asked or skipped before", async () => {
    const s = store({ asked: ["2024-12-02", DATE] });
    expect((await dayOffer({ env: ON, reader: owner, store: s.make }, DATE, true))?.quiz).toBeNull();
  });

  it("while another quiz is open: a link to it in place of the button", async () => {
    const s = store({ open: { ok: true, open: true, item: ITEM, thread: THREAD, subject_kind: "day", subject_key: "2024-12-02" } });
    expect((await dayOffer({ env: ON, reader: owner, store: s.make }, DATE, true))?.quiz).toEqual({ state: "open", thread: THREAD });
  });

  it("a failed read offers no quiz, and keeps the ask link", async () => {
    for (const fail of ["asked", "open"] as const) {
      const s = store({ fail });
      expect(await dayOffer({ env: ON, reader: owner, store: s.make }, DATE, true)).toEqual({ ask: `/tutor?day=${DATE}`, quiz: null });
    }
  });
});

describe("the day page never waits long for, or fails on, the tutor", () => {
  const missing = () => {
    const db = {
      // As before migration 1700: no function, no table.
      rpc: async (fn: string) => ({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` } }),
      selectAskedKeys: async () => ({ data: null, error: { code: "42P01", message: 'relation "public.quiz_items" does not exist' } }),
    } as unknown as RpcClient & QuizClient;
    return vi.fn(async () => db);
  };

  it("not ready (no key, or off): returns before any read, so a missing table or function is never touched", async () => {
    for (const env of [{ ...ON, ANTHROPIC_API_KEY: "" }, { ...ON, CHAT: "off" }]) {
      const make = missing();
      expect(await dayOffer({ env, reader: owner, store: make }, DATE, true)).toBeNull();
      expect(make).not.toHaveBeenCalled();
    }
  });

  it("ready but the tables and functions aren't there yet: no quiz, no throw; the ask link needs no read and stays", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await dayOffer({ env: ON, reader: owner, store: missing() }, DATE, true)).toEqual({ ask: `/tutor?day=${DATE}`, quiz: null });
    warn.mockRestore();
  });

  it("a store that throws, or a client that can't be made: no quiz, no throw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const throwing = { rpc: () => { throw new Error("boom"); }, selectAskedKeys: () => { throw new Error("boom"); } } as unknown as RpcClient & QuizClient;
    expect((await dayOffer({ env: ON, reader: owner, store: async () => throwing }, DATE, true))?.quiz).toBeNull();
    expect((await dayOffer({ env: ON, reader: owner, store: async () => { throw new Error("no cookies"); } }, DATE, true))?.quiz).toBeNull();
    warn.mockRestore();
  });

  it("a read slower than the cap: the page gets no quiz at the cap instead of waiting", async () => {
    const slow = {
      rpc: () => new Promise((r) => setTimeout(() => r({ data: { ok: true, open: false }, error: null }), 500)),
      selectAskedKeys: () => new Promise((r) => setTimeout(() => r({ data: [], error: null }), 500)),
    } as unknown as RpcClient & QuizClient;
    const t0 = Date.now();
    expect(await dayOffer({ env: ON, reader: owner, store: async () => slow, capMs: 50 }, DATE, true)).toEqual({ ask: `/tutor?day=${DATE}`, quiz: null });
    expect(Date.now() - t0).toBeLessThan(400);
  });

  it("the cap is 800 ms", async () => {
    const { DAY_OFFER_MS } = await import("@/lib/tutor/day-offer");
    expect(DAY_OFFER_MS).toBe(800);
  });
});
