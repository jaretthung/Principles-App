// For the paint report only, and not for merging: a stylesheet taken apart into its rules, and a search for the
// smallest part of a list that still does something.

/** One rule with the blocks it stands in (@media, @supports), and which top-level piece of the file it came from. */
export type Rule = { inside: string[]; head: string; body: string; piece: number };

/** Where the block or statement that starts at `i` ends (past its "}" or ";"), and where its "{" is. */
function next(css: string, i: number): { open: number; end: number } {
  let depth = 0, open = -1;
  for (let k = i; k < css.length; k++) {
    const c = css[k];
    if (c === "\\") { k++; continue; }
    if (c === '"' || c === "'") { for (k++; k < css.length && css[k] !== c; k++) if (css[k] === "\\") k++; continue; }
    if (c === "/" && css[k + 1] === "*") { k = css.indexOf("*/", k + 2) + 1; if (k === 0) break; continue; }
    if (c === "{") { if (depth++ === 0) open = k; }
    else if (c === "}") { if (--depth === 0) return { open, end: k + 1 }; }
    else if (c === ";" && depth === 0) return { open: -1, end: k + 1 };
  }
  return { open, end: css.length };
}

/** Every rule in file order. A run of plain rules between two @-blocks is one piece, and so is each @-block. */
export function rulesOf(css: string): Rule[] {
  const out: Rule[] = [];
  let piece = -1, plain = false;
  const walk = (text: string, inside: string[]) => {
    for (let i = 0; i < text.length;) {
      const { open, end } = next(text, i);
      const head = text.slice(i, open < 0 ? end : open).trim();
      const body = open < 0 ? "" : text.slice(open + 1, end - 1);
      i = end;
      if (!head) continue;
      const group = /^@(media|supports|layer|container)\b/.test(head) && open >= 0;
      if (inside.length === 0) { if (group || !plain) piece++; plain = !group; }
      if (group) walk(body, [...inside, head]);
      else out.push({ inside, head, body, piece });
    }
  };
  walk(css, []);
  return out;
}

/** The declarations of one rule, each as a rule of its own (what has rules inside it stays whole). */
export function declarationsOf(r: Rule): Rule[] {
  if (r.head.startsWith("@") || r.body.includes("{")) return [r];
  const out: Rule[] = [];
  for (let i = 0; i < r.body.length;) {
    const { end } = next(r.body, i);
    const d = r.body.slice(i, end).replace(/;$/, "").trim();
    if (d) out.push({ ...r, body: d });
    i = end;
  }
  return out;
}

const text = (r: Rule) => r.inside.reduceRight((s, w) => `${w}{${s}}`, r.body || !r.head.endsWith(";") ? `${r.head}{${r.body}}` : r.head);
export const sheetOf = (rules: Rule[]) => rules.map(text).join("\n");

/** Out of time: the search stops and says what it had. */
export class OutOfTime extends Error {}

/**
 * The smallest part of `items` for which `holds` is still true, given that it is true of them all: halves, then
 * quarters, and so on, each part alone and then everything but it. Nothing can be taken out of what it returns.
 */
export async function smallest<T>(items: T[], holds: (part: T[]) => Promise<boolean>, kept: (part: T[]) => void = () => {}): Promise<T[]> {
  let now = items, n = 2;
  while (now.length > 1) {
    const size = Math.ceil(now.length / n);
    const parts = Array.from({ length: Math.ceil(now.length / size) }, (_, i) => now.slice(i * size, (i + 1) * size));
    let hit: T[] | null = null, finer = 2;
    for (const p of parts) if (await holds(p)) { hit = p; break; }
    if (!hit && parts.length > 2) for (const p of parts) {
      const rest = now.filter((x) => !p.includes(x));
      if (await holds(rest)) { hit = rest; finer = Math.max(parts.length - 1, 2); break; }
    }
    if (hit) { now = hit; n = finer; kept(now); continue; }
    if (size === 1) break;
    n = Math.min(now.length, n * 2);
  }
  return now;
}
