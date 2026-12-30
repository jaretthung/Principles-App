/**
 * get_day and get_morning: what the Day and Morning pages show, as data (fields cleared by the reviewer, 15:48Z 12-09).
 *
 * - A tool returns exactly what the page shows, and says plainly when something is absent: a written brief the page
 *   withholds is "withheld" with no text, a cause that isn't stored is {state: "none"}, never a missing key (G1, M3).
 * - A qualifier the page puts beside a figure travels with it as an enum (G2): a Markets row from an earlier day is
 *   quality "stale" with its as_of date, one with no value "missing"; a change the pack says covers more than one
 *   session has that count and the two stored phrases the page prints (spans, spans_reason, spans_caveat: on such a
 *   row only); a cause whose timing the page says was not confirmed is timing "not_confirmed". Nothing the page
 *   doesn't show is added.
 * - A brief written by code says so in the page's own two sentences (written_by_code): why the model did not write it, where
 *   the page gives a reason, and that no cause was looked for, or that none is given. Null for the model's brief.
 * - Stored text is the renderer's own words, joined from its segments, with citation segments left out. No source,
 *   URL, publisher, title or gist, ever.
 * - Never the card's check or label, cause candidates, past cases, similar trigger, split, news, explainers,
 *   data_quality, features or analogs.
 */
import { cardId } from "../describe";
import { isTicker } from "../entities";
import { stripRow } from "../market-strip";
import type { Edition, RowRead, Story } from "../morning";
import { READING_LABEL } from "../past-cases";
import { overOne } from "../spans";
import type { Brief, DataPack } from "../types";
import { checkWritten, FIT_WARNINGS, noCause, writtenByCode, type Cause, type DayCause, type Segment } from "../written";
import { explainersOf } from "../events";

const fin = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const val = (x: unknown): number | string | null => (typeof x === "number" ? fin(x) : typeof x === "string" && x.trim() ? x.trim().slice(0, 40) : null);
const str = (x: unknown, max = 80): string | null => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null);

/**
 * A run of segments as plain text: each segment's own text, citations left out. Where a dropped citation leaves a
 * space before punctuation ("rose [1]." → "rose."), the space goes too; nothing else is changed but runs of spaces.
 */
export function segText(segs: readonly Segment[] | null | undefined): string | null {
  if (!Array.isArray(segs)) return null;
  let out = "";
  let dropped = false;
  for (const s of segs) {
    if (!s || typeof s.text !== "string") continue;
    if (s.format === "source") {
      dropped = true;
      continue;
    }
    if (dropped && /^[.,;:!?)]/.test(s.text)) out = out.trimEnd();
    dropped = false;
    out += s.text;
  }
  const t = out.replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
}

const parasText = (ps: readonly Segment[][] | null | undefined): string | null => {
  if (!Array.isArray(ps)) return null;
  const t = ps.map((p) => segText(p)).filter((x): x is string => x !== null).join("\n\n");
  return t === "" ? null : t;
};

// ---------------------------------------------------------------------------------------------------------------
// Markets rows (Day page "Markets today", Morning page "Markets at the last close"): the strip's own row, as data.

export interface MarketOut {
  id: string;
  name: string;
  level: string | null;
  change: string | null;
  z: number | null;
  quality: "ok" | "stale" | "missing";
  as_of: string | null;
  /** Only where the change covers more than one session: how many, and the pack's own words for why and, where there
   *  is a z, for what its size was measured against (each null if it stored none). */
  spans?: number;
  spans_reason?: string | null;
  spans_caveat?: string | null;
}

