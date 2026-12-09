import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
import { getBrief, listBriefs } from "@/lib/briefs";
import type { Brief, BriefSummary } from "@/lib/types";
import { dayOut } from "@/lib/tutor/day-tools";
import { noStoredCause } from "@/lib/tutor/grade";
import { handleQuizSkip, handleQuizStart, type QuizDeps, type QuizRouteClient } from "@/lib/tutor/quiz";

const SITE = "https://principles.example";
const ENV = { SITE_URL: SITE, ANTHROPIC_API_KEY: "fake-key", VERCEL_ENV: "production" } as Record<string, string>;
const NOW = Date.parse("2026-12-09T16:00:00Z");

type View = { id: string; kind: "view"; origin: string; text: string; change_my_mind: string | null; check_by: string | null; status: "active"; created_at: string };

/** Supabase as the quiz routes see it: the owner check, quiz_ask and quiz_skip, and the reads, in memory. */
class FakeQuizDb implements QuizRouteClient {
  access: string | null = "owner";
  asked: { kind: string; key: string; date: string; question: string; title: unknown; reasoningOnly: unknown; facts: unknown }[] = [];
  views: View[] = [];
  /** quiz_ask's answer, when set, instead of storing. */
  askReply: Record<string, unknown> | null = null;
  /** keys quiz_ask refuses as already asked although the read didn't list them (a race). */
  raced = new Set<string>();
  skipReply: Record<string, unknown> = { ok: true, skipped_at: "2026-12-09T16:00:00Z" };
  calls: string[] = [];
  auth = { getUser: async () => ({ data: { user: { id: "e225e3c0-9b82-5143-8069-a09342260d47" } }, error: null }) };

  async rpc(fn: string, args: Record<string, unknown> = {}) {
    this.calls.push(fn);
    const ok = (data: unknown) => ({ data, error: null });
    switch (fn) {
      case "my_access":
        return ok(this.access);
      case "quiz_ask": {
        if (this.askReply) return ok(this.askReply);
        const key = String(args.p_subject_key);
        if (this.raced.has(key)) {
          this.raced.delete(key);
          return ok({ ok: false, reason: "already_asked" });
        }
        this.asked.push({ kind: String(args.p_subject_kind), key, date: String(args.p_subject_date), question: String(args.p_question), title: args.p_title, reasoningOnly: args.p_reasoning_only, facts: args.p_facts });
        return ok({ ok: true, item: randomUUID(), thread: randomUUID(), asked_at: "2026-12-09T16:00:00Z" });
      }
      case "quiz_skip":
        return ok(this.skipReply);
      default:
        return { data: null, error: { code: "PGRST202" } };
    }
  }
  async selectAskedKeys(kind: string) {
    this.calls.push(`keys:${kind}`);
    return { data: this.asked.filter((a) => a.kind === kind).map((a) => ({ subject_key: a.key })), error: null };
  }
  async selectDueViews(today: string) {
    const due = this.views.filter((v) => v.check_by !== null && v.check_by <= today).sort((a, b) => a.check_by!.localeCompare(b.check_by!));
    return { data: due, error: null };
  }
  async selectQuizItemByThread() {
    return { data: null, error: null };
  }
  async selectQuizAnswer() {
    return { data: null, error: null };
  }
  async selectQuizGrade() {
    return { data: null, error: null };
  }
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE, ...headers },
    body: JSON.stringify(body),
  });
const start = (body: unknown = {}, h?: Record<string, string>) => post("/tutor/api/quiz/start", body, h);
const skip = (body: unknown) => post("/tutor/api/quiz/skip", body);

let days: BriefSummary[];
let shown: string[];
let notShown: string[];
const briefs = new Map<string, Brief>();
beforeAll(async () => {
  days = await listBriefs();
  for (const d of days) briefs.set(d.date, (await getBrief(d.date))!);
  // Every fixture day shows its written brief; the second newest is made one with none, so the picker must pass it.
  briefs.get(days[1]!.date)!.written = null;
  shown = days.filter((d) => dayOut(briefs.get(d.date)!).written === "shown").map((d) => d.date);
  notShown = days.filter((d) => !shown.includes(d.date)).map((d) => d.date);
});

function setup(over: Partial<QuizDeps> = {}) {
  const db = new FakeQuizDb();
  const reads: string[] = [];
  const deps: QuizDeps = {
    env: ENV,
    fixtures: false,
    supabase: async () => db,
    dayList: async () => days,
    brief: async (date) => {
      reads.push(date);
      return structuredClone(briefs.get(date) ?? null);
    },
    now: () => NOW,
    ...over,
  };
  return { db, deps, reads };
}

const body = async (r: Response) => (await r.json()) as Record<string, unknown>;
const view = (over: Partial<View> = {}): View => ({
  id: randomUUID(), kind: "view", origin: "owner_words", text: "gold rises when real yields fall", change_my_mind: null,
  check_by: "2026-12-01", status: "active", created_at: "2026-11-01T14:00:00Z", ...over,
});

