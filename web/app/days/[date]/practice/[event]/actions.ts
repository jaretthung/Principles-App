"use server";
import { getBrief } from "@/lib/briefs";
import { configOrError } from "@/lib/config";
import { currentReader, mayRead } from "@/lib/auth";
import { explainersOf, heldToday, isEventId } from "@/lib/events";
import { isIsoDate } from "@/lib/entities";
import { readingsOf, writtenOf } from "@/lib/day-events";
import { calledOn, pageNames } from "@/lib/names";
import { sameRelease } from "@/lib/same-release";
import { pickField, type PracticeState } from "@/lib/step-picks";
import { NOT_OFFERED, askedMarkets, notOffered, readCall, reasonOf, shownOf } from "@/lib/step-practice";

/**
 * The answer to "Name the usual moves": what the reader sent, set beside what the day's pack stores. It writes nothing,
 * logs nothing the reader typed or picked, and passes nothing on: no database write, no model, no other host. The day is read as the
 * page reads it, with the reader's own session, so row level security decides what they may see. On the practice
 * page's own address, where the form may come from and how large it may be are settled before its body is read
 * (lib/practice-guard.ts). Posted to another page's address the same action answers too, under Next.js's own checks
 * alone: it changes nothing there either, and another site could not read the reply.
 *
 * Which markets are asked is worked out again here from the pack, never taken from the form.
 */
export async function showUsual(_prev: PracticeState, form: FormData): Promise<PracticeState> {
  const text = (k: string) => { const v = form.get(k); return typeof v === "string" ? v : ""; };
  // What was typed goes back with a refusal, to its own form only, so nothing the reader wrote is lost.
  const refuse = (message: string, picks: Record<string, string> = {}): PracticeState =>
    ({ status: "refused", message, picks, reason: reasonOf(form) });

  if ("error" in configOrError() || !mayRead(await currentReader())) return refuse("Sign in again to see how it went.");
  const date = text("date");
  const id = text("event");
  const gone = "That event could not be found. Open it again from its day.";
  if (!isIsoDate(date) || !isEventId(id)) return refuse(gone);
  let brief: Awaited<ReturnType<typeof getBrief>>;
  try {
    brief = await getBrief(date);
  } catch {
    return refuse("The day could not be read just now. Try again in a moment.");
  }
  const section = brief && explainersOf(brief.data_pack);
  const e = section?.items.find((x) => x.id === id);
  if (!brief || !section || !e) return refuse(gone);
  const pack = brief.data_pack;
  const held = { tickers: heldToday(pack), names: pageNames(pack as { held_back_names?: unknown; display?: unknown }) };
  const r = readingsOf(section, writtenOf(brief, section), held).get(id)!;
  const no = notOffered(e, r, pack);
  if (no) return refuse(NOT_OFFERED[no]);
  const called = calledOn(pack);
  const asked = askedMarkets(r, called);
  const { picks, missing, reason } = readCall(form, asked);
  if (missing.length > 0) {
    // Only the picks the page itself offers come back; the message names markets, never what was sent.
    return refuse(`Choose one for each market. Still to choose: ${missing.map((m) => m.label).join(", ")}.`,
      Object.fromEntries(Object.entries(picks).map(([k, v]) => [pickField(k), v])));
  }
  // Only for a form that is answered: a refused one makes no second read.
  return { status: "shown", shown: shownOf(e, r, section, picks, reason, called), other: await sameRelease(e, section.items, date, "practice") };
}
