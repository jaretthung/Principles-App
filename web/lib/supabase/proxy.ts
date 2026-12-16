import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { configOrError } from "@/lib/config";
import { PATH_HEADER } from "@/lib/auth-shared";

/**
 * Refreshes the Supabase session cookies once per request, before Server
 * Components read them (they cannot write cookies themselves), and tells the
 * page which path was asked for, so the sign-in page can return there.
 *
 * Decides nothing about access: an expired or missing session simply reaches
 * the page, where lib/auth.ts sends it to sign-in. A configuration error is
 * left for the page to show.
 */
export async function updateSession(request: NextRequest, csp: string | null = null) {
  const forward = () => {
    const headers = new Headers(request.headers);
    headers.set(PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search);
    // Next reads the nonce for its own scripts from the request's policy.
    if (csp) headers.set("content-security-policy", csp);
    return headers;
  };
  const withCsp = (response: NextResponse) => {
    if (csp) response.headers.set("content-security-policy", csp);
    return response;
  };

  const result = configOrError();
  if (!("config" in result) || result.config.mode !== "supabase") {
    return withCsp(NextResponse.next({ request: { headers: forward() } }));
  }
  const { url, publishableKey } = result.config;

  let toSet: { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] }[] = [];
  let extraHeaders: Record<string, string> = {};
  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookies, headers) => {
        // The page renders from the request, so it must see the refreshed cookies too.
        for (const { name, value } of cookies) request.cookies.set(name, value);
        toSet = cookies;
        extraHeaders = headers;
      },
    },
  });

  // Nothing may run between creating the client and this call: it is what refreshes the session.
  await supabase.auth.getClaims();

  const response = NextResponse.next({ request: { headers: forward() } });
  for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
  for (const [k, v] of Object.entries(extraHeaders)) response.headers.set(k, v);
  return withCsp(response);
}
