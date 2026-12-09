import { configOrError } from "@/lib/config";
import { createClient } from "@/lib/supabase/server";
import { handleTurn } from "@/lib/tutor/handle-turn";
import { tutorModel } from "@/lib/tutor/model";
import { supabaseStore } from "@/lib/tutor/supabase-store";
import { TUTOR_SYSTEM } from "@/lib/tutor/system";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A turn stops starting requests at 40 s and abandons one still streaming at 50 s; 60 s is the platform's kill. */
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  const cfg = configOrError();
  const fixtures = "error" in cfg || cfg.config.mode !== "supabase";
  return handleTurn(req, {
    env: process.env,
    fixtures,
    // The cookie client, per request, acting as the signed-in reader with the publishable key.
    supabase: async () => supabaseStore(await createClient()),
    model: () => tutorModel(),
    system: TUTOR_SYSTEM,
    tools: [],
    runTool: async () => ({ content: "That tool isn't available.", isError: true }),
    log: (event) => console.warn(`tutor: ${event}`),
  });
}
