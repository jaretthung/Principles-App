import Link from "next/link";
import { mediumDate, num } from "@/lib/format";
import {
  SINCE_LABEL, claimText, firing, historyLabel, isForward, panelView, readingText, revisedText, sentenceStart, sparkPath,
  triggerResult, type Claim, type ForwardEntry, type LibraryBoard, type Panel, type RegimeBucket, type Units, type WatchEntry,
} from "@/lib/library";

export const claimHref = (id: string) => `/principles?claim=${encodeURIComponent(id)}`;

/**
 * One scorecard as a strip: a 0–100% track, the base rate as a tick and the
 * claim's rate as a dot, then the same in words. A panel with too few cases
 * has no dot. The two panels are separate strips, never one number.
 */
export function Strip({ label, panel, units, error, testid, showP, unscored = false }: {
  label: string; panel: Panel | null | undefined; units: Units | null; error?: string | null; testid: string;
  /** A p-value only while the board's multiple-testing note is on the page. */
  showP: boolean;
  /** In the panel: this sample's own unscored dates, under its own label. */
  unscored?: boolean;
}) {
  const view = panelView(panel, units, error);
  const v = view.kind === "scored" && !showP ? { ...view, p: null } : view;
  const skipped = unscored ? panel?.unscored ?? [] : [];
  const base = v.kind === "scored" || v.kind === "too_few" ? v.baseRate : null;
  return (
    <div className="strip" data-testid={testid} data-state={v.kind}>
      <p className="strip__label">{label}</p>
      {v.kind !== "error" && (
        <div className="strip__track" aria-hidden="true">
          {typeof base === "number" && <span className="strip__base" style={{ left: `${base * 100}%` }} />}
          {v.kind === "scored" && <span className="strip__dot" style={{ left: `${v.hitRate * 100}%` }} />}
        </div>
      )}
      <p className="strip__text">
        {v.text}
        {v.kind === "scored" && <> {v.base}</>}
        {v.kind === "too_few" && v.base && <> Base rate {v.base}.</>}
      </p>
      {v.kind === "scored" && (v.spread || v.p) && (
        <p className="strip__more">{v.spread}{v.spread && v.p ? " " : ""}{v.p}</p>
      )}
      {skipped.length > 0 && (
        <p className="strip__more" data-testid={`${testid}-unscored`}>
          Not scored: {skipped.map((u) => `${mediumDate(u.date)} (${u.reason})`).join("; ")}.
        </p>
      )}
    </div>
  );
}

/** The key for the strips, said once above them. */
export function StripKey() {
  return (
    <p className="strip-key" data-testid="strip-key">
      <span className="strip-key__item"><span className="strip__dot strip__dot--key" aria-hidden="true" /> how often the claim held</span>
      <span className="strip-key__item"><span className="strip__base strip__base--key" aria-hidden="true" /> the base rate: how often the target went that way on all comparable days</span>
    </p>
  );
}

/** Tonight's state on a claim's row, in the same words as the block at the top. */
export function FiringMarks({ claim, firedNote, asof }: { claim: Claim; firedNote: string; asof: string | null }) {
  const f = firing(claim.entry, asof);
  const marks: string[] = [];
  // The board's own words: a firing may not count as a new case.
  if (f.fired) marks.push(`Fired today ${(firedNote ?? "").trim().replace(/^fired\s*/i, "")}`.trim());
  if (f.scored) marks.push("Scored at this close");
  if (f.pending.length) marks.push("Waiting for data");
  else if (f.due && !f.scored) marks.push("Due at this close");
  if (f.open.length) marks.push(`${num(f.open.length, 0)} ${f.open.length === 1 ? "window" : "windows"} open`);
  const revised = revisedText(claim.entry?.superseded_count);
  if (revised) marks.push(revised);
  if (marks.length === 0) return null;
  return (
    <ul className="claim__marks" data-testid="claim-marks" aria-label="Tonight">
      {marks.map((m) => <li key={m} className="chip">{m}</li>)}
    </ul>
  );
}

/** What the claim is tested on, and when it is expected to fail. */
function Terms({ claim }: { claim: Claim }) {
  const { v } = claim;
  return (
    <dl className="claim__terms">
      <div><dt>Measures</dt><dd>{v.target_label}</dd></div>
      {v.spec_text && <div><dt>Tested as</dt><dd>{v.spec_text}</dd></div>}
      {v.fails_when && <div><dt>Fails when</dt><dd data-testid="fails-when">{v.fails_when}</dd></div>}
    </dl>
  );
}

