import { configOrError } from "@/lib/config";
import { createClient } from "@/lib/supabase/server";
import { handleArchive } from "@/lib/tutor/manage";
import { supabaseStore } from "@/lib/tutor/supabase-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const cfg = configOrError();
  const fixtures = "error" in cfg || cfg.config.mode !== "supabase";
  // The cookie client, per request, acting as the signed-in reader with the publishable key.
  return handleArchive(req, { env: process.env, fixtures, supabase: async () => supabaseStore(await createClient()) });
}
