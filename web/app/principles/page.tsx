import type { Metadata } from "next";
import Link from "next/link";
import { configOrError } from "@/lib/config";
import { listBriefs } from "@/lib/briefs";
import { readLibrary } from "@/lib/boards-read";
import { claimsByTheme, missingClaims, type Claim } from "@/lib/library";
import { longDate, num } from "@/lib/format";
import { DetailPanel } from "@/components/DetailPanel";
import { PanelLinks } from "@/components/PanelLinks";
import { ClaimDetail, ClaimRow, StripKey, TonightBlock, WatchRow } from "@/components/Library";

export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Principles" };
}

type Props = { searchParams: Promise<{ claim?: string | string[] }> };

/**
 * The standard principles library: well-known market claims, each scored the
 * same way against history (frozen when it was added) and since (out of
 * sample), side by side and never blended.
 */
export default async function PrinciplesPage({ searchParams }: Props) {
  const sp = await searchParams;
  const claimParam = Array.isArray(sp.claim) ? sp.claim[0] : sp.claim;
  const [lib, briefs] = await Promise.all([readLibrary(claimParam), listBriefs()]);
  const briefDates = new Set(briefs.map((b) => b.date));
  const latest = briefs[0]?.date ?? null;

  if (lib.state !== "ok") {
    return (
      <div className="library">
        <p className="crumb"><Link href="/days">All trading days</Link></p>
        <h1>Principles</h1>
        <p className="quiet-line" data-testid="library-unavailable">The principles library isn’t available right now.</p>
      </div>
    );
  }

  const row = lib.value.board;
  const board = row?.board ?? null;
  const groups = claimsByTheme(lib.value.versions, board);
  const all = groups.flatMap((g) => g.claims);
  const scored = groups.map((g) => ({ ...g, claims: g.claims.filter((c) => c.v.kind === "forward") })).filter((g) => g.claims.length > 0);
  const watched = all.filter((c) => c.v.kind !== "forward");
  const missing = missingClaims(lib.value.versions, board);
  const firedNote = board?.triggered_note?.trim() || "fired";
  // p-values appear only beside the multiple-testing note; without the note, none anywhere.
  const showP = !!board?.multiple_testing_note?.trim();
  const open: Claim | undefined = claimParam ? all.find((c) => c.v.id === claimParam && c.v.kind === "forward") : undefined;

  return (
    <div className="library">
      <PanelLinks />
      <p className="crumb"><Link href="/days">All trading days</Link></p>
      <h1>Principles</h1>
      <p className="lede">
        Well-known market claims, each tested the same way: a condition known at a close, what should move, over
        how many sessions, and which way. A claim’s rate means something only beside the base rate, how often the
        same thing happened on every comparable day.
      </p>
      {board ? (
        <div className="library__meta" data-testid="library-meta">
          <p>Scored after the close on {longDate(row!.date)}.</p>
          {latest && latest > row!.date && (
            <p className="notice notice--compact" data-testid="library-stale">
              This board is from {longDate(row!.date)}; the latest brief is {longDate(latest)}.
            </p>
          )}
          {showP && <p data-testid="multiple-testing">{board.multiple_testing_note}</p>}
        </div>
      ) : (
        <p className="quiet-line" data-testid="library-no-board">
          Tonight’s board isn’t available, so only each claim’s history is shown.
        </p>
      )}

      {board && <TonightBlock claims={all} board={board} />}

      <StripKey />
      {scored.map((g) => (
        <section key={g.theme.id} className="library__theme" aria-labelledby={`theme-${g.theme.id}`} data-testid="library-theme">
          <h2 id={`theme-${g.theme.id}`}>{g.theme.label}</h2>
          <ol className="claims">
            {g.claims.map((c) => <ClaimRow key={c.v.id} claim={c} firedNote={firedNote} asof={board?.asof ?? null} showP={showP} />)}
          </ol>
        </section>
      ))}

      {watched.length > 0 && (
        <section className="library__theme" aria-labelledby="watched-title" data-testid="library-watched">
          <h2 id="watched-title">Watched, not scored</h2>
          <p className="quiet-line">
            These have no hit rate: one has no trigger to test, and the others have too few cases in our history to
            score honestly. Each shows where it stands now.
          </p>
          <ol className="claims">
            {watched.map((c) => <WatchRow key={c.v.id} claim={c} />)}
          </ol>
        </section>
      )}

      {missing.notYet.length > 0 && (
        <section className="library__theme" aria-labelledby="not-yet-title" data-testid="library-not-yet">
          <h2 id="not-yet-title">Not scored yet</h2>
          <p className="quiet-line">These are in the library, but the data they are tested on doesn’t reach back far enough yet, so they have no scorecard until it is filled in.</p>
          <ul className="not-yet">
            {missing.notYet.map((m) => (
              <li key={m.id} data-claim={m.id} data-testid="not-yet">
                <span className="not-yet__name">{m.name}</span>
                <span className="quiet-line" data-testid="not-yet-reason">
                  Not scored yet: {m.head}{m.items.length === 1 ? `: ${m.items[0]}` : ""}.
                </span>
                {m.items.length > 1 && (
                  <details className="not-yet__more">
                    <summary>The {num(m.items.length, 0)} series still short of their full history</summary>
                    <ul>{m.items.map((x) => <li key={x}>{x}</li>)}</ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {missing.offBoard.map((m) => (
        <p key={m.id} className="quiet-line" data-testid="library-missing">{m.id}: not on tonight’s board, {m.reason.replace(/\.$/, "")}.</p>
      ))}

      {open && (
        <DetailPanel key={`claim-${open.v.id}`} closeHref="/principles" returnTo={`claim-${open.v.id}`} label={open.entry?.theme?.label ?? "Claim"}>
          <ClaimDetail claim={open} asof={board?.asof ?? null} briefDates={briefDates} firedNote={firedNote} showP={showP} />
        </DetailPanel>
      )}
    </div>
  );
}
