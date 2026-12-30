import "./globals.css";
import type { Metadata, Viewport } from "next";
import { sourceSans3 } from "./fonts";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { CallsLink, SiteNav, TermsLink, TutorLink } from "@/components/SiteNav";
import { tutorPageState } from "@/lib/tutor/state";
import { headers } from "next/headers";
import { connection } from "next/server";
import { configOrError } from "@/lib/config";
import { currentReader } from "@/lib/auth";
import { signOutAction } from "./sign-in/actions";
import { HIDE_WHY_SCRIPT } from "@/lib/hide-why";
import { TERM_FALLBACK_SCRIPT } from "@/lib/glossary";
import { RevealMarks } from "@/components/WhyGate";
import { PanelPassing } from "@/components/PanelPassing";
import { Turned } from "@/components/Turned";
import { AccountLine } from "@/components/AccountLine";
import { SearchLink } from "@/components/SearchLink";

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
  // The tutor is the owner's, where it exists: on the production site, off or on (its page says which).
  const showTutor = user?.access === "owner" && tutorPageState(process.env, { fixtures: false, owner: true }) !== "not_here";
  // The tutor's pages carry a nonce policy (proxy.ts); the two scripts below need its nonce to run there.
  const nonce = /'nonce-([^']+)'/.exec((await headers()).get("content-security-policy") ?? "")?.[1];

  return (
    // suppressHydrationWarning: the script below may mark <html> before React hydrates it.
    <html lang="en" className={sourceSans3.variable} suppressHydrationWarning>
      <head>
        {/* Practice mode, before first paint: everyone, a reader who can't record a call included (they decide in
            their head, then show the explanation). */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: HIDE_WHY_SCRIPT }} />
        {/* A term opens its popover; a browser without popovers goes to the term on /glossary instead. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: TERM_FALLBACK_SCRIPT }} />
      </head>
      <body className={showBoards ? "has-nav" : undefined}>
        <a className="skip-link" href="#main">Skip to content</a>
        {/* Marks what this browser has opened on each card, card line and day as it mounts (practice mode). */}
        <RevealMarks />
        {/* Here, not on the pages with panels: it has to listen before the router does. */}
        <PanelPassing />
        <Turned />
        <header className="site-header">
          <div className="site-header__inner">
            <Link className="site-name" href="/">Market Close Analyst<LinkPending /></Link>
            {showBoards && <SiteNav showCalls={showCalls} showTutor={showTutor} />}
            {/* Search finds days, principles and funds: for the readers the pages above are for. */}
            {showBoards && <SearchLink />}
            {/* On a phone only: the tab bar holds five pages, so the owner's calls are linked here. */}
            {showBoards && showCalls && <CallsLink />}
            {showBoards && showTutor && <TutorLink />}
            {user && <AccountLine user={user} signOut={signOutAction} />}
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
        {/* On a phone only: what the header row and the tab bar have no room for. */}
        {(showBoards || user) && (
          <footer className="site-footer" data-testid="site-footer">
            {showBoards && <TermsLink />}
            {user && <AccountLine user={user} signOut={signOutAction} place="footer" />}
          </footer>
        )}
        {/* Nothing to see, and needed. Safari's engine draws nothing of a page until it has counted enough on it: over
            200 letters, or over 1024 square pixels of drawings with a width and height of their own. Letters whose font
            is still on its way when they are put on the page are never counted, so without this a first visit on a slow
            line is a white page. It comes last, so that the page's content is there when it counts. */}
        <svg className="first-drawing" width="33" height="33" aria-hidden="true" focusable="false" />
      </body>
    </html>
  );
}
