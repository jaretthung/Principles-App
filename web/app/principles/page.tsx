import type { Metadata } from "next";
import { forReader } from "@/components/ForReader";
import { configOrError } from "@/lib/config";
import { listBriefDates } from "@/lib/briefs";
import { BRIEF_DAYS, readLibrary } from "@/lib/boards-read";
import { libraryView, sentenceStart, type Claim } from "@/lib/library";
import { historyOf, labelsTableIndex, sinceOf } from "@/lib/principles";
import { longDate } from "@/lib/format";
import { DetailPanel } from "@/components/DetailPanel";
import { PanelLinks } from "@/components/PanelLinks";
import { ClaimDetail, LABELS_ID, ThemeTable, TodayBlock, TrackKey, WatchRow } from "@/components/Library";
import { PrinciplesPractice } from "@/components/Practice";
import { Term } from "@/components/Term";
import { caveatOf } from "@/lib/glossary";

export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Principles" };
}

type Props = { searchParams: Promise<{ claim?: string | string[] }> };

/**
 * The standard principles library: well-known market claims, each scored the
 * same way against history (frozen when it was added) and since (out of
 * sample), side by side and never blended.
 */
async function PrinciplesPage({ searchParams }: Props) {
  const sp = await searchParams;
  const claimParam = Array.isArray(sp.claim) ? sp.claim[0] : sp.claim;
  const [lib, dates] = await Promise.all([readLibrary(claimParam), listBriefDates()]);
  const briefDates = new Set(dates);
  const latest = dates[0] ?? null;

  if (lib.state !== "ok") {
    // No history and no board: say which, in the same lines as the board alone; only a failed read is "isn’t available".
    return (
      <div className="library wide">
        <h1>Principles</h1>
        {lib.state === "unavailable" ? (
          <p className="quiet-line" data-testid="library-unavailable">The principles library isn’t available right now.</p>
        ) : (
          <p className="quiet-line" data-testid="library-empty">
            {lib.state === "no-days" ? "No days are stored yet." : `There is no up-to-date board for any of the last ${BRIEF_DAYS} days.`}
          </p>
        )}
      </div>
    );
  }

  const row = lib.value.board;
  const board = row?.board ?? null;
  // Each claim once: one on the board's missing list is only under "Not scored yet".
  // p-values (and the multiple-testing note) only in a claim's detail, beside each other.
  const { all, scored, watched, notYet, showP } = libraryView(lib.value.versions, board);
  const open: Claim | undefined = claimParam ? all.find((c) => c.v.id === claimParam && c.v.kind === "forward") : undefined;
  const asof = board?.asof ?? null;
  const ranges = scored.some((g) => g.claims.some((c) => historyOf(c)?.ci95 || sinceOf(c)?.ci95));
  const rubric = board?.evidence_rubric?.text?.trim() || null;
  // The link to what the labels mean goes beside the first label on the page, in whichever table it is.
  const labelsAt = labelsTableIndex(scored, rubric);
  const watchText = board?.version === "library/2" ? board.evidence_rubric?.watch_text?.trim() || null : null;

  return (
    <div className="library wide">
      <PanelLinks />
      <h1>Principles</h1>
      {/* What the page is about, before any rate. Not in library__lede: practice mode holds that line back, never this. */}
      <p className="library__what" data-testid="principle-meaning">A principle is an idea to test: when one thing happens, another tends to go with it or follow it.</p>
      <p className="lede library__lede">Each principle’s <Term id="hit-rate">hit rate</Term>, beside the <Term id="base-rate">base rate</Term> for the same days.</p>
      {board ? (
        latest && latest > row!.date && (
          <p className="notice notice--compact" data-testid="library-stale">
            This board is from {longDate(row!.date)}; the latest brief is {longDate(latest)}.
          </p>
        )
      ) : (
        <p className="quiet-line" data-testid="library-no-board">
          {lib.value.noBoard === "no-days" ? "No days are stored yet"
            : lib.value.noBoard === "no-match" ? `There is no up-to-date board for any of the last ${BRIEF_DAYS} days`
            : "Tonight’s board isn’t available"}, so only each principle’s history is shown.
        </p>
      )}

      {board && <TodayBlock claims={all} board={board} briefDates={briefDates} />}

      {scored.length > 0 && <PrinciplesPractice at="list" />}
      {/* How to read the records: held back with them in practice mode (globals.css), as is the line under the title. */}
      {scored.length > 0 && (
        <div className="library__reading" data-testid="library-reading">
          <p data-testid="reading-sentence">
            Read each principle against its base rate, the tick on its row. A dot on its tick means the principle held
            no more often than its base rate. Each rate is out of its <Term id="n">cases</Term>.
            {/* How far the ranges can be trusted, on the line itself: the glossary entry's own words. */}
            {ranges && <> A dot whose <Term id="ranges">range</Term> covers its tick is not shown to differ from it. {caveatOf("ranges")}</>}
          </p>
          <TrackKey ranges={ranges} />
        </div>
      )}
      {scored.map((g, i) => (
        <ThemeTable key={g.theme.id} id={g.theme.id} label={g.theme.label} claims={g.claims} asof={asof} labelsLink={i === labelsAt} />
      ))}
      {/* What the small label under each claim is, said once, after the claims it labels; the first label links here. */}
      {scored.length > 0 && rubric && (
        <p className="quiet-line library__rubric" id={LABELS_ID} tabIndex={-1} data-testid="rubric-text">{rubric}</p>
      )}

      {watched.length > 0 && (
        <section className="library__theme" aria-labelledby="watched-title" data-testid="library-watched">
          <h2 id="watched-title">Watched, not scored</h2>
          <p className="quiet-line">
            These have no hit rate: one has no trigger to test, and the others have <Term id="too-few">too few</Term> cases in our history to
            score honestly. Each shows where it stands now.
          </p>
          <ol className="claims">
            {watched.map((c) => <WatchRow key={c.v.id} claim={c} watchText={watchText} />)}
          </ol>
        </section>
      )}

      {notYet.length > 0 && (
        <section className="library__theme" aria-labelledby="not-yet-title" data-testid="library-not-yet">
          <h2 id="not-yet-title">Not scored yet</h2>
          {notYet.map((g) => (
            <div key={g.theme.id} className="not-yet__theme" data-testid="not-yet-theme">
              <h3>{g.theme.label}</h3>
              <ul className="not-yet">
                {g.claims.map((m) => (
                  <li key={m.id} data-claim={m.id} data-testid="not-yet">
                    <span className="not-yet__name">{m.name}</span>
                    <span className="quiet-line" data-testid="not-yet-reason">Not scored yet.</span>
                    <details className="not-yet__more" data-testid="not-yet-why">
                      <summary>Why</summary>
                      <p>{sentenceStart(m.head)}{m.items.length === 0 ? "." : ":"}</p>
                      {m.items.length > 0 && <ul>{m.items.map((x) => <li key={x}>{x}</li>)}</ul>}
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {open && (
        <DetailPanel key={`claim-${open.v.id}`} closeHref="/principles" returnTo={`claim-${open.v.id}`} label={open.entry?.theme?.label ?? "Principle"}>
          <ClaimDetail claim={open} board={board} asof={asof} briefDates={briefDates} showP={showP} />
        </DetailPanel>
      )}
    </div>
  );
}

export default forReader(PrinciplesPage);
