import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { SIDES_RELEASE } from "@/lib/library";

// The thing a principle names is a principle, never a "claim": the planner's rule. Jobless claims are the release,
// and stay. Stored text a page prints verbatim is the build session's, and is not checked here.

// The parser Next itself compiles these files with (the project's TypeScript is the native build, with no parser to call).
const swc = createRequire(import.meta.url)("next/dist/build/swc") as {
  loadBindings: () => Promise<unknown>;
  parse: (src: string, o: { filename: string; isModule: boolean }) => Promise<Node>;
};
type Node = { type?: string; [k: string]: unknown };

/** Not shown to a reader: module paths, the server log, and attributes a reader never sees (class, id, test ids, hrefs). */
const READER_ATTRS = new Set(["aria-label", "title", "alt", "placeholder", "label"]);
const name = (n: unknown) => (n as { value?: string } | null)?.value;
function skipped(n: Node): boolean {
  if (n.type === "ImportDeclaration" || n.type === "ExportAllDeclaration" || n.type === "ExportNamedDeclaration" && n.source) return true;
  if (n.type === "JSXAttribute") return !READER_ATTRS.has(name(n.name) ?? "");
  if (n.type === "CallExpression") {
    const c = n.callee as Node;
    return c.type === "MemberExpression" && name(c.object) === "console";
  }
  return false;
}

/** Every string this code could show: string literals, template parts and JSX text in lib/, components/ and app/. */
async function shownStrings(): Promise<{ at: string; text: string }[]> {
  await swc.loadBindings();
  const out: { at: string; text: string }[] = [];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f) && !f.endsWith(".d.ts")) files.push(p);
    }
  };
  for (const d of ["lib", "components", "app"]) walk(d);
  for (const at of files) {
    const visit = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(visit);
      if (!n || typeof n !== "object") return;
      const node = n as Node;
      if (skipped(node)) return;
      if (node.type === "StringLiteral" || node.type === "JSXText") out.push({ at, text: String(node.value) });
      if (node.type === "TemplateElement") out.push({ at, text: String(node.cooked ?? node.raw) });
      for (const [k, v] of Object.entries(node)) if (k !== "span") visit(v);
    };
    visit(await swc.parse(readFileSync(at, "utf8"), { filename: at, isModule: true }));
  }
  return out;
}

/** A URL piece, a key or an id ("?claim=", "claim-", "claim"): no space and no sentence punctuation. */
const idLike = (s: string) => /^[\w?=/&.#-]*$/.test(s);

describe("wording the front end owns", () => {
  it("no string a page could show calls a principle a claim", async () => {
    const strings = await shownStrings();
    // The scan reads the code: it finds what it must, or it proves nothing.
    expect(strings.some((s) => s.text.includes("Each principle’s hit rate"))).toBe(true);
    const bad = strings.filter((s) => !idLike(s.text) && /\bclaims?\b/i.test(s.text.replace(/\bjobless claims\b/gi, "")));
    expect(bad.map((s) => `${s.at}: ${s.text.trim()}`)).toEqual([]);
  });

  it("the sides sentence, as ruled", () => {
    expect(SIDES_RELEASE).toBe(
      "Today’s figure decided; measured from the stored history, this release falls on the other side of the principle’s threshold.",
    );
  });
});
