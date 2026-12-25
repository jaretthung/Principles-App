import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { hrefFor } from "@/lib/entities";
import { dayBefore } from "@/lib/et";
import { longDate } from "@/lib/format";
import { stripRow } from "@/lib/market-strip";
import {
  agendaAnchor, isCite, publishedText, sourceAnchor, storyAnchor,
  type AgendaItem, type Edition, type EventDay, type MorningSource, type Paragraph, type Story,
} from "@/lib/morning";
import { READING_LABEL } from "@/lib/past-cases";
import { isHttp } from "@/lib/written";
import { MarketStrip } from "@/components/MarketStrip";

/** A source as a citation's accessible name says it: "Example News: “A title”". A title is a quotation. */
const sourceName = (s: MorningSource) => (s.publisher ? `${s.publisher}: “${s.title}”` : `“${s.title}”`);

/**
 * A paragraph's segments, as stored: text as text (never markup), a value as its renderer wrote it, and a citation as
 * a link to its numbered entry in the sources list on this page, so it works with script on or off.
 */
function Segs({ p, sources }: { p: Paragraph; sources: ReadonlyMap<number, MorningSource> }) {
  return (
    <>
      {p.map((s, i) => {
        if (isCite(s)) {
          const src = sources.get(s.value as number);
          if (!src) return null;
          return (
            <a key={i} className="cite" href={`#${sourceAnchor(src.n)}`} aria-label={`${s.text} ${sourceName(src)}`} data-testid="morning-cite">
              {s.text}
            </a>
          );
        }
        if (s.format !== undefined || Array.isArray(s.facts)) return <span key={i} className="seg-value">{s.text}</span>;
        return s.text;
      })}
    </>
  );
}

function Paras({ ps, sources, className }: { ps: Paragraph[]; sources: ReadonlyMap<number, MorningSource>; className?: string }) {
  return (
    <>
      {ps.map((p, i) => <p key={i} className={className}><Segs p={p} sources={sources} /></p>)}
    </>
  );
}

/**
 * The note on a day US markets are closed. The stored sentence says "today", which is true only on that day; after it,
 * the note is written from the stored reason and holiday name, with the date.
 */
function closedNote(closed: NonNullable<Edition["closed"]>, date: string, today: string): string {
  if (date === today) return closed.text;
  const why = closed.holiday_name ?? (closed.reason === "weekend" ? "the weekend" : null);
  return `US markets were closed on ${longDate(date)}${why ? `, for ${why}` : ""}.`;
}

/** Why an edition was written by code, by its stored reason (analyst/src/mca/morning/contract.py REASONS): on its own
 *  day, and on any other. */
export const WHY_BY_CODE: ReadonlyMap<string, readonly [onTheDay: string, later: string]> = new Map([
  ["morning_off", ["The morning briefing is switched off, so overnight news was not looked for.", "The morning briefing was switched off, so overnight news was not looked for."]],
  ["writer_off", ["The writer is switched off, so overnight news was not looked for.", "The writer was switched off, so overnight news was not looked for."]],
  ["unreachable", ["The writing model could not be reached this morning, so overnight news was not looked for.", "The writing model could not be reached that morning, so overnight news was not looked for."]],
  ["guard", ["This morning’s spending limit was reached, so overnight news was not looked for.", "That morning’s spending limit was reached, so overnight news was not looked for."]],
  ["failed", ["No story passed this morning’s checks, so none is shown.", "No story passed that morning’s checks, so none is shown."]],
]);

/**
 * Why there are no stories, in an edition written by code. The stored sentences say "this morning", "yesterday's close"
 * and "today's calendar", which hold only on that day, after a day with a close, with that day's own calendar: a holiday
 * or a weekend breaks them on the day itself. Where they don't hold, the sentence is written from the stored reason and
 * the two dates. A reason this page doesn't know keeps its stored words.
 */
function fallbackNote(e: Edition, today: string): string | undefined {
  const basis = e.markets.basis_date, day = e.agenda.day, onTheDay = e.date === today;
  const why = e.fallback && WHY_BY_CODE.get(e.fallback.reason);
  if (!why || (onTheDay && basis === dayBefore(today) && day === today)) return e.fallback?.text;
  const close = !basis ? "" : basis === dayBefore(today) ? "yesterday’s close and " : `the close of ${longDate(basis)}, and `;
  const calendar = day === today ? "today’s calendar" : `the calendar for ${longDate(day)}`;
  return `${why[onTheDay ? 0 : 1]} This edition was written by code from stored data: ${close}${calendar}.`;
}