function Strips({ claim, boardShown, showP, detail = false }: { claim: Claim; boardShown: boolean; showP: boolean; detail?: boolean }) {
  const { v, entry } = claim;
  const f = isForward(entry ?? undefined) ? (entry as ForwardEntry) : null;
  return (
    <div className="claim__strips">
      <Strip label={historyLabel(v.added)} panel={v.history} units={v.units} error={v.history_error} testid="strip-history" showP={showP} unscored={detail} />
      {boardShown && f ? (
        <Strip label={SINCE_LABEL} panel={f.since_added} units={v.units} error={f.error} testid="strip-since" showP={showP} unscored={detail} />
      ) : (
        <div className="strip" data-testid="strip-since" data-state="none">
          <p className="strip__label">{SINCE_LABEL}</p>
          <p className="strip__text">{boardShown ? "Not on tonight’s board." : "Tonight’s board isn’t available."}</p>
        </div>
      )}
    </div>
  );
}

/** A forward claim in the list: its words, both scorecards, and tonight's state. */
export function ClaimRow({ claim, firedNote, asof, showP }: { claim: Claim; firedNote: string; asof: string | null; showP: boolean }) {
  return (
    <li className="claim" id={`claim-${claim.v.id}`} data-testid="claim-row" data-claim={claim.v.id}>
      <FiringMarks claim={claim} firedNote={firedNote} asof={asof} />
      <h3 className="claim__title">
        <Link href={claimHref(claim.v.id)} scroll={false} data-panel-link="">{claimText(claim.v)}</Link>
      </h3>
      <Terms claim={claim} />
      <Strips claim={claim} boardShown={asof !== null} showP={showP} />
    </li>
  );
}

