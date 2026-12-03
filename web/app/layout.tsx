import "./globals.css";
import type { Metadata, Viewport } from "next";
import { sourceSans3 } from "./fonts";
import Link from "next/link";
import { SiteNav } from "@/components/SiteNav";
import { connection } from "next/server";
import { configOrError } from "@/lib/config";
import { currentReader } from "@/lib/auth";
import { signOutAction } from "./sign-in/actions";
import { HIDE_WHY_SCRIPT } from "@/lib/hide-why";
import { TERM_FALLBACK_SCRIPT } from "@/lib/glossary";
import { RevealMarks } from "@/components/WhyGate";

export const metadata: Metadata = {
  title: { default: "Market Close Analyst", template: "%s | Market Close Analyst" },
  description: "What moved after each close, how rare it was, and how that compares with chance.",
  robots: { index: false, follow: false },
};

// viewport-fit=cover lets the phone's tab bar sit above the home indicator (it pads by the safe area).
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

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

  return (
    // suppressHydrationWarning: the script below may mark <html> before React hydrates it.
    <html lang="en" className={sourceSans3.variable} suppressHydrationWarning>
      <head>
        {/* Practice mode, before first paint: everyone, a reader who can't record a call included (they decide in
            their head, then show the explanation). */}
        <script dangerouslySetInnerHTML={{ __html: HIDE_WHY_SCRIPT }} />
        {/* A term opens its popover; a browser without popovers goes to the term on /glossary instead. */}
        <script dangerouslySetInnerHTML={{ __html: TERM_FALLBACK_SCRIPT }} />
      </head>
      <body className={showBoards ? "has-nav" : undefined}>
        <a className="skip-link" href="#main">Skip to content</a>
        {/* Marks what this browser has opened on each card, card line and day as it mounts (practice mode). */}
        <RevealMarks />
        <header className="site-header">
          <div className="site-header__inner">
            <Link className="site-name" href="/">Market Close Analyst</Link>
            {showBoards && <SiteNav showCalls={showCalls} />}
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