/** The note that few stories passed the checks: as stored on its own day; after it, "this morning" is that morning. */
const fewNote = (e: Edition, today: string): string | null =>
  !e.few_stories_note || e.date === today ? e.few_stories_note
    : `Only ${e.stories.length} ${e.stories.length === 1 ? "story" : "stories"} passed that morning’s checks.`;

/** "8:30 a.m. ET" from the agenda's "08:30" (already New York time); anything else as stored. */
export function clockText(t: string | null): string | null {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "a.m." : "p.m."} ET`;
}

function StoryView({ s, sources, eventDay }: { s: Story; sources: ReadonlyMap<number, MorningSource>; eventDay: EventDay }) {
  return (
    <article className="mstory" id={storyAnchor(s.key)} aria-labelledby={`${storyAnchor(s.key)}-h`} data-testid="morning-story" data-story={s.key}>
      <p className="mstory__tag" data-tag={s.tag.key}>{s.tag.label}</p>
      <h3 className="mstory__head" id={`${storyAnchor(s.key)}-h`}>{s.headline}</h3>
      <h4 className="mstory__part">What happened</h4>
      <Paras ps={s.what_happened} sources={sources} />
      <h4 className="mstory__part">Why</h4>
      {s.why_state === "reported"
        ? <Paras ps={s.why} sources={sources} />
        : <p className="mstory__unexplained" data-testid="morning-unexplained">{s.unexplained_text}</p>}
      {/* The writer's own: its reading, and how the story could reach prices (the kind of cause, the route, the markets it
          bears on and the sentence under them). No source is cited for any of it, and no price after the close is known,
          so all of it sits under the evening brief's label for a reading, with that brief's dashed rule. */}
      {(s.reading || s.chain) && (
        <div className="cause-reading" data-testid="morning-reading">
          <p className="cause-reading__label">{s.reading?.label ?? READING_LABEL}</p>
          {s.reading && <Paras ps={s.reading.paragraphs} sources={sources} />}
          {s.chain && (
            <div className="mstory__chain" data-testid="morning-chain">
              <p className="mstory__chain-head" id={`${storyAnchor(s.key)}-chain`}>How it reaches prices</p>
              <ol className="chain" aria-labelledby={`${storyAnchor(s.key)}-chain`}>
                <li className="chain__step"><span className="chain__what">Cause:</span> {s.chain.cause_type.label}</li>
                {s.chain.via.length > 0 && (
                  <li className="chain__step"><span className="chain__what">Through:</span> {s.chain.via.map((v) => v.label).join(", ")}</li>
                )}
                {/* Stored as `moved`, but it is the markets the story bears on: nothing measures whether they moved. */}
                {s.chain.moved.length > 0 && (
                  <li className="chain__step"><span className="chain__what">Could affect:</span> {s.chain.moved.map((v) => v.label).join(", ")}</li>
                )}
              </ol>
              {s.chain.channel.length > 0 && <Paras ps={s.chain.channel} sources={sources} className="mstory__channel" />}
            </div>
          )}
        </div>
      )}
      {s.principles.length > 0 && (
        <div className="mstory__principles">
          <p className="mstory__part-inline">From the principles</p>
          <ul>
            {s.principles.map((p) => (
              <li key={p.id}><Link href={hrefFor({ kind: "principle", id: p.id })}>{p.statement.replace(/^Claim: /, "")}</Link></li>
            ))}
          </ul>
        </div>
      )}
      {s.watch && (
        <p className="mstory__watch" data-testid="morning-watch">
          <span className="mstory__part-inline">Watch</span>{" "}
          <a href={`#${agendaAnchor(s.watch.key)}`}>{s.watch.label}</a>
          {clockText(s.watch.time_et) && <>, {clockText(s.watch.time_et)}</>}
          {eventDay.has(s.watch.key) && <> (<Link href={eventDay.href(s.watch.key)}>how it came out</Link>)</>}
        </p>
      )}
    </article>
  );
}

