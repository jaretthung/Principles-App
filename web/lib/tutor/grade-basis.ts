import "server-only";
/**
 * What a quiz's grade judges against, read the same way by the grade routes and by the page (planner 19:43Z and
 * 19:50Z 12-09), so the page offers Grade it only where a grade can be made.
 *
 * A view: the facts stored when it was asked, never the memory now (a view retired since is still graded on the
 * owner's words then). Facts that aren't a view's can never be graded: the cause is permanent for that item.
 * A day: the brief as the page reads it now. No brief, or a full-grade day whose record has since lost its cause, has
 * nothing to judge against. An event is never asked by the picker and has no grading prompt.
 * null means "nothing to judge against": the routes answer 409 record_changed and store nothing.
 */
import { z } from "zod";
import type { Brief } from "../types";
import type { QuizRead } from "./db";
import { dayOut, type DayOut } from "./day-tools";
import { noStoredCause, type ViewFacts } from "./grade";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
export const viewFactsShape = z
  .object({ memory: uuid, text: z.string().min(1), change_my_mind: z.string().nullable(), check_by: z.string().nullable(), saved: z.string() })
  .strict();

export type GradeBasis = { kind: "view"; facts: ViewFacts } | { kind: "day"; day: DayOut };

export async function gradeBasis(item: QuizRead["item"], brief: (date: string) => Promise<Brief | null>): Promise<GradeBasis | null> {
  if (item.subject_kind === "view") {
    const f = viewFactsShape.safeParse(item.facts);
    return f.success ? { kind: "view", facts: f.data } : null;
  }
  if (item.subject_kind !== "day") return null;
  const b = await brief(item.subject_date);
  if (!b) return null;
  const day = dayOut(b);
  if (!item.reasoning_only && noStoredCause(day)) return null;
  return { kind: "day", day };
}
