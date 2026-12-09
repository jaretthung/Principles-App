import { configOrError } from "@/lib/config";
import { getBrief } from "@/lib/briefs";
import { createClient } from "@/lib/supabase/server";
import { handleQuizAnswer } from "@/lib/tutor/answer";
import { tutorModel } from "@/lib/tutor/model";
import { supabaseStore } from "@/lib/tutor/supabase-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** One grade request, abandoned at 50 s (LIMITS.deadlineMs); 60 s is the platform's kill. */
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  const cfg = configOrError();
  const fixtures = "error" in cfg || cfg.config.mode !== "supabase";
  return handleQuizAnswer(req, {
    env: process.env,
    fixtures,
    // The cookie client, per request, acting as the signed-in reader with the publishable key.
    supabase: async () => supabaseStore(await createClient()),
    model: () => tutorModel(),
    brief: (date) => getBrief(date),
    log: (event) => console.warn(`tutor: ${event}`),
  });
}
