import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";
import { refusePractice } from "@/lib/practice-guard";
import { isTutorPage, newNonce, tutorCsp } from "@/lib/tutor/csp";

/**
 * Keeps the Supabase session fresh before each page renders. It grants nothing: lib/auth.ts does. The tutor's pages
 * also get a Content Security Policy with a nonce of their own (lib/tutor/csp.ts), and a form posted to
 * an event's practice page is refused here, before its body is read, unless it is this site's own (lib/practice-guard.ts).
 */
export async function proxy(request: NextRequest) {
  const refused = refusePractice(request);
  if (refused) return refused;
  const csp = isTutorPage(request.nextUrl.pathname) ? tutorCsp(newNonce(), process.env.NODE_ENV === "development") : null;
  return updateSession(request, csp);
}

export const config = {
  matcher: [
    // Every page and server action; not Next's static files, the favicon, or images.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
  ],
};
