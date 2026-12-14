import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import contract from "@/lib/tutor/db-contract.json";
import { supabaseStore } from "@/lib/tutor/supabase-store";

// lib/tutor/db-contract.json is the tutor's side of its contract with migration 1700: each function with the
// arguments the app passes, and each table with the columns it selects, inserts, updates and filters on. Build checks
// the same file against pg_proc and pg_attribute. This test holds the app to it both ways: nothing used that isn't
// listed, nothing listed that isn't used.

const WEB = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(WEB, p), "utf8");
/** The source without its comments, so a comment that names rpc() or call( isn't taken for code. */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();

function files(dir: string): string[] {
  return readdirSync(join(WEB, dir)).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(join(WEB, p)).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

/** Every function the app calls, with the argument names it passes; calls the same function twice are merged. */
function rpcsInCode(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  const add = (fn: string, args: string[]) => {
    const s = found.get(fn) ?? new Set<string>();
    args.forEach((a) => s.add(a));
    found.set(fn, s);
  };
  const db = code("lib/tutor/db.ts");
  // db.ts's adapter: call(db, "name", { p_x: ..., ... }, shape). The argument object holds no braces of its own.
  const calls = [...db.matchAll(/\bcall\(\s*db,\s*"([a-z_]+)",\s*\{([^{}]*)\}/g)];
  for (const [, fn, body] of calls) add(fn!, [...body!.matchAll(/\b(p_[a-z0-9_]+)\s*:/g)].map((m) => m[1]!));
  // Every call( in db.ts is one of those (the helper is declared as call<...>), so none is missed by its form.
  expect([...db.matchAll(/\bcall\(/g)].length, "a call( in db.ts not of the form call(db, \"name\", { ... })").toBe(calls.length);
  // Elsewhere in the tutor's code, a function is named where it is called: rpc("name"), with no arguments.
  for (const f of [...files("lib/tutor"), ...files("app/tutor")]) {
    const src = code(f);
    // rpc(...) followed by ":" is a type's declaration of the method, not a call.
    for (const m of src.matchAll(/\brpc\(([^)]*)\)(?!\s*:)/g)) {
      const literal = m[1]!.match(/^\s*"([a-z_]+)"\s*$/);
      if (literal) add(literal[1]!, []);
      // The only calls with the name in a variable are the adapter's and the store's, which pass it on.
      else expect(`${f}: rpc(${m[1]})`).toMatch(/^lib\/tutor\/(db|supabase-store)\.ts: rpc\(fn, args\)$/);
    }
  }
  return found;
}

/** Every table the store touches, with its columns, read by running each of its methods on a recording client. */
function tablesInCode() {
  type Use = { select: Set<string>; insert: Set<string>; update: Set<string>; filter: Set<string> };
  const used = new Map<string, Use>();
  const FILTERS = new Set(["eq", "neq", "lt", "lte", "gt", "gte", "in", "is", "like", "ilike", "order"]);
  const IGNORED = new Set(["limit", "single", "maybeSingle"]);
  const cols = (s: unknown) => String(s).split(",").map((c) => c.trim()).filter(Boolean);
  const builder = (u: Use): unknown =>
    new Proxy(
      {},
      {
        get: (_t, op: string) => (...args: unknown[]) => {
          if (op === "select") cols(args[0]).forEach((c) => u.select.add(c));
          else if (op === "insert" || op === "update") Object.keys(args[0] as object).forEach((c) => u[op].add(c));
          else if (FILTERS.has(op)) u.filter.add(String(args[0]));
          else if (!IGNORED.has(op)) throw new Error(`the store calls .${op}(): teach this test what it reads or writes`);
          return builder(u);
        },
      },
    );
  const sb = {
    auth: { getUser: () => Promise.resolve({ data: { user: null }, error: null }) },
    rpc: () => Promise.resolve({ data: null, error: null }),
    from: (table: string) => {
      const u = used.get(table) ?? { select: new Set(), insert: new Set(), update: new Set(), filter: new Set() };
      used.set(table, u);
      return builder(u);
    },
  };
  const store = supabaseStore(sb as never) as unknown as Record<string, unknown>;
  for (const [name, fn] of Object.entries(store)) {
    if (name === "auth" || name === "rpc" || typeof fn !== "function") continue;
    // A real value, then null, so both branches of a method that filters only sometimes run (selectMemories). A
    // method that can't take null throws before or after it records; what it recorded the first time is the same.
    (fn as (...a: unknown[]) => unknown)("view", "2026-12-14");
    try {
      (fn as (...a: unknown[]) => unknown)(null, "2026-12-14");
    } catch {
      // ignored: see above
    }
  }
  return used;
}

describe("the tutor's database contract (lib/tutor/db-contract.json)", () => {
  it("lists exactly the functions the app calls, each with exactly the arguments it passes", () => {
    const found = rpcsInCode();
    expect(sorted(found.keys())).toEqual(sorted(Object.keys(contract.rpc)));
    for (const [fn, args] of Object.entries(contract.rpc)) expect([fn, sorted(found.get(fn) ?? [])]).toEqual([fn, sorted(args)]);
  });

  it("lists exactly the tables the store reads and writes, with the columns it selects, inserts, updates and filters on", () => {
    const found = tablesInCode();
    expect(sorted(found.keys())).toEqual(sorted(Object.keys(contract.tables)));
    for (const [table, c] of Object.entries(contract.tables)) {
      const u = found.get(table)!;
      for (const k of ["select", "insert", "update", "filter"] as const) expect([table, k, sorted(u[k])]).toEqual([table, k, sorted(c[k])]);
    }
  });

  it("no tutor table is read or written anywhere but the store", () => {
    for (const f of [...files("lib"), ...files("app")]) {
      if (f === join("lib", "tutor", "supabase-store.ts")) continue;
      expect([f, [...read(f).matchAll(/\.from\(\s*["'`]((?:chat|quiz)_[a-z_]*)/g)].map((m) => m[1])]).toEqual([f, []]);
    }
  });

  it("the one error the app recognises by code is the one listed, matched as listed", () => {
    expect(contract.raises).toHaveLength(1);
    const { code, message } = contract.raises[0]!;
    expect(read("lib/tutor/db.ts")).toContain(`e.code === "${code}" && e.message === "${message}"`);
    expect(sorted([...read("lib/tutor/db.ts").matchAll(/\b(?:e|error)\.code === "([0-9A-Z]{5})"/g)].map((m) => m[1]!))).toEqual([code]);
  });
});
