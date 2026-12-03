import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

// The parser Next itself compiles these files with (the project's TypeScript is the native build, with no parser to call).
const swc = createRequire(import.meta.url)("next/dist/build/swc") as {
  loadBindings: () => Promise<unknown>;
  parse: (src: string, o: { filename: string; isModule: boolean }) => Promise<Node>;
};
export type Node = { type?: string; [k: string]: unknown };

/**
 * Not shown to a reader: module paths, the server log, and the few attributes a reader never sees (class, id, key,
 * href, data-*). Every other attribute is read, a component's own props included: a label passed down is shown.
 */
const HIDDEN_ATTRS = new Set(["className", "id", "key", "href"]);
const name = (n: unknown) => (n as { value?: string } | null)?.value;
function skipped(n: Node): boolean {
  if (n.type === "ImportDeclaration" || n.type === "ExportAllDeclaration" || n.type === "ExportNamedDeclaration" && n.source) return true;
  if (n.type === "JSXAttribute") {
    const a = name(n.name) ?? "";
    return HIDDEN_ATTRS.has(a) || a.startsWith("data-");
  }
  if (n.type === "CallExpression") {
    const c = n.callee as Node;
    return c.type === "MemberExpression" && name(c.object) === "console";
  }
  return false;
}

/** The source files a reader's pages are built from: lib/, components/ and app/. */
export function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f) && !f.endsWith(".d.ts")) files.push(p);
    }
  };
  for (const d of ["lib", "components", "app"]) walk(d);
  return files;
}

/** Every string a source text could show: string literals, template parts and JSX text. */
export async function stringsIn(src: string, at: string): Promise<{ at: string; text: string }[]> {
  await swc.loadBindings();
  const out: { at: string; text: string }[] = [];
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!n || typeof n !== "object") return;
    const node = n as Node;
    if (skipped(node)) return;
    if (node.type === "StringLiteral" || node.type === "JSXText") out.push({ at, text: String(node.value) });
    if (node.type === "TemplateElement") out.push({ at, text: String(node.cooked ?? node.raw) });
    for (const [k, v] of Object.entries(node)) if (k !== "span") visit(v);
  };
  visit(await swc.parse(src, { filename: at, isModule: true }));
  return out;
}

/** Every string this code could show, in lib/, components/ and app/. */
export async function shownStrings(): Promise<{ at: string; text: string }[]> {
  const out: { at: string; text: string }[] = [];
  for (const at of sourceFiles()) out.push(...await stringsIn(readFileSync(at, "utf8"), at));
  return out;
}

/**
 * A URL piece, a key or an id ("?claim=", "claim_id", "claim"): no space or sentence punctuation, and either a URL or
 * key character (? = - _) or all lower case. A bare "Claim" is a label, not an id.
 */
export const idLike = (s: string) => /^[\w?=/&.#-]*$/.test(s) && (/[?=_-]/.test(s) || s === s.toLowerCase());


/** Every glossary id the code names: <Term id="…"> and entry("…"), with the file it is in. */
export async function termUses(): Promise<{ at: string; id: string }[]> {
  await swc.loadBindings();
  const out: { at: string; id: string }[] = [];
  for (const at of sourceFiles()) {
    const visit = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(visit);
      if (!n || typeof n !== "object") return;
      const node = n as Node;
      if (node.type === "JSXOpeningElement" && name(node.name) === "Term") {
        for (const a of node.attributes as Node[]) {
          if (a.type === "JSXAttribute" && name(a.name) === "id") out.push({ at, id: String(name(a.value)) });
        }
      }
      if (node.type === "CallExpression" && name(node.callee) === "entry") {
        const arg = (node.arguments as { expression: Node }[])[0]?.expression;
        if (arg?.type === "StringLiteral") out.push({ at, id: String(arg.value) });
      }
      for (const [k, v] of Object.entries(node)) if (k !== "span") visit(v);
    };
    visit(await swc.parse(readFileSync(at, "utf8"), { filename: at, isModule: true }));
  }
  return out;
}
