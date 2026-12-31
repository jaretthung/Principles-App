import { configOrError } from "@/lib/config";
import { getBrief, listBriefDates } from "@/lib/briefs";
import { createClient } from "@/lib/supabase/server";
import { handleQuizStart } from "@/lib/tutor/quiz";
import { supabaseStore } from "@/lib/tutor/supabase-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const cfg = configOrError();
  const fixtures = "error" in cfg || cfg.config.mode !== "supabase";
  return handleQuizStart(req, {
    env: process.env,
    fixtures,
    // The cookie client, per request, acting as the signed-in reader with the publishable key.
    supabase: async () => supabaseStore(await createClient()),
    dayDates: () => listBriefDates(),
    brief: (date) => getBrief(date),
    log: (event) => console.warn(`tutor: ${event}`),
  });
}
