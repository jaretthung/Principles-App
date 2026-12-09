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