function AgendaRow({ it, eventDay }: { it: AgendaItem; eventDay: EventDay }) {
  const when = clockText(it.time_et);
  // Stored words ("after the close"), printed as they are.
  const timing = it.earnings_timing;
  return (
    <li className="magenda__item" id={agendaAnchor(it.key)} data-testid="morning-agenda-item" data-key={it.key}>
      <span className="magenda__time">{when ?? timing ?? "Time not set"}</span>
      <span className="magenda__what">
        <span className="magenda__name">{it.name}</span>
        {when && timing && <span className="magenda__note">, {timing}</span>}
        {it.expectation && (
          <span className="magenda__expect">
            . {it.expectation.basis_label}: <span className="seg-value">{it.expectation.text}</span>
          </span>
        )}
        {eventDay.has(it.key) && <> <Link className="magenda__event" href={eventDay.href(it.key)}>How it came out</Link></>}
      </span>
    </li>
  );
}

/**
 * /morning without a briefing to show: none written yet, or a newest one this page won't show (`doubted`, its date),
 * said plainly, with the way to the one before it when there is one. Never "no briefing yet" for one that exists.
 */
export function MorningUnavailable({ doubted, older, notSetUp = false }: {
  doubted: string | null; older: string | null; notSetUp?: boolean;
}) {
  return (
    <div className="morning" data-testid={notSetUp ? "morning-not-set-up" : doubted ? "morning-unshown" : "morning-none"}>
      <h1 className="morning__title">Morning briefing</h1>
      {notSetUp
        ? <p>The morning briefing isn’t set up yet.</p>
        : doubted
          ? <p>The newest briefing can’t be shown.</p>
          : <p>There’s no morning briefing yet. Each is written before the open, from what happened since the last close.</p>}
      {older && (
        <nav className="morning__pager" aria-label="Other briefings">
          <Link href={`/morning/${older}`} rel="prev">Earlier: {longDate(older)}<LinkPending /></Link>
        </nav>
      )}
    </div>
  );
}

/**
 * One morning's briefing: what happened since the last close and why, the markets at that close, the stories, the
 * day’s calendar, and the numbered sources every citation links to. Every word of the briefing is stored text; the page
 * adds its own only where the stored one would say "today" on another day.
 */
