/**
 * The morning briefing: its shape (morning-render/1, the analyst's mca.morning), and whether a reader may see it.
 *
 * The page reads one stored edition and prints it: every string as React text (never as markup), every value as the
 * writer's renderer wrote it. Nothing here computes a figure or counts anything for the reader.
 *
 * An edition fails closed, and the page shows none, when anything about it is doubtful:
 *   - it is in a shape version this code does not know, or for another date than the row's;
 *   - its status is not ok (a withheld edition is never shown);
 *   - any paragraph is not a list of segments, or a segment failed to render ("[?]" or an error);
 *   - a citation points at a source the edition doesn't list;
 *   - a story has no headline, or neither why nor the words for an unexplained move.
 * A source whose link is not http(s) is listed as plain text, never as a link.
 */
import { eventHref } from "./events";
import { mediumDate } from "./format";
import type { Segment } from "./written";

export const MORNING_VERSION = "morning-render/1";

/** A paragraph: a list of segments, plain text or a citation of a source by its number. */
export type Paragraph = Segment[];

export interface Labelled { key: string; label: string }

export interface MorningSource {
  n: number;
  publisher: string | null;
  title: string;
  published_at: string | null;
  precision: "minute" | "hour" | "day" | null;
  url: string;
  gist: string | null;
  /** Published before the last close: context for a story's why, not overnight news. */
  background: boolean;
}

export interface Story {
  key: string;
  tag: Labelled;
  headline: string;
  what_happened: Paragraph[];
  why_state: "reported" | "unexplained";
  why: Paragraph[];
  unexplained_text: string | null;
  reading: { label: string; paragraphs: Paragraph[] } | null;
  chain: { cause_type: Labelled; via: Labelled[]; channel: Paragraph[]; moved: Labelled[] } | null;
  principles: { id: string; version: number; statement: string }[];
  watch: { key: string; label: string; time_et: string | null } | null;
}

/** The expected figure as code wrote it for display ("$2.44"), and whose figure it is. The page prints only these. */
export interface Expectation { text: string; basis_label: string }

export interface AgendaItem {
  key: string;
  name: string;
  time_et: string | null;
  kind: "release" | "earnings" | "other" | string;
  earnings_timing: string | null;
  expectation: Expectation | null;
}

export interface Edition {
  version: typeof MORNING_VERSION;
  date: string;
  written_at: string | null;
  written_at_et: string | null;
  written_by: "model" | "code";
  fallback: { reason: string; text: string } | null;
  reading_minutes: number | null;
  trading_day: boolean;
  closed: { reason: string; text: string; holiday_name: string | null } | null;
  day_brief_exists: boolean;
  opener: Paragraph[] | null;
  few_stories_note: string | null;
  markets: { basis_date: string | null; basis_label: string | null; rows: unknown[]; note: string | null };
  stories: Story[];
  quick_hits: { paragraphs: Paragraph[]; undated: boolean }[];
  sources: MorningSource[];
  agenda: { day: string; is_today: boolean; items: AgendaItem[]; next: { day: string; label: string; text: string }[] };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A citation of the source numbered `value`. */
export const isCite = (s: Segment) => s.format === "source";

/** Thrown inside the reader: the edition is not shown. */
class Doubt extends Error {}
const doubt = (why: string): never => { throw new Doubt(why); };

function labelled(v: unknown, where: string): Labelled {
  const r = record(v);
  const key = str(r.key), label = str(r.label);
  if (!key || !label) doubt(`${where} has no key or label`);
  return { key: key!, label: label! };
}

/** Paragraphs: each a list of segments that rendered, every citation to a listed source. */
function paragraphs(v: unknown, where: string, sources: ReadonlySet<number>): Paragraph[] {
  if (!Array.isArray(v)) doubt(`${where} is not a list of paragraphs`);
  return (v as unknown[]).map((p, i) => {
    if (!Array.isArray(p)) doubt(`${where}[${i}] is not a list of segments`);
    return (p as unknown[]).map((raw, j) => {
      const s = record(raw) as unknown as Segment;
      if (typeof s.text !== "string") doubt(`${where}[${i}][${j}] has no text`);
      if (s.error !== undefined || s.text.includes("[?]")) doubt(`${where}[${i}][${j}] did not render`);
      if (isCite(s) && !(typeof s.value === "number" && sources.has(s.value))) doubt(`${where}[${i}][${j}] cites a source that is not listed`);
      return s;
    });
  });
}

const hasText = (ps: Paragraph[]) => ps.some((p) => p.some((s) => s.text.trim() !== ""));

function source(v: unknown, i: number): MorningSource {
  const r = record(v);
  const n = r.n, title = str(r.title), url = typeof r.url === "string" ? r.url : "";
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) doubt(`sources[${i}] has no number`);
  if (!title) doubt(`sources[${i}] has no title`);
  const precision = r.precision === "minute" || r.precision === "hour" || r.precision === "day" ? r.precision : null;
  return {
    n: n as number, publisher: str(r.publisher), title: title!, published_at: str(r.published_at), precision, url,
    gist: str(r.gist), background: r.background === true,
  };
}