describe("the fixtures this suite leans on", () => {
  it("hold days with a shown written brief and days without", () => {
    expect(shown.length).toBeGreaterThan(0);
    expect(notShown.length).toBeGreaterThan(0);
  });
});

describe("POST /tutor/api/quiz/start: guards", () => {
  it("refuses where the tutor isn't, from another site, for someone not the owner, and when the tutor is off", async () => {
    const a = setup({ fixtures: true });
    expect((await handleQuizStart(start(), a.deps)).status).toBe(404);
    const b = setup();
    expect((await handleQuizStart(start({}, { origin: "https://evil.example" }), b.deps)).status).toBe(403);
    const c = setup();
    c.db.access = "reader";
    expect(await body(await handleQuizStart(start(), c.deps))).toEqual({ ok: false, reason: "not_owner" });
    const d = setup({ env: { ...ENV, ANTHROPIC_API_KEY: "" } });
    expect(await body(await handleQuizStart(start(), d.deps))).toEqual({ ok: false, reason: "off" });
    for (const s of [a, b, c, d]) expect(s.db.calls).not.toContain("quiz_ask");
  });

  it("takes only an optional real day", async () => {
    const s = setup();
    expect((await handleQuizStart(start({ day: "2026-13-45" }), s.deps)).status).toBe(400);
    expect((await handleQuizStart(start({ day: "2024-12-03", extra: 1 }), s.deps)).status).toBe(400);
    expect(s.db.calls).not.toContain("quiz_ask");
  });
});

describe("POST /tutor/api/quiz/start: the picker", () => {
  it("never asks a view with no check-by date or one still to come (v6)", async () => {
    const s = setup();
    s.db.views = [view({ text: "no date", check_by: null }), view({ text: "tomorrow", check_by: "2026-12-10" }), view({ text: "today", check_by: "2026-12-09" })];
    const r = await handleQuizStart(start(), s.deps);
    expect(r.status).toBe(200);
    expect(s.db.asked).toHaveLength(1);
    expect(s.db.asked[0]).toMatchObject({ kind: "view", key: s.db.views[2]!.id });
    expect(s.db.asked[0]!.question).toContain("Your check-by date was Wednesday, December 9, 2026.");

    // A store that returned one anyway is a broken read: nothing is asked.
    const t = setup();
    t.db.views = [view({ check_by: null })];
    t.db.selectDueViews = async () => ({ data: t.db.views, error: null });
    expect((await handleQuizStart(start(), t.deps)).status).toBe(503);
    expect(t.db.asked).toEqual([]);
  });

  it("a view saved again is a new memory with its own id, so it is asked even with the same words", async () => {
    const s = setup();
    const old = view({ check_by: "2026-11-01" });
    s.db.views = [view({ check_by: "2026-12-01" })];
    s.db.asked.push({ kind: "view", key: old.id, date: "2026-11-01", question: "", title: "Quiz", reasoningOnly: true, facts: null });
    await handleQuizStart(start(), s.deps);
    expect(s.db.asked[1]).toMatchObject({ kind: "view", key: s.db.views[0]!.id });
  });

  it("asks an overdue view first, the oldest check-by first, in the owner's own words; no model call", async () => {
    const s = setup();
    s.db.views = [view({ text: "newer due view", check_by: "2026-12-05" }), view({ text: "the jobs data mattered more than the Fed", change_my_mind: "wages cool", check_by: "2026-11-20" }), view({ text: "not due yet", check_by: "2026-12-31" })];
    const r = await handleQuizStart(start(), s.deps);
    expect(r.status).toBe(200);
    expect(await body(r)).toMatchObject({ ok: true, item: expect.any(String), thread: expect.any(String) });
    expect(s.db.asked).toHaveLength(1);
    const a = s.db.asked[0]!;
    expect(a).toMatchObject({ kind: "view", key: s.db.views[1]!.id, date: "2026-12-09" });
    expect(a.question).toContain("“the jobs data mattered more than the Fed”");
    expect(a.facts).toEqual({ memory: s.db.views[1]!.id, text: "the jobs data mattered more than the Fed", change_my_mind: "wages cool", check_by: "2026-11-20", saved: "2026-11-01" });
    expect(s.db.calls.filter((c) => c.startsWith("chat_"))).toEqual([]);
    expect(s.reads).toEqual([]);
  });

  it("with no view due, asks the newest day whose written brief is shown, passing over days asked or not shown", async () => {
    const s = setup();
    const r = await handleQuizStart(start(), s.deps);
    expect(r.status).toBe(200);
    expect(s.db.asked[0]).toMatchObject({ kind: "day", key: shown[0], date: shown[0] });
    // The next start passes over the day now asked.
    await handleQuizStart(start(), s.deps);
    expect(s.db.asked.map((a) => a.key)).toEqual(shown.slice(0, 2));
    for (const d of notShown) expect(s.db.asked.map((a) => a.key)).not.toContain(d);
  });

  it("a day's question and stored facts come from the allowlist only", async () => {
    const s = setup();
    await handleQuizStart(start({ day: shown[0] }), s.deps);
    const facts = s.db.asked[0]!.facts as Record<string, unknown>;
    expect(Object.keys(facts).sort()).toEqual(["chance", "date", "events", "glance", "movers"]);
    expect(JSON.stringify(s.db.asked[0])).not.toMatch(/cause|past_cases|similar_trigger|source_url|https?:/);
    expect(s.db.asked[0]!.question).not.toMatch(/confident/i);
  });

  it("a subject quiz_ask finds already asked is passed over for the next", async () => {
    const s = setup();
    s.db.raced.add(shown[0]!);
    expect((await handleQuizStart(start(), s.deps)).status).toBe(200);
    expect(s.db.asked.map((a) => a.key)).toEqual([shown[1]]);
  });

  it("chat_busy and quiz_open come back as 409 with their reason, and nothing more is tried", async () => {
    for (const reason of ["chat_busy", "quiz_open"]) {
      const s = setup();
      s.db.askReply = { ok: false, reason };
      expect(await body(await handleQuizStart(start(), s.deps))).toEqual({ ok: false, reason });
      expect(s.db.calls.filter((c) => c === "quiz_ask")).toHaveLength(1);
    }
  });

  it("nothing left to ask: none_left", async () => {
    const s = setup({ dayList: async () => days.filter((d) => notShown.includes(d.date)) });
    expect(await body(await handleQuizStart(start(), s.deps))).toEqual({ ok: false, reason: "none_left" });
  });
});

