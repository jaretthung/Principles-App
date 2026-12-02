import "server-only";
/**
 * The open card's later timing, read from `brief_retimes` (migration
 * 20261201001300) as the signed-in reader: its read policy covers it, so no
 * other key is ever used. Only RETIME_COLUMNS are selected.
 *
 * This read never fails the page. The table may not exist yet, the reader may
 * not be allowed to read it, or the call may throw: each is the same as no
 * row, said only in the server log. Rows are asked for by date, card id and
 * the day's current pack hash, then matched again in lib/retime.ts, so a row
 * for an older version of the pack is never shown.
 *
 * MCA_DATA_SOURCE=fixtures reads fixtures/brief-retimes.json (synthetic rows,
 * stored as the table stores them), through the same match.
 */
import { requireReader } from "./auth";
import { readConfig } from "./config";
import { RETIME_COLUMNS, matchRetimes, type Retime } from "./retime";

export const RETIME_SELECT = RETIME_COLUMNS.join(",");

async function fixtureRows(): Promise<unknown[]> {
  const mod = await import("@/fixtures/brief-retimes.json");
  return (mod.default as unknown as { rows: unknown[] }).rows;
}

async function liveRows(date: string, packHash: string, cardId: string): Promise<unknown[]> {
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  const { data, error } = await db
    .from("brief_retimes")
    .select(RETIME_SELECT)
    .eq("date", date)
    .eq("card_id", cardId)
    .eq("pack_hash", packHash);
  if (error) {
    // For the owner. A missing table (before migration 1300) lands here too; the reader sees the card as it was.
    console.error(`[brief_retimes] read failed, shown as not retimed: ${error.code ?? ""} ${error.message}`);
    return [];
  }
  return Array.isArray(data) ? data : [];
}

/** The card's retime for this day's pack, or null: none, not this pack's, not whole, or the read failed. */
export async function readCardRetime(date: string, packHash: string | null | undefined, cardId: string): Promise<Retime | null> {
  await requireReader();
  if (!packHash) return null;
  try {
    const rows = readConfig().mode === "supabase" ? await liveRows(date, packHash, cardId) : await fixtureRows();
    return matchRetimes(rows, date, packHash).get(cardId) ?? null;
  } catch (e) {
    console.error(`[brief_retimes] read threw, shown as not retimed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