function story(v: unknown, i: number, cited: ReadonlySet<number>): Story {
  const r = record(v);
  const where = `stories[${i}]`;
  const key = str(r.key), headline = str(r.headline);
  if (!key) doubt(`${where} has no key`);
  if (!headline) doubt(`${where} has no headline`);
  const why_state = r.why_state === "reported" || r.why_state === "unexplained" ? r.why_state : doubt(`${where} has no why_state`);
  const why = r.why === null || r.why === undefined ? [] : paragraphs(r.why, `${where}.why`, cited);
  const unexplained_text = str(r.unexplained_text);
  if (why_state === "reported" && !hasText(why)) doubt(`${where} is reported with no why`);
  if (why_state === "unexplained" && !unexplained_text) doubt(`${where} is unexplained with no words for it`);
  const rd = r.reading === null || r.reading === undefined ? null : record(r.reading);
  const reading = rd ? { label: str(rd.label) ?? doubt(`${where}.reading has no label`), paragraphs: paragraphs(rd.paragraphs, `${where}.reading`, cited) } : null;
  const ch = r.chain === null || r.chain === undefined ? null : record(r.chain);
  const chain = ch ? {
    cause_type: labelled(ch.cause_type, `${where}.chain.cause_type`),
    via: list(ch.via).map((x, j) => labelled(x, `${where}.chain.via[${j}]`)),
    channel: ch.channel === null || ch.channel === undefined ? [] : paragraphs(ch.channel, `${where}.chain.channel`, cited),
    moved: list(ch.moved).map((x, j) => labelled(x, `${where}.chain.moved[${j}]`)),
  } : null;
  const principles = list(r.principles).flatMap((p) => {
    const pr = record(p);
    const id = str(pr.id), statement = str(pr.statement);
    return id && statement ? [{ id, version: typeof pr.version === "number" ? pr.version : 0, statement }] : [];
  });
  const w = r.watch === null || r.watch === undefined ? null : record(r.watch);
  const watch = w && str(w.key) && str(w.label) ? { key: str(w.key)!, label: str(w.label)!, time_et: str(w.time_et) } : null;
  return {
    key: key!, tag: labelled(r.tag, `${where}.tag`), headline: headline!,
    what_happened: paragraphs(r.what_happened, `${where}.what_happened`, cited),
    why_state, why, unexplained_text, reading, chain, principles, watch,
  };
}

function agendaItem(v: unknown, i: number): AgendaItem {
  const r = record(v);
  const key = str(r.key), name = str(r.name);
  if (!key || !name) doubt(`agenda.items[${i}] has no key or name`);
  const e = r.expectation === null || r.expectation === undefined ? null : record(r.expectation);
  // Only the stored display text and its label are printed; the page formats no number. No text, no label,
  // or a basis of "none": no expectation line, and the item still shows.
  const text = e ? str(e.text) : null, basis_label = e ? str(e.basis_label) : null;
  const expectation = e && text && basis_label && e.basis !== "none" ? { text, basis_label } : null;
  return {
    key: key!, name: name!, time_et: str(r.time_et), kind: str(r.kind) ?? "other",
    earnings_timing: str(r.earnings_timing), expectation,
  };
}

/**
 * The edition a stored render holds, or null (with the reason, for the server's log) when it must not be shown.
 * `date`: the row's date, which the render must be for.
 */
