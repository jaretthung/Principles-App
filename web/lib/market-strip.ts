/**
 * "Markets today": the pack's display.glance (analyst display.py) as rows on one shared axis.
 *
 * Every figure is the row's own: the level and change in their own units, the robust z for the mark, and the
 * stored counts for the rarity line. Nothing is derived beyond formatting, clamping the drawing, and choosing a
 * colour. `display` is optional, so a pack without it gives null and the page keeps its older numbers strip.
 */
import { delta, mediumDate, monthDay, num, printedSign, rarity, z as zText } from "@/lib/format";
import { spansOf, type Spans } from "@/lib/spans";

/** The drawn scale: the axis runs to ±3 usual daily swings, and a mark past it sits at the end with a break. */
export const Z_SCALE = 3;
/** The axis's half-width in z: just past the scale, so a dot at the end stays whole (the break glyph sits in the
 *  track's side padding). */
export const Z_DRAWN = 3.25;
/** A mark is coloured only past one usual daily swing. */
export const Z_COLOURED = 1;

/**
 * Short names for the twelve fixed rows, used when a row carries no `short` of its own (packs written before the
 * analyst added it). The pack's `short` wins when present; the full `name` stays the accessible name.
 */
export const SHORT_NAMES: Record<string, string> = {
  SPY: "S&P 500", QQQ: "Nasdaq 100", IWM: "Small caps", RSP: "Equal weight",
  DGS2: "2-year yield", DGS10: "10-year yield", "2s10s": "10y minus 2y", UUP: "Dollar",
  "HYG-IEF": "Credit", USO: "Oil", GLD: "Gold", VIX: "VIX",
};

type Kind = "fund" | "yield" | "curve" | "vix" | "credit";
const KINDS = new Set<Kind>(["fund", "yield", "curve", "vix", "credit"]);

export interface StripRow {
  id: string;
  /** What the row shows as its name. */
  short: string;
  /** The analyst's full name: the accessible name. */
  name: string;
  /** The level in its unit, or null where the row has none (funds) or it is missing. */
  level: string | null;
  /** The day's change in its unit, signed. */
  change: string | null;
  /** "from Dec 1" when the value is from an earlier day than the pack's. */
  from: string | null;
  stale: boolean;
  /** The analyst's reason the row has no value; such a row has no change, mark or rarity. */
  missing: string | null;
  /** Where the mark sits, 0–100 across the track; null: no mark (no score for the day). */
  x: number | null;
  /** Past the drawn scale: −1 below, 1 above, 0 inside. */
  beyond: -1 | 0 | 1;
  tone: "up" | "down" | "neutral";
  /**
   * The rarity, only when the move earned it, and always with its counts: a rate never shows without the n it is
   * taken over. `rate` ("≈ 1 in 230") is the short form, and the first part to go where width is short; `counts`
   * ("2 of 2,520 days", "Rarest of 2,520 days") always shows.
   */
  badge: { rate: string | null; counts: string } | null;
  /** That the change covers more than one session, in the pack's own words, or null (lib/spans.ts). */
  spans: Spans | null;
  /** The whole row in one sentence, for screen readers. */
  sentence: string;
}

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The change as shown, and as said: "−0.58%" / "down 0.58%"; and its sign as shown, which the row's colour follows. */
function changeOf(kind: Kind, c: number): { shown: string; said: string; dir: -1 | 0 | 1 } {
  const [digits, unit, spoken] =
    kind === "fund" ? [2, "%", "%"] :
    kind === "yield" || kind === "curve" ? [0, " bp", " basis points"] :
    kind === "vix" ? [1, " pts", " points"] :
    [2, " pts", " percentage points"];
  // The shared formatter: a change that prints as zero is "0.00", never "+0.00" or "−0.00", and is said "unchanged".
  const shown = `${delta(c, digits)}${unit}`;
  const dir = printedSign(c, digits);
  const said = dir === 0 ? "unchanged" : `${dir > 0 ? "up" : "down"} ${num(Math.abs(c), digits)}${spoken}`;
  return { shown, said, dir };
}

/** The level as shown, and as said; credit has none of its own, and shows the high-yield spread. */
function levelOf(kind: Kind, row: Record<string, unknown>, asof: string): { shown: string | null; said: string | null; from: string | null } {
  const l = row.level;
  if (kind === "yield" && finite(l)) return { shown: `${num(l, 2)}%`, said: `at ${num(l, 2)}%`, from: null };
  if (kind === "curve" && finite(l)) return { shown: `${num(l, 2)} pts`, said: `at ${num(l, 2)} percentage points`, from: null };
  if (kind === "vix" && finite(l)) return { shown: num(l, 1), said: `at ${num(l, 1)}`, from: null };
  if (kind === "credit") {
    const ctx = record(row.context);
    if (finite(ctx.level)) {
      const observed = str(ctx.observed);
      const from = ctx.stale === true && observed && observed !== asof ? monthDay(observed) : null;
      return {
        shown: `spread ${num(ctx.level, 2)} pts`,
        said: `high-yield spread ${num(ctx.level, 2)} percentage points${from ? `, as of ${mediumDate(observed!)}` : ""}`,
        from,
      };
    }
  }
  return { shown: null, said: null, from: null };
}

const sentenceCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One row, from whatever the pack holds: a row that is not the shape expected says so rather than guess. */
export function stripRow(raw: unknown, asof: string): StripRow {
  const row = record(raw);
  const id = str(row.id) ?? "?";
  const name = str(row.name) ?? id;
  const short = str(row.short) ?? SHORT_NAMES[id] ?? name;
  const base = { id, short, name, level: null, change: null, from: null, stale: false, x: null, beyond: 0 as const, tone: "neutral" as const, badge: null, spans: null };
  const kind = KINDS.has(row.kind as Kind) ? (row.kind as Kind) : null;
  const gone = (why: string): StripRow => ({ ...base, missing: sentenceCase(why), sentence: `${name}: ${why}.` });
  if (!kind) return gone("not available");
  const missing = str(row.missing);
  if (missing) return gone(missing);
  if (!finite(row.change)) return gone("not available");

  const observed = str(row.observed);
  const stale = row.stale === true && observed !== null && observed !== asof;
  const lv = levelOf(kind, row, asof);
  const ch = changeOf(kind, row.change);
  const zv = finite(row.z) ? row.z : null;

  const x = zv === null ? null : 50 + (Math.max(-Z_SCALE, Math.min(Z_SCALE, zv)) / Z_DRAWN) * 50;
  const beyond: -1 | 0 | 1 = zv === null || Math.abs(zv) <= Z_SCALE ? 0 : zv < 0 ? -1 : 1;
  // Colour only where the mark's side and the change's sign agree, past one usual swing, and the value is today's:
  // a small move can sit on the other side of the median from its sign, and a coloured mark there would contradict it.
  // The sign is the change's as printed beside it, so a change shown as zero ("0 bp") is never coloured.
  const dir = ch.dir;
  const tone = zv !== null && !stale && Math.abs(zv) >= Z_COLOURED && Math.sign(zv) === dir && dir !== 0 ? (dir > 0 ? "up" : "down") : "neutral";

  const nHistory = finite(row.n_history) ? row.n_history : 0;
  const r = rarity({
    percentile: finite(row.percentile) ? row.percentile : null, n_history: nHistory,
    n_as_extreme: finite(row.n_as_extreme) ? row.n_as_extreme : undefined, history_since: str(row.history_since),
  });
  // The rarity of an earlier day's value would read as today's, so a stale row has none. A badge for the record, for
  // a move as extreme on only one other day ("1 of N" is its own ratio), and for one with a ratio (k/n up to a tenth).
  const k = r.kind === "count" ? r.atLeast ?? null : null;
  const earned = nHistory > 0 && (r.kind === "record" || r.oneIn !== undefined || k === 1);
  const badge = stale || zv === null || !earned ? null : {
    rate: r.oneIn ? `≈\u00a01 in ${num(r.oneIn, 0)}` : null,
    counts: r.kind === "record" ? `Rarest of ${num(nHistory, 0)} days` : `${num(k ?? 0, 0)} of ${num(nHistory, 0)} days`,
  };

  const from = stale ? monthDay(observed!) : lv.from;
  const said = [lv.said, ch.said].filter(Boolean).join(", ");
  const asOf = stale ? `, as of ${mediumDate(observed!)}` : "";
  // The rarity is said whole, with its counts and the history it is counted over, wherever the badge shows.
  const unusual = zv === null ? "No score for the day" : `Robust z ${zText(zv)}${beyond ? ", past the drawn scale" : ""}${badge ? `. ${r.text}` : ""}`;
  const over = spansOf(row);
  // What its size was measured against goes with a size only.
  const spans = over && { change: over.change, size: zv === null ? null : over.size };
  return {
    ...base, level: lv.shown, change: ch.shown, from, stale, missing: null, x, beyond, tone, badge, spans,
    sentence: `${name}: ${said}${asOf}. ${spans?.change ? `${spans.change} ` : ""}${unusual}.${spans?.size ? ` ${spans.size}` : ""}`,
  };
}

/** The strip's rows, in the pack's order, or null when the pack has no glance to show. */
export function marketStrip(pack: { date?: unknown; display?: unknown }, asof: string): StripRow[] | null {
  const rows = record(record(pack.display).glance).rows;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return rows.map((r) => stripRow(r, asof));
}

/** The strip rows whose names say less than they mean: the yields, the dollar fund and the credit row. */
const YIELD_ROWS = new Set(["DGS2", "DGS10", "2s10s"]);

/**
 * Which of the note's sentences under the strip apply, decided by row id, never by a row's name. The rows are always
 * in the pack, so a sentence goes only with a row that has a value: one marked missing says nothing to explain.
 */
export interface StripNote { yields: boolean; dollar: boolean; credit: boolean }
export function stripNote(rows: readonly StripRow[]): StripNote | null {
  const shown = (id: string) => rows.some((r) => r.id === id && r.missing === null);
  const yields = [...YIELD_ROWS].some(shown);
  const dollar = shown("UUP");
  const credit = shown("HYG-IEF");
  return yields || dollar || credit ? { yields, dollar, credit } : null;
}

/**
 * A linked row's accessible name. It begins with the words shown on screen (WCAG 2.5.3, label in name), so a voice
 * user who says the visible label reaches it. When the row's sentence already contains them (case aside), the
 * sentence alone does it, and the label isn't said twice.
 */
export function stripLinkName(r: Pick<StripRow, "short" | "sentence">): string {
  const said = r.sentence.toLowerCase().includes(r.short.trim().toLowerCase());
  return `${said ? "" : `${r.short}. `}${r.sentence} Industries, by this driver.`;
}
