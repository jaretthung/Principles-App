import "server-only";
/**
 * The only module that knows where morning briefings come from: web/fixtures/morning-briefs.json (copied byte for
 * byte from the analyst's mca.morning sample) in fixtures mode, or the morning_briefs table as the signed-in reader.
 * Every read passes the gate in lib/auth.ts first, reads only the render columns, and only rows whose status is ok:
 * a withheld edition is never read, let alone shown.
 *
 * Reads, live (one round trip each):
 *   newestEdition()      date, status, render of the newest ok row
 *   getEdition(date)     date, status, render of that date's ok row
 *   olderDate / newerDate  one date each, the next ok row either side
 *   teaser()             date, status, render->>version and render->opener of the newest ok row, once per request
 */
import { cache } from "react";
import { requireReader } from "./auth";
import { dataSource } from "./briefs";
import { MORNING_VERSION, readEdition, type Edition, type Paragraph } from "./morning";

const RENDER_SELECT = "date,status,render";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface Row { date: string; status: string; render: unknown }

async function fixtureRows(): Promise<Row[]> {
  const mod = await import("@/fixtures/morning-briefs.json");
  const editions = (mod.default as unknown as { editions: unknown[] }).editions;
  return editions.map((e) => {
    const r = e as { date?: unknown; status?: unknown };
    return { date: String(r.date), status: String(r.status), render: e };
  }).filter((r) => r.status === "ok").sort((a, b) => b.date.localeCompare(a.date));
}

async function db() {
  const { createClient } = await import("./supabase/server");
  return createClient();
}

/** The edition a row holds, or null; a doubtful one is logged on the server and never shown. */
function edition(row: Row | null | undefined): Edition | null {
  if (!row || row.status !== "ok") return null;
  const date = String(row.date).slice(0, 10);
  const read = readEdition(row.render, date);
  if ("withheld" in read) {
    console.warn(`morning briefing ${date} withheld: ${read.withheld}`);
    return null;
  }
  return read.edition;
}

/** The newest briefing a reader may see, or null when there is none. */
export async function newestEdition(): Promise<Edition | null> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { data, error } = await (await db()).from("morning_briefs").select(RENDER_SELECT)
      .eq("status", "ok").order("date", { ascending: false }).limit(1);
    if (error) throw new Error(`Could not load the newest morning briefing: ${error.message}`);
    return edition((data as Row[] | null)?.[0]);
  }
  return edition((await fixtureRows())[0]);
}

/** One date's briefing, or null when there is none a reader may see. */
export async function getEdition(date: string): Promise<Edition | null> {
  await requireReader();
  if (!ISO_DATE.test(date)) return null;
  if (dataSource() === "supabase") {
    const { data, error } = await (await db()).from("morning_briefs").select(RENDER_SELECT)
      .eq("date", date).eq("status", "ok").maybeSingle();
    if (error) throw new Error(`Could not load the morning briefing for ${date}: ${error.message}`);
    return edition(data as Row | null);
  }
  return edition((await fixtureRows()).find((r) => r.date === date));
}

/** The date of the next briefing before (`older`) or after `date`, or null. One date, one row. */
async function beside(date: string, side: "older" | "newer"): Promise<string | null> {
  await requireReader();
  if (dataSource() === "supabase") {
    const q = (await db()).from("morning_briefs").select("date").eq("status", "ok");
    const { data, error } = await (side === "older" ? q.lt("date", date) : q.gt("date", date))
      .order("date", { ascending: side !== "older" }).limit(1);
    if (error) throw new Error(`Could not load the briefing ${side === "older" ? "before" : "after"} ${date}: ${error.message}`);
    const d = (data as { date?: unknown }[] | null)?.[0]?.date;
    return typeof d === "string" ? d.slice(0, 10) : null;
  }
  const dates = (await fixtureRows()).map((r) => r.date);
  return (side === "older" ? dates.find((d) => d < date) : [...dates].reverse().find((d) => d > date)) ?? null;
}
export const olderDate = (date: string) => beside(date, "older");
export const newerDate = (date: string) => beside(date, "newer");

export interface Teaser { date: string; opener: Paragraph[] | null }

/**
 * The home page's line about the newest briefing: its date, and its opener when it is in a version this page knows.
 * Null when there is none, or when it can't be read: the teaser is never worth an error on the front door.
 */
export const teaser = cache(async (): Promise<Teaser | null> => {
  try {
    await requireReader();
    let row: { date?: unknown; status?: unknown; version?: unknown; opener?: unknown } | undefined;
    if (dataSource() === "supabase") {
      const { data, error } = await (await db()).from("morning_briefs")
        .select("date,status,version:render->>version,opener:render->opener")
        .eq("status", "ok").order("date", { ascending: false }).limit(1);
      if (error) throw new Error(error.message);
      row = (data as typeof row[] | null)?.[0];
    } else {
      const r = (await fixtureRows())[0];
      const render = r?.render as { version?: unknown; opener?: unknown } | undefined;
      row = r && { date: r.date, status: r.status, version: render?.version, opener: render?.opener };
    }
    if (!row || row.status !== "ok" || typeof row.date !== "string") return null;
    return { date: row.date.slice(0, 10), opener: row.version === MORNING_VERSION ? openerOf(row.opener) : null };
  } catch (e) {
    console.warn(`morning teaser not shown: ${(e as Error).message}`);
    return null;
  }
});

/** The opener's text, without citations (the teaser lists no sources): null unless every segment rendered. */
function openerOf(v: unknown): Paragraph[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: Paragraph[] = [];
  for (const p of v) {
    if (!Array.isArray(p)) return null;
    const segs = p.filter((s) => s && typeof s === "object" && (s as { format?: unknown }).format !== "source") as Paragraph;
    if (segs.some((s) => typeof s.text !== "string" || s.error !== undefined || s.text.includes("[?]"))) return null;
    out.push(segs);
  }
  return out;
}