/** At this close: what fired, what was scored, what is still open. The rows carry the same marks. */
export function TonightBlock({ claims, board }: { claims: Claim[]; board: LibraryBoard }) {
  const states = claims.map((c) => ({ c, f: firing(c.entry, board.asof) }));
  const fired = states.filter((s) => s.f.fired);
  // Scored means a result for this close is stored; a claim still waiting for its target's value is listed apart.
  const scored = states.filter((s) => s.f.scored || (s.f.due && s.f.pending.length === 0));
  const waiting = states.filter((s) => s.f.pending.length > 0);
  const open = states.filter((s) => s.f.open.length > 0);
  const note = sentenceStart(board.triggered_note) ?? "Fired";
  const link = (c: Claim) => <Link href={claimHref(c.v.id)} scroll={false} data-panel-link="">{claimText(c.v)}</Link>;
  return (
    <section className="tonight" aria-labelledby="tonight-title" data-testid="tonight">
      <h2 id="tonight-title">At this close</h2>
      {fired.length + scored.length + waiting.length + open.length === 0 && (
        <p className="quiet-line">No claim’s condition held at this close, and none is waiting to be scored.</p>
      )}
      {fired.length > 0 && (
        <div data-testid="tonight-fired">
          <h3>{note}</h3>
          <ul>
            {fired.map(({ c }) => (
              <li key={c.v.id}>
                {link(c)}
                {((c.entry as ForwardEntry).today_reading ?? []).map((r) => (
                  <span key={r.series} className="tonight__reading"> Reading: {readingText(r)} <code>{r.series}</code>.</span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {scored.length > 0 && (
        <div data-testid="tonight-due">
          <h3>Due at this close</h3>
          <ul>
            {scored.map(({ c, f }) => (
              <li key={c.v.id}>{link(c)} <span className="tonight__result">{f.scored ? triggerResult(f.scored, c.v.units) : "No result stored."}</span></li>
            ))}
          </ul>
        </div>
      )}
      {waiting.length > 0 && (
        <div data-testid="tonight-waiting">
          <h3>Waiting for data</h3>
          <ul>
            {waiting.map(({ c, f }) => (
              <li key={c.v.id}>
                {link(c)}{" "}
                <span className="tonight__result">{f.pending.map((t) => triggerResult(t, c.v.units)).join(" ")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {open.length > 0 && (
        <div data-testid="tonight-open">
          <h3>Windows still open</h3>
          <ul>
            {open.map(({ c, f }) => (
              <li key={c.v.id}>
                {link(c)}{" "}
                <span className="tonight__result">
                  Fired {f.open.map((t) => mediumDate(t.date)).join(", ")}; {f.open.length === 1 ? "closes" : "the next closes"} {mediumDate(f.open.map((t) => t.closes ?? t.date).sort()[0]!)}.
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** A reading's unit as the board gives it ("%" on the number, any other after a space); none given, none printed. */
const unitAfter = (u: string | null | undefined) => {
  const t = typeof u === "string" ? u.trim() : "";
  return t === "%" ? "%" : t ? ` ${t}` : "";
};

/** A tracker's or a slow claim's current reading: no hit rate, ever. */
export function WatchRow({ claim }: { claim: Claim }) {
  const { v } = claim;
  const e = claim.entry as WatchEntry | null;
  const r = e?.reading;
  const hist = r?.history_1y ?? [];
  const spark = sparkPath(hist, 240, 48);
  const vals = hist.map((h) => h.value).filter((x): x is number => typeof x === "number");
  return (
    <li className="claim claim--watch" id={`claim-${v.id}`} data-testid="watch-row" data-claim={v.id} data-kind={v.kind}>
      <h3 className="claim__title">{claimText(v)}</h3>
      {e?.error ? (
        <p className="strip__text">Not computed tonight: {e.error}</p>
      ) : !r ? (
        <p className="quiet-line">{e ? "No reading tonight." : "Tonight’s board isn’t available."}</p>
      ) : (
        <div className="watch">
          <div className="watch__now">
            <p>
              <span className="watch__value">{typeof r.value === "number" ? num(r.value, 2) : "n/a"}{unitAfter(r.units)}</span>{" "}
              <span className="watch__what">{e?.target_label ?? v.target_label}</span>
              {r.asof && <>, as of {mediumDate(r.asof)}</>}
              {r.stale && <> <span className="chip chip--provisional" data-testid="watch-stale">Not updated</span></>}
              {r.reason && <span className="watch__reason"> ({r.reason})</span>}
            </p>
            {r.with && (
              <p className="quiet-line">
                Beside it: {typeof r.with.value === "number" ? num(r.with.value, 2) : "n/a"}{unitAfter(r.with.units)} <code>{r.with.series}</code>
                {r.with.asof && <>, as of {mediumDate(r.with.asof)}</>}
                {r.with.stale && <> <span className="chip chip--provisional">Not updated</span></>}.
              </p>
            )}
            {typeof r.days_inverted_last_250 === "number" && (
              <p className="quiet-line">Inverted on {num(r.days_inverted_last_250, 0)} of the past 250 sessions.</p>
            )}
            <p className="watch__note" data-testid="watch-note">{r.note ?? v.note ?? "Watched, not scored: there is no hit rate for this claim."}</p>
          </div>
          {spark.d && (
            <svg className="watch__spark" viewBox="0 0 240 48" role="img"
              aria-label={`The past year: from ${num(vals[0], 2)} to ${num(vals[vals.length - 1], 2)}, between ${num(Math.min(...vals), 2)} and ${num(Math.max(...vals), 2)}.`}>
              {spark.zeroY !== null && <line x1="0" x2="240" y1={spark.zeroY} y2={spark.zeroY} className="watch__zero" />}
              <path d={spark.d} className="watch__line" />
            </svg>
          )}
        </div>
      )}
      {(v.chain?.steps ?? []).length > 0 && (
        <details className="claim__chain">
          <summary>How it’s meant to work</summary>
          <Chain claim={claim} />
        </details>
      )}
    </li>
  );
}

function Chain({ claim }: { claim: Claim }) {
  const c = claim.v.chain;
  return (
    <>
      {c?.chain_if && <p>If {c.chain_if}:</p>}
      <ol className="chain">
        {(c?.steps ?? []).map((s, i) => <li key={i}>{s.text}</li>)}
      </ol>
    </>
  );
}

function RegimeTable({ block, history, since, today }: {
  block: string; history: RegimeBucket[]; since: RegimeBucket[]; today: string | null;
}) {
  const ids = [...new Set([...history.map((b) => b.id), ...since.map((b) => b.id)])];
  const cell = (b: RegimeBucket | undefined) =>
    !b ? "n/a" : b.too_few || typeof b.hit_rate !== "number" ? `too few (n = ${num(b.n, 0)})` : `${Math.round(b.hit_rate * 100)}% of ${num(b.n, 0)}`;
  return (
    <table className="regimes">
      <caption className="visually-hidden">{block}</caption>
      <thead>
        <tr><th scope="col">Condition at the trigger</th><th scope="col" className="n">History (in-sample)</th><th scope="col" className="n">Since added</th></tr>
      </thead>
      <tbody>
        {ids.map((id) => {
          const h = history.find((b) => b.id === id), s = since.find((b) => b.id === id);
          const label = (h ?? s)!.detail ?? (h ?? s)!.label;
          return (
            <tr key={id} data-today={id === today || undefined}>
              <th scope="row">{label}{id === today && <span className="regimes__today"> (today)</span>}</th>
              <td className="n">{cell(h)}</td>
              <td className="n">{cell(s)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The claim in full, in the detail panel. */
export function ClaimDetail({ claim, asof, briefDates, firedNote, showP }: {
  claim: Claim; asof: string | null; briefDates: ReadonlySet<string>; firedNote: string; showP: boolean;
}) {
  const boardShown = asof !== null;
  const { v } = claim;
  const e = isForward(claim.entry ?? undefined) ? (claim.entry as ForwardEntry) : null;
  const hb = v.history?.by_regime ?? {}, sb = e?.since_added?.by_regime ?? {};
  const blocks = [...new Set([...Object.keys(hb), ...Object.keys(sb)])];
  const range = v.history?.first_case && v.history?.last_case
    ? `History cases from ${mediumDate(v.history.first_case)} to ${mediumDate(v.history.last_case)}.` : null;
  return (
    <article className="claim-detail" aria-labelledby="panel-title" data-testid="claim-detail" data-claim={v.id}>
      <FiringMarks claim={claim} firedNote={firedNote} asof={asof} />
      <h2 id="panel-title" tabIndex={-1}>{claimText(v)}</h2>
      <Terms claim={claim} />
      {/* Each sample's unscored dates sit under its own strip: the two are never one list. */}
      <Strips claim={claim} boardShown={boardShown} showP={showP} detail />
      {range && <p className="quiet-line">{range}</p>}

      {(v.chain?.steps ?? []).length > 0 && (
        <section aria-labelledby="claim-chain">
          <h3 id="claim-chain">How it’s meant to work</h3>
          <Chain claim={claim} />
        </section>
      )}

      {e && (
        <section aria-labelledby="claim-tonight">
          <h3 id="claim-tonight">At this close</h3>
          {(e.today_reading ?? []).map((r) => (
            <p key={r.series} data-testid="claim-reading">Condition reading: {readingText(r)} <code>{r.series}</code>.</p>
          ))}
          {e.regime_today && (
            <p className="quiet-line">
              Conditions: {Object.values(e.regime_today).filter((x): x is NonNullable<typeof x> => !!x).map((x) => x.label).join(", ") || "not known"}.
            </p>
          )}
        </section>
      )}

      {e && (e.last5 ?? []).length > 0 && (
        <section aria-labelledby="claim-last5" data-testid="claim-last5">
          <h3 id="claim-last5">The last five times it fired</h3>
          <table>
            <thead>
              <tr><th scope="col">Fired</th><th scope="col">Sample</th><th scope="col">Result</th></tr>
            </thead>
            <tbody>
              {e.last5!.map((t) => (
                <tr key={`${t.date}-${t.panel}`} data-state={t.state}>
                  <th scope="row">
                    {briefDates.has(t.date)
                      ? <Link href={`/days/${t.date}`} data-testid="last5-day">{mediumDate(t.date)}</Link>
                      : mediumDate(t.date)}
                  </th>
                  <td>{t.panel === "history" ? "History (in-sample)" : "Since added"}</td>
                  <td>{triggerResult(t, v.units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {blocks.length > 0 && (
        <section aria-labelledby="claim-regimes" data-testid="claim-regimes">
          <h3 id="claim-regimes">By market conditions</h3>
          <p className="quiet-line">How often it held in each condition, by sample. Cells under 20 cases show no rate.</p>
          {blocks.map((b) => (
            <RegimeTable key={b} block={b} history={hb[b] ?? []} since={sb[b] ?? []} today={e?.regime_today?.[b]?.id ?? null} />
          ))}
        </section>
      )}

      {(v.note || v.history?.note) && <p className="quiet-line">{v.note ?? v.history?.note}</p>}

      {claim.older.length > 0 && (
        <section aria-labelledby="claim-older" data-testid="claim-older">
          <h3 id="claim-older">Earlier versions</h3>
          <ul>
            {claim.older.map((o) => (
              <li key={o.version}>
                Version {num(o.version, 0)}, added {mediumDate(o.added)}: {claimText(o)}{" "}
                <span className="quiet-line">{panelView(o.history, o.units, o.history_error).text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

