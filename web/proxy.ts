import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

/** Keeps the Supabase session fresh before each page renders. It grants nothing: lib/auth.ts does. */
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Every page and server action; not Next's static files, the favicon, or images.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
  ],
};
