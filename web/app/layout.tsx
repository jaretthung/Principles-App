import "./globals.css";
import type { Metadata, Viewport } from "next";
import { sourceSans3 } from "./fonts";
import Link from "next/link";
import { SiteNav } from "@/components/SiteNav";
import { connection } from "next/server";
import { configOrError } from "@/lib/config";
import { currentReader } from "@/lib/auth";
import { newestBriefDate } from "@/lib/briefs";
import { signOutAction } from "./sign-in/actions";
import { HIDE_WHY_SCRIPT } from "@/lib/hide-why";

export const metadata: Metadata = {
  title: { default: "Market Close Analyst", template: "%s | Market Close Analyst" },
  description: "What moved after each close, how rare it was, and how that compares with chance.",
  robots: { index: false, follow: false },
};

// viewport-fit=cover lets the phone's tab bar sit above the home indicator (it pads by the safe area).
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

/** The newest day for the "Today" link; the header never breaks a page, so a failed read is just no date. */
async function newestForNav(): Promise<string | null> {
  try {
    return await newestBriefDate();
  } catch {
    return null;
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Every page is rendered per request: which data source, and who is signed
  // in, are read at request time, never baked in when the app is built.
  await connection();
  const result = configOrError();
  const mode = "config" in result ? result.config.mode : null;
  // For the header only. Access is decided where data is read (lib/auth.ts).
  const reader = mode === "supabase" ? await currentReader() : null;
  const user = reader?.kind === "user" ? reader : null;
  // Calls are the owner's: an invited reader, or an account without access, has none to list.
  const showCalls = mode === "fixtures" || user?.access === "owner";
  // The library and the industries board are for every invited reader too.
  const showBoards = mode === "fixtures" || user?.access === "owner" || user?.access === "reader";
  const today = showBoards ? await newestForNav() : null;

  return (
    // suppressHydrationWarning: the script below may mark <html> before React hydrates it.
    <html lang="en" className={sourceSans3.variable} suppressHydrationWarning>
      <head>
        {/* Hiding the explanations until a call is written makes no sense for a reader who can't write one. */}
        {user?.access !== "reader" && <script dangerouslySetInnerHTML={{ __html: HIDE_WHY_SCRIPT }} />}
      </head>
      <body className={showBoards ? "has-nav" : undefined}>
        <a className="skip-link" href="#main">Skip to content</a>
        <header className="site-header">
          <div className="site-header__inner">
            <Link className="site-name" href="/">Market Close Analyst</Link>
            {showBoards && <SiteNav showCalls={showCalls} today={today} />}
            {user && (
              <form action={signOutAction} className="account" data-testid="account">
                <span className="account__who" title={user.email ?? undefined}>
                  Signed in{user.email ? <> as <span className="account__email">{user.email}</span></> : null}
                </span>
                {user.access === "reader" && (
                  <span className="account__role" data-testid="reader-badge">Invited reader</span>
                )}
                <button type="submit" className="button button--quiet">Sign out</button>
              </form>
            )}
          </div>
          {mode === "fixtures" && (
            <p className="synthetic-note" data-testid="synthetic-note">
              Synthetic data: a made-up market with planted shocks. Nothing here describes real markets.
            </p>
          )}
        </header>
        <main id="main" className="page">
          {"error" in result ? (
            <div className="config-error" data-testid="config-error">
              <h1>This copy of the app isn’t set up</h1>
              <p>{result.error.message}</p>
              <p className="field__hint">
                Nothing is shown until this is fixed. The settings are listed in web/README.md, under “Going live”.
              </p>
            </div>
          ) : (
            children
          )}
        </main>
      </body>
    </html>
  );
}
