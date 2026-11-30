import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { readConfig } from "@/lib/config";

/**
 * A Supabase client for Server Components and Server Actions, acting as the
 * signed-in reader through the session cookies.
 *
 * Uses the publishable key only, read on the server. Row level security does
 * the rest: anonymous requests read nothing, signed-in readers can read
 * `briefs`. The web app never holds a secret or service-role key.
 */
export async function createClient() {
  const config = readConfig();
  if (config.mode !== "supabase") throw new Error("Supabase is not the data source.");
  const store = await cookies();
  return createServerClient(config.url, config.publishableKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) store.set(name, value, options);
        } catch {
          // Server Components cannot write cookies; the proxy refreshes the session instead.
        }
      },
    },
  });
}

/**
 * A client with no session and no cookies, for asking Supabase to email a
 * code. That step needs no session, and the cookie client would store a PKCE
 * verifier the six-digit code never uses; writing a cookie in a Server Action
 * also makes Next re-render the whole page, which briefly drops its title.
 */
export function createStatelessClient() {
  const config = readConfig();
  if (config.mode !== "supabase") throw new Error("Supabase is not the data source.");
  return createPlainClient(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit" },
  });
}