describe("POST /tutor/api/quiz/start with a day", () => {
  it("asks that day, skipping the picker, even with a view due", async () => {
    const s = setup();
    s.db.views = [view()];
    const day = shown[shown.length - 1]!;
    expect((await handleQuizStart(start({ day }), s.deps)).status).toBe(200);
    expect(s.db.asked.map((a) => [a.kind, a.key])).toEqual([["day", day]]);
  });

  it("refuses a day already asked, or one whose written brief isn't shown", async () => {
    const s = setup();
    await handleQuizStart(start({ day: shown[0] }), s.deps);
    expect(await body(await handleQuizStart(start({ day: shown[0] }), s.deps))).toEqual({ ok: false, reason: "already_asked" });
    expect(await body(await handleQuizStart(start({ day: notShown[0] }), s.deps))).toEqual({ ok: false, reason: "not_quizzable" });
    expect(await body(await handleQuizStart(start({ day: "1999-01-04" }), s.deps))).toEqual({ ok: false, reason: "not_quizzable" });
    expect(s.db.asked).toHaveLength(1);
  });
});

describe("POST /tutor/api/quiz/skip", () => {
  const item = "28029394-bc16-5053-a3c3-49e0f682f453";

  it("skips, even with the tutor off, so the chat can always be unlocked", async () => {
    const s = setup({ env: { ...ENV, ANTHROPIC_API_KEY: "" } });
    const r = await handleQuizSkip(skip({ item }), s.deps);
    expect(r.status).toBe(200);
    expect(await body(r)).toEqual({ ok: true });
  });

  it("gives quiz_skip's refusals by reason: an unknown item 404, an answered or skipped one 409", async () => {
    for (const [reason, status] of [["unknown_item", 404], ["already_answered", 409], ["already_skipped", 409]] as const) {
      const s = setup();
      s.db.skipReply = { ok: false, reason };
      const r = await handleQuizSkip(skip({ item }), s.deps);
      expect([r.status, await body(r)]).toEqual([status, { ok: false, reason }]);
    }
  });

  it("takes only an item id, and only from the owner", async () => {
    const s = setup();
    expect((await handleQuizSkip(skip({ item: "x" }), s.deps)).status).toBe(400);
    expect((await handleQuizSkip(skip({}), s.deps)).status).toBe(400);
    s.db.access = null;
    expect((await handleQuizSkip(skip({ item }), s.deps)).status).toBe(403);
    expect(s.db.calls).not.toContain("quiz_skip");
  });
});

describe("POST /tutor/api/quiz/start: the title and reasoning_only quiz_ask stores", () => {
  it("a day is titled by its date, and is reasoning-only exactly when the app records no cause for it", async () => {
    const seen = new Set<boolean>();
    for (const date of shown) {
      const s = setup();
      expect((await handleQuizStart(start({ day: date }), s.deps)).status).toBe(200);
      const a = s.db.asked[0]!;
      const want = noStoredCause(dayOut(briefs.get(date)!));
      seen.add(want);
      expect(a.title).toBe(`Quiz: ${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })}`);
      expect(a.reasoningOnly).toBe(want);
    }
    expect([...seen].sort()).toEqual([false, true]);
  });

  it("a view is always reasoning-only, titled by the day it was saved", async () => {
    const s = setup();
    s.db.views.push(view({ created_at: "2024-12-03T21:30:00Z" }));
    expect((await handleQuizStart(start(), s.deps)).status).toBe(200);
    expect(s.db.asked[0]).toMatchObject({ kind: "view", title: "Quiz: your view from Tuesday, December 3, 2024", reasoningOnly: true });
  });
});