export function MorningView({ e, older, newer, eventDay, canCall, today, newest }: {
  e: Edition; older: string | null; newer: string | null; eventDay: EventDay;
  /** The reader's date in New York (lib/et.ts etToday), which may not be the edition's: "today" is said by this one. */
  today: string;
  /** Shown as the newest there is (/morning), so a reader is told when it isn't today's. */
  newest: boolean;
  /** Whether this reader can record a call (lib/auth.ts mayRecordCalls): the link promises a call only then. */
  canCall: boolean;
}) {
  const sources = new Map(e.sources.map((s) => [s.n, s]));
  const basis = e.markets.basis_date;
  const rows = basis ? e.markets.rows.map((r) => stripRow(r, basis)) : [];
  // An edition written by code has markets and a calendar only: no cause to give away, so no practice line.
  const tellsCauses = e.opener !== null || e.stories.length > 0 || e.quick_hits.length > 0;
  return (
    <article className="morning" data-testid="morning" data-date={e.date} data-written-by={e.written_by}>
      <header className="morning__mast">
        <h1 className="morning__title">Morning briefing</h1>
        <p className="morning__date"><time dateTime={e.date}>{longDate(e.date)}</time></p>
        {newest && e.date !== today && (
          <p className="morning__meta" data-testid="morning-not-today">This is the newest briefing. There isn’t one for today.</p>
        )}
        {(e.written_at_et || e.reading_minutes) && (
          <p className="morning__meta" data-testid="morning-meta">
            {e.written_at_et && <>Written at {clockText(e.written_at_et)}.</>}
            {e.written_at_et && e.reading_minutes ? " " : null}
            {e.reading_minutes && <>About {e.reading_minutes} minute{e.reading_minutes === 1 ? "" : "s"} to read.</>}
          </p>
        )}
        {tellsCauses && (
          <p className="morning__practice" data-testid="morning-practice">
            Practice mode: reading this first gives away{" "}
            {basis && basis !== dayBefore(today) ? `the causes behind the moves of ${longDate(basis)}` : "yesterday’s causes"}.
            {/* The day the briefing reads from: its cards are where the calls are made, or, for a reader who can't record
                one, decided in the head. */}
            {basis && <> <Link href={hrefFor({ kind: "day", date: basis })} data-testid="morning-calls-first">{canCall ? "Make your calls first" : "Try the cards first"}<LinkPending /></Link></>}
          </p>
        )}
      </header>

      {e.closed && <p className="notice morning__closed" data-testid="morning-closed">{closedNote(e.closed, e.date, today)}</p>}

      {/* A code edition has no opener: the words for why, said plainly, not as a lede. */}
      {e.opener
        ? <div className="morning__lede" data-testid="morning-opener"><Paras ps={e.opener} sources={sources} /></div>
        : <p className="morning__fallback" data-testid="morning-fallback">{fallbackNote(e, today)}</p>}

      {rows.length > 0 && (
        <div className="morning__markets" data-testid="morning-markets">
          <MarketStrip rows={rows} title={e.markets.basis_label ? `Markets at ${e.markets.basis_label}` : "Markets at the last close"} />
          {e.markets.note && <p className="field__hint" data-testid="morning-markets-note">{e.markets.note}</p>}
          {e.day_brief_exists && basis && (
            <p><Link href={hrefFor({ kind: "day", date: basis })} data-testid="morning-day-link">How {longDate(basis)} closed, in full<LinkPending /></Link></p>
          )}
        </div>
      )}

      {e.stories.length > 0 && (
        <section className="morning__section" aria-labelledby="m-stories">
          <h2 id="m-stories">The stories</h2>
          {e.few_stories_note && <p className="field__hint" data-testid="morning-few">{fewNote(e, today)}</p>}
          {e.stories.map((s) => <StoryView key={s.key} s={s} sources={sources} eventDay={eventDay} />)}
        </section>
      )}

      {e.quick_hits.length > 0 && (
        <section className="morning__section" aria-labelledby="m-brief">
          <h2 id="m-brief">In brief</h2>
          <ul className="mbrief">
            {e.quick_hits.map((q, i) => (
              <li key={i} data-testid="morning-hit" data-undated={q.undated ? "" : undefined}>
                <Paras ps={q.paragraphs} sources={sources} />
                {/* From the stored flag only, in words: when it was published isn't known. */}
                {q.undated && <p className="mbrief__undated" data-testid="morning-hit-undated">Publication time not known</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="morning__section" aria-labelledby="m-agenda">
        <h2 id="m-agenda">{e.agenda.day === today ? "On today’s calendar" : `On the calendar for ${longDate(e.agenda.day)}`}</h2>
        {e.agenda.items.length > 0
          ? <ul className="magenda">{e.agenda.items.map((it) => <AgendaRow key={it.key} it={it} eventDay={eventDay} />)}</ul>
          : <p className="field__hint" data-testid="morning-agenda-none">Nothing scheduled that this app tracks.</p>}
        {e.agenda.next.length > 0 && (
          <>
            <h3 className="magenda__later">Later</h3>
            <ul className="magenda magenda--next">
              {e.agenda.next.map((n) => (
                <li key={n.day} className="magenda__item"><span className="magenda__time">{n.label}</span><span className="magenda__what">{n.text}</span></li>
              ))}
            </ul>
          </>
        )}
      </section>

      {e.sources.length > 0 && (
        <section className="morning__section" aria-labelledby="m-sources">
          <h2 id="m-sources">Sources</h2>
          <ol className="msources">
            {e.sources.map((s) => {
              const when = publishedText(s);
              return (
                <li key={s.n} id={sourceAnchor(s.n)} value={s.n} data-testid="morning-source">
                  {s.publisher && <span className="msources__pub">{s.publisher}: </span>}
                  {isHttp(s.url)
                    ? <a href={s.url} rel="noopener noreferrer nofollow">{s.title}</a>
                    : <span>{s.title}</span>}
                  {when && <span className="msources__when">. {when}</span>}
                  {s.background && <span className="msources__when" data-testid="morning-source-background">. Background, published before the last close</span>}
                  {s.gist && <p className="msources__gist">{s.gist}</p>}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {(older || newer) && (
        <nav className="morning__pager" aria-label="Other briefings">
          {older && <Link href={`/morning/${older}`} rel="prev">Earlier: {longDate(older)}<LinkPending /></Link>}
          {newer && <Link href={`/morning/${newer}`} rel="next">Later: {longDate(newer)}<LinkPending /></Link>}
        </nav>
      )}
    </article>
  );
}