export function marketsOut(rows: unknown, asof: string): MarketOut[] | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return rows.map((raw) => {
    const r = stripRow(raw, asof);
    const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (r.missing !== null) return { id: r.id, name: r.short, level: null, change: null, z: null, quality: "missing", as_of: null };
    const spans = overOne(rec.spans);
    const z = fin(rec.z);
    return {
      id: r.id,
      name: r.short,
      level: r.level,
      change: r.change,
      z,
      quality: r.stale ? "stale" : "ok",
      as_of: r.stale ? str(rec.observed, 10) : null,
      ...(spans === null ? {} : { spans, spans_reason: str(rec.spans_reason, 240) }),
      ...(spans === null || z === null ? {} : { spans_caveat: str(rec.spans_caveat, 240) }),
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// get_day

export type CauseOut =
  | { state: "none" }
  | { state: "withheld" }
  | {
      state: "stored";
      cause_type: string;
      basis: string;
      reported: string | null;
      reading_label: string | null;
      reading: string | null;
      timing: "not_confirmed" | null;
    };

/** A cause as the page shows it: the channel goes with the reported block when a source states it, else the reading. */
export function causeOut(c: Cause, timed: boolean): CauseOut {
  if (c.cause_type === "none_found" || c.basis === "unexplained") return { state: "none" };
  const channel = segText(c.channel);
  const reported = [segText(c.reported), c.channel_sourced ? channel : null].filter((x): x is string => x !== null).join(" ") || null;
  const reading = [c.channel_sourced ? null : channel, segText(c.reading)].filter((x): x is string => x !== null).join(" ") || null;
  const fit = c.cause_fit;
  return {
    state: "stored",
    cause_type: c.cause_type,
    basis: c.basis,
    reported,
    reading_label: reading ? str(c.reading_label, 120) : null,
    reading,
    timing: timed && fit && FIT_WARNINGS.includes(fit.verdict) && reported ? "not_confirmed" : null,
  };
}

export interface DayOut {
  found: true;
  date: string;
  verdict: string | null;
  markets: MarketOut[] | { state: "none" };
  glance: { ticker: string; return: number | null; z: number | null }[];
  cards: { id: string; name: string; ticker: string | null; return: number | null; z: number | null; what_happened: string | null; cause: CauseOut }[];
  events: { name: string; time_et: string | null; actual: number | string | null; expected: number | string | null; prior: number | string | null; unit: string | null }[];
  sectors: { sector: string; return: number | null }[];
  written: "shown" | "withheld" | "none";
  written_by_code: string | null;
  headline: string | null;
  summary: string | null;
  day_cause: (CauseOut & { label?: string | null }) | { state: "none" } | { state: "withheld" };
  omitted: { cards: number; sectors: number };
  link: string;
}

const VERDICTS = ["quiet", "busy", "unusual"];

export function dayOut(brief: Pick<Brief, "date" | "data_pack" | "pack_hash" | "written">): DayOut {
  const pack = brief.data_pack as DataPack;
  const date = brief.date;
  const eventIds = (explainersOf(pack)?.items ?? []).filter((e) => e.status === "pass").map((e) => e.id);
  const cards = Array.isArray(pack.cards) ? pack.cards : [];
  const written = checkWritten(brief.written, date, cards.map(cardId), brief.pack_hash, eventIds);

  const moves = new Map<string, { return: number | null; z: number | null }>();
  for (const r of [...(pack.movers_by_rarity ?? []), ...(pack.glance ?? [])]) {
    if (r && typeof r.ticker === "string" && isTicker(r.ticker)) moves.set(r.ticker, { return: fin(r.return), z: fin(r.z) });
  }
  const glance = (pack.glance ?? [])
    .filter((r) => typeof r?.ticker === "string" && isTicker(r.ticker))
    .map((r) => ({ ticker: r.ticker, return: fin(r.return), z: fin(r.z) }));

  const unwritten: CauseOut = written.state === "withheld" ? { state: "withheld" } : { state: "none" };
  const cardRows = cards.map((c) => {
    const id = cardId(c);
    const ticker = c.ticker ?? (isTicker(c.subject) ? c.subject : null);
    const move = ticker ? moves.get(ticker) : undefined;
    const w = written.state === "shown" ? written.byCard.get(id) : undefined;
    return {
      id,
      name: str(c.display, 120) ?? str(c.subject, 120) ?? id,
      ticker,
      return: move?.return ?? null,
      z: move?.z ?? null,
      what_happened: w ? segText(w.what_happened) : null,
      cause: w ? causeOut(w, true) : unwritten,
    };
  });

  const events = ((pack.events_today ?? []) as unknown as Record<string, unknown>[]).flatMap((e) => {
    const name = str(e?.name);
    return name ? [{ name, time_et: str(e.time_et, 16), actual: val(e.actual), expected: val(e.expected), prior: val(e.prior), unit: str(e.unit, 16) }] : [];
  });

  const sectors = (pack.sector_table ?? [])
    .filter((s) => typeof s?.sector === "string")
    .map((s) => ({ sector: s.sector, return: fin(s.return) }));

  let dayCause: DayOut["day_cause"];
  if (written.state !== "shown") dayCause = unwritten;
  else {
    const dc = written.brief.day_cause as DayCause | undefined;
    const c = dc ? causeOut(dc, false) : ({ state: "none" } as const);
    dayCause = c.state === "stored" ? { ...c, label: str(dc?.label, 120) } : c;
  }

  const verdict = pack.chance?.verdict;
  const markets = marketsOut((pack.display as { glance?: { rows?: unknown } } | undefined)?.glance?.rows, date);
  return {
    found: true,
    date,
    verdict: VERDICTS.includes(verdict) ? verdict : null,
    markets: markets ?? { state: "none" },
    glance,
    cards: cardRows,
    events,
    sectors,
    written: written.state,
    written_by_code: written.state === "shown" ? [writtenByCode(written.brief), noCause(written.brief)].filter(Boolean).join(" ") || null : null,
    headline: written.state === "shown" ? segText(written.brief.headline) : null,
    summary: written.state === "shown" ? segText(written.brief.summary) : null,
    day_cause: dayCause,
    omitted: { cards: 0, sectors: 0 },
    link: `[[day:${date}]]`,
  };
}

/**
 * G3: over the size cap, keep the rarest cards (|z| descending, no z last) and the biggest sector moves (|return|
 * descending), drop the tails, and say how many went. Cards go first, since they carry the text. Null when even the
 * core without any card or sector is over the cap.
 */
export function fitDay(d: DayOut, size: (d: DayOut) => number, cap: number): DayOut | null {
  if (size(d) <= cap) return d;
  const mag = (x: number | null) => (x === null ? -1 : Math.abs(x));
  const cards = [...d.cards].sort((a, b) => mag(b.z) - mag(a.z));
  const sectors = [...d.sectors].sort((a, b) => mag(b.return) - mag(a.return));
  const at = (nc: number, ns: number): DayOut => ({
    ...d,
    cards: cards.slice(0, nc),
    sectors: sectors.slice(0, ns),
    omitted: { cards: cards.length - nc, sectors: sectors.length - ns },
  });
  for (let nc = cards.length - 1; nc >= 0; nc--) {
    const t = at(nc, sectors.length);
    if (size(t) <= cap) return t;
  }
  for (let ns = sectors.length - 1; ns >= 0; ns--) {
    const t = at(0, ns);
    if (size(t) <= cap) return t;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// get_morning

export type MorningOut =
  | { found: false; reason: "none" }
  | { found: false; reason: "not_shown"; older: string | null }
  | {
      found: true;
      date: string;
      trading_day: boolean;
      closed: string | null;
      opener: string | null;
      markets: { basis_date: string; rows: MarketOut[] } | { state: "none" };
      stories: { headline: string; what_happened: string | null; why_state: "reported" | "unexplained"; why: string | null; unexplained_text: string | null; reading: { label: string; text: string } | null; chain: string[] | null }[];
      quick_hits: string[];
      agenda: { day: string; items: { name: string; time_et: string | null; kind: string; expected: number | null; prior: null; unit: string | null; basis: ExpectedBasis | null }[] };
    };

/**
 * The page's "How it reaches prices" steps, as ordered texts: "Cause: …", "Through: …", "Could affect: …" (each only
 * when the page prints it), then the channel text with its citations stripped; the page's label for a reading comes first,
 * since none of it is a source's. Given only for a reported story, the state in
 * which the page shows why, so it never sits beside unexplained text (M3). The card title is not given.
 */
function chainOut(s: Story): string[] | null {
  if (s.why_state !== "reported" || !s.chain) return null;
  const c = s.chain;
  const steps = [`${READING_LABEL}:`, `Cause: ${c.cause_type.label}`];
  if (c.via.length > 0) steps.push(`Through: ${c.via.map((v) => v.label).join(", ")}`);
  if (c.moved.length > 0) steps.push(`Could affect: ${c.moved.map((v) => v.label).join(", ")}`);
  const channel = parasText(c.channel);
  if (channel) steps.push(channel);
  return steps;
}

function storyOut(s: Story) {
  const reported = s.why_state === "reported";
  const readingText = s.reading ? parasText(s.reading.paragraphs) : null;
  return {
    chain: chainOut(s),
    headline: s.headline,
    what_happened: parasText(s.what_happened),
    why_state: s.why_state,
    why: reported ? parasText(s.why) : null,
    unexplained_text: reported ? null : s.unexplained_text,
    reading: s.reading && readingText ? { label: s.reading.label, text: readingText } : null,
  };
}

/**
 * M1: only an ok edition that parses gives content. None (or no table) → reason "none"; a doubted newest → "not_shown"
 * with the date before it, never its text.
 * M2: an agenda item never carries an actual: the calendar is what was due when the edition was written, and a later
 * read's figure would look ahead. Its expected figure is given as data (value and unit, the meaning get_day's events
 * have) only when the page prints that item's expectation and the row stores both; otherwise null. No prior is stored.
 */
/**
 * The agenda's stored expected figures, by item key, from the stored render: only where the page prints that item's
 * expectation (text and label stored, basis not "none") and the row stores a finite value with a unit.
 */
/**
 * What an expected figure is, as a fixed word, never the stored label (which can name a vendor). The Morning page
 * prints an expectation for every basis but "none", so each basis of the morning contract has its word (the
 * reviewer's rule: exactly what the page shows). A basis outside the contract has no word and gives no figure.
 */
export type ExpectedBasis = "consensus" | "data_provider_estimate" | "proxy";
const EXPECTED_BASIS: Readonly<Record<string, ExpectedBasis>> = { consensus: "consensus", provider_estimate: "data_provider_estimate", proxy: "proxy" };

export function agendaExpected(render: unknown): Map<string, { value: number; unit: string; basis: ExpectedBasis }> {
  const out = new Map<string, { value: number; unit: string; basis: ExpectedBasis }>();
  const rec = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const items = rec(rec(render)?.agenda)?.items;
  if (!Array.isArray(items)) return out;
  for (const raw of items) {
    const it = rec(raw);
    const e = rec(it?.expectation);
    const key = str(it?.key, 200);
    if (!key || !e || e.basis === "none" || !str(e.text) || !str(e.basis_label)) continue;
    const unit = str(e.unit);
    const basis = typeof e.basis === "string" && Object.hasOwn(EXPECTED_BASIS, e.basis) ? EXPECTED_BASIS[e.basis]! : null;
    if (typeof e.value === "number" && Number.isFinite(e.value) && unit && basis) out.set(key, { value: e.value, unit, basis });
  }
  return out;
}

export function morningOut(read: RowRead | { state: "not_set_up" }, older: string | null, render: unknown = null): MorningOut {
  if (read.state === "doubted") return { found: false, reason: "not_shown", older };
  if (read.state !== "ok") return { found: false, reason: "none" };
  const e: Edition = read.edition;
  const expected = agendaExpected(render);
  const basis = e.markets.basis_date;
  const rows = basis ? marketsOut(e.markets.rows, basis) : null;
  return {
    found: true,
    date: e.date,
    trading_day: e.trading_day,
    closed: e.closed ? e.closed.text : null,
    opener: parasText(e.opener),
    markets: basis && rows ? { basis_date: basis, rows } : { state: "none" },
    stories: e.stories.map(storyOut),
    quick_hits: e.quick_hits.map((q) => parasText(q.paragraphs)).filter((x): x is string => x !== null),
    agenda: {
      day: e.agenda.day,
      items: e.agenda.items.map((it) => ({
        name: it.name,
        time_et: it.time_et,
        kind: it.kind,
        expected: it.expectation ? (expected.get(it.key)?.value ?? null) : null,
        prior: null,
        unit: it.expectation ? (expected.get(it.key)?.unit ?? null) : null,
        basis: it.expectation ? (expected.get(it.key)?.basis ?? null) : null,
      })),
    },
  };
}