export function readEdition(raw: unknown, date: string): { edition: Edition } | { withheld: string } {
  try {
    const r = record(raw);
    if (r.version !== MORNING_VERSION) doubt(`version ${String(r.version)} is not ${MORNING_VERSION}`);
    if (typeof r.date !== "string" || !ISO_DATE.test(r.date) || r.date !== date) doubt(`it is for ${String(r.date)}, not ${date}`);
    if (r.status !== "ok") doubt(`its status is ${String(r.status)}`);
    const written_by = r.written_by === "model" || r.written_by === "code" ? r.written_by : doubt("it does not say who wrote it");

    const sources = list(r.sources).map(source);
    const cited = new Set(sources.map((s) => s.n));
    if (cited.size !== sources.length) doubt("two sources share a number");

    const fb = r.fallback === null || r.fallback === undefined ? null : record(r.fallback);
    const fallback = fb ? { reason: str(fb.reason) ?? "", text: str(fb.text) ?? doubt("its fallback has no text") } : null;
    const opener = r.opener === null || r.opener === undefined ? null : paragraphs(r.opener, "opener", cited);
    if (!opener && !fallback) doubt("it has neither an opener nor a fallback's text");

    const cl = r.closed === null || r.closed === undefined ? null : record(r.closed);
    const closed = cl ? { reason: str(cl.reason) ?? "", text: str(cl.text) ?? doubt("its closed note has no text"), holiday_name: str(cl.holiday_name) } : null;

    const m = record(r.markets);
    const ag = record(r.agenda);
    if (!str(ag.day) || !ISO_DATE.test(String(ag.day))) doubt("its agenda has no day");

    const edition: Edition = {
      version: MORNING_VERSION, date: r.date as string,
      written_at: str(r.written_at), written_at_et: str(r.written_at_et), written_by: written_by!,
      fallback, reading_minutes: typeof r.reading_minutes === "number" && r.reading_minutes > 0 ? r.reading_minutes : null,
      trading_day: r.trading_day !== false, closed, day_brief_exists: r.day_brief_exists === true,
      opener, few_stories_note: str(r.few_stories_note),
      markets: {
        basis_date: str(m.basis_date), basis_label: str(m.basis_label), rows: list(m.rows), note: str(m.note),
      },
      stories: list(r.stories).map((s, i) => story(s, i, cited)),
      quick_hits: list(r.quick_hits).map((q, i) => ({
        paragraphs: paragraphs(record(q).paragraphs, `quick_hits[${i}]`, cited), undated: record(q).undated === true,
      })),
      sources,
      agenda: {
        day: ag.day as string, is_today: ag.is_today === true,
        items: list(ag.items).map(agendaItem),
        next: list(ag.next).flatMap((x) => {
          const n = record(x);
          return str(n.day) && str(n.label) && str(n.text) ? [{ day: n.day as string, label: n.label as string, text: n.text as string }] : [];
        }),
      },
    };
    return { edition };
  } catch (e) {
    if (e instanceof Doubt) return { withheld: e.message };
    throw e;
  }
}

/**
 * A stored row as the page may use it: none (no row), doubted (a row the reader won't show, with why, for the server's
 * log), or its edition. /morning tells the first two apart: "no briefing yet" would be false for a doubted one.
 */
export type RowRead = { state: "none" } | { state: "doubted"; date: string; why: string } | { state: "ok"; edition: Edition };
export function readRow(row: { date?: unknown; status?: unknown; render?: unknown } | null | undefined): RowRead {
  if (!row || row.status !== "ok" || typeof row.date !== "string") return { state: "none" };
  const date = row.date.slice(0, 10);
  const r = readEdition(row.render, date);
  return "withheld" in r ? { state: "doubted", date, why: r.withheld } : { state: "ok", edition: r.edition };
}

/**
 * The agenda day's events that open a view on that day's page: only the ids that day's brief has an event explainer
 * for. None before that day's brief exists, and none for a key it has no explainer for: never a link that opens nothing.
 */
export interface EventDay { has: (key: string) => boolean; href: (key: string) => string }

/** The links for an agenda day whose brief has event explainers with these ids. */
export function eventDayOf(day: string, ids: readonly string[]): EventDay {
  const set = new Set(ids);
  return { has: (k) => set.has(k), href: (k) => (set.has(k) ? eventHref(day, { id: k }) : "") };
}

/** Where a story's watch, or a calendar item, is on the page. Keys are the analyst's agenda keys. */
export const agendaAnchor = (key: string) => `agenda-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
export const sourceAnchor = (n: number) => `source-${n}`;
export const storyAnchor = (key: string) => `story-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;

/** When a source was published, as precisely as it is known: "8:05 a.m. ET", "about 3 p.m. ET", or the date only. */
export function publishedText(s: Pick<MorningSource, "published_at" | "precision">): string | null {
  if (!s.published_at || !s.precision) return null;
  // A date with no time is a calendar date, never an instant: read as one, "2024-12-04" would be Dec 3 in New York.
  if (ISO_DATE.test(s.published_at)) return s.precision === "day" ? mediumDate(s.published_at) : null;
  const d = new Date(s.published_at);
  if (Number.isNaN(d.getTime())) return null;
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...o }).formatToParts(d);
  const day = part({ month: "short", day: "numeric", year: "numeric" }).map((p) => p.value).join("");
  if (s.precision === "day") return day;
  const t = part({ hour: "numeric", minute: "2-digit", hour12: true });
  const get = (k: string) => t.find((p) => p.type === k)?.value ?? "";
  const ampm = get("dayPeriod").toLowerCase() === "am" ? "a.m." : "p.m.";
  return s.precision === "hour" ? `${day}, about ${get("hour")} ${ampm} ET` : `${day}, ${get("hour")}:${get("minute")} ${ampm} ET`;
}

/**
 * The opener's first paragraph as text, without its citations: null unless every segment rendered. Dropping "[2]"
 * leaves the space before it, so a space before punctuation, and a run of spaces, close up.
 */
export function openerText(v: unknown): string | null {
  if (!Array.isArray(v) || !Array.isArray(v[0])) return null;
  const segs = v[0] as Paragraph;
  if (segs.some((s) => !s || typeof s.text !== "string" || s.error !== undefined || s.text.includes("[?]"))) return null;
  const text = segs.filter((s) => s.format !== "source").map((s) => s.text).join("")
    .replace(/\s+([.,;:!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
  return text || null;
}
