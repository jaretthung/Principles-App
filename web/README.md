# Reading view

The web app for reading each day's brief. Built with Next.js (App Router).
It runs in one of two modes, and you choose which:

- **Fixtures:** saved synthetic briefs. No database, no keys, no sign-in. This is
  what `npm run dev` shows, and what the tests and the demo use.
- **Live:** the `briefs` table in Supabase. Every page needs a signed-in reader,
  who signs in with a six-digit code sent by email.

```bash
cd web && npm ci
```

```bash
npm run dev
```

Open http://localhost:3000. The front door (`/`) is the newest day itself.

## The frame

- **Site nav:** Latest day (`/`, the newest day stored), Days, Principles, Industries and,
  for the owner, Your calls, with the page on screen marked. Latest day is marked
  only at `/`; any day reached by its date, the newest included, is under Days.
  The nav and the layout read nothing, so no page waits on them: the newest
  date is read by `/` alone. At `/` the day's panels open at `/?card=…`,
  `/?event=…` and `/?ref=…` and close back to `/`; other days are linked by
  date. On a desktop it sits in
  one row with the site name; on a phone it is a tab bar at the foot of the
  screen, clear of the home indicator, and it steps aside while a card is open.
- **Widths:** pages of tables and cards (the days, a day, Principles,
  Industries, Your calls) use the wide frame (76rem); running text on them stays
  at 65 characters a line.
- **Targets:** every link and control is at least 24px tall; the nav, the
  filters and the toggles are at least 44px.
- **Font:** Source Sans 3 (Latin), served by the app and preloaded
  (`app/fonts.ts`). If it is not there in the first moments of a visit, that
  page stays in a stand-in scaled to the same widths and line heights ("Source
  Sans Fallback" in `app/globals.css`) and the font is used from the next page
  on, so its arrival never moves a line. The family is named `sourceSans3`, not
  a word like `sans` that the system resolves to its own font.

## What it shows

- **Trading days** (`/days`): every day with its verdict (quiet, busy, unusual),
  the S&P 500's move (SPY's row of the day's glance, picked by ticker: the true
  figure beside a signed bar on one fixed scale, a 3% move filling its half,
  stated once in the column header; a bigger move fills its half and ends in a
  break mark; the shared rarity badge only when the move was about 1 in 10 days
  or rarer; a dash when the pack has no SPY), how many moves were flagged, and
  how many chance alone would flag. On a phone the verdict sits under the date,
  "by chance" under the flags, and the badge shows "≈" in place of "About" to
  stay on one line (a screen reader still reads "About" at every width).
  The list reads only the counts and the glance (`data_pack->glance`), never
  the written brief, at most 250 days (`LIST_LIMIT`); past that it is paged by
  month before the read is widened.
- **A day** (`/days/YYYY-MM-DD`), read from "what happened" to "why", with
  detail only on request. A stored day is read long after it is over, so the page never calls it today: headings give its date, sentences say
  "this day", and an open panel says its day beside its place (`tests/unit/wording.test.ts` keeps it so):

  1. **The day's head:** the date, the verdict, and the count against chance
     ("29 flags, about 5 expected by chance"), always in view. Under it a
     sticky section nav (Story, Events on Dec 19, Flags, Market, Sectors, Events)
     links only the sections the day has.
  2. **The written brief,** when there is one: the headline, the summary,
     "What drove the day", and a link straight to the cards (moving keyboard
     focus there).
  3. **Key numbers:** SPY, QQQ, SOXX, the 10-year yield and the VIX, from the
     glance rows and `macro_glance`; only those present. On a wide screen
     they sit beside the brief; on a day with no brief (every live day until
     a written brief is stored) they are one strip, so the cards follow at
     once instead of below an empty column.
  4. **A same-day index gap,** when SPY parted from its index on the day: one
     compact notice above the cards, since it changes how to read them.
  5. **The day's events,** when the pack has `event_explainers`
     (`analyst/schema/event_explainers.md`): one row per scheduled release or
     tracked company result, with the pack's label and what came out, and the
     day's moves once, folded. A row opens the event in the panel at
     `?event=<id>`: what it is, how it came out against its basis, the usual
     chain in general (the size guard first when the pack gives one, and the
     proxy note before the day's verdicts), each step with the day's move, and the
     caveat. A pending report shows no moves; a withheld event shows only why.
     On a day no event reacted, one quiet line stands in its place.
  6. **Cards as tiles,** rarest first: a grid two or three across on a wide
     screen; on a phone one scroll-snapped row with a count ("2 of 8"), the
     arrow keys moving along it and every tile in the tab order. A tile shows
     only the name, the move as one figure, a rarity badge, the gist (the
     brief's title, else the plain description) and a cause line. The cause
     line is the brief's reported cause (solid rule); else its reading, under
     its own label (dashed); else the first same-day candidate under the
     fixed label "Same-day candidate, not confirmed" (`cause_candidates`,
     `analyst/schema/cause_candidates.md`); else "No explanation yet". The
     name is the tile's one link; its hit area covers the tile.
  7. **The detail panel.** A tile opens its card at its own URL,
     `/days/YYYY-MM-DD?card=<id>`: a side panel on a wide screen, a
     full-screen sheet on a phone. The page is server-rendered with the panel
     open (a native `<dialog>`), so refresh, sharing, Back and the brief's
     links work, and without JavaScript it is a plain page with a Close link.
     With JavaScript the panel is modal: focus moves to its heading, Escape or
     Close goes back to the day and focus returns to the tile. Under
     `prefers-reduced-motion` it appears without sliding.
  8. **Chance panel and notices,** side by side on a wide screen. The count,
     the comparison and the verdict are always visible; the grid of every test
     and the table by check open on request. On a quiet day, the caveat that a
     few rare moves turn up by chance alone is said here, once. Then the
     notices: a check that did not run, held-back moves, completeness, and
     earlier index-fund gaps (one dated line).
  9. **What to watch next and the sources,** when the brief has them.
  10. **More about the day.** Ten tiles, each with a one-line hint, opening in
     the same panel at `?ref=<id>`: the day at a glance (the full table, VIX
     and yields, and the one definition of "robust z"), sectors, what moved
     the S&P 500, the rarest moves in the S&P 500, what moved together,
     events and reactions, past days with similar conditions, 52-week highs
     and lows, the next session, and how the checks work. Nothing in them is
     a flag. The nav's Market, Sectors and Events, and a card's "Robust z",
     open them.

  In the panel, each card reads in the owner's order: cause first, then
  history, then statistics. That is the brief's title for the card; why it
  moved (the brief's cause and its sources, linked, then "Also on this day":
  up to three same-day candidates, each under its label, and a fund card's
  peer note); then history; then the move and how rare it was; your call; and
  the rest of the evidence. Every chart has its numbers printed beside it or
  in a table.
  - **Similar past days** (`past_cases`, phase 6): up to six single past days,
    each one case and never a rate. Each case's path from 5 sessions before its
    day to 20 after is drawn on one chart, lined up on its own day, with
    today's path to now on the same axes, in % or in times one day's usual swing. On a
    market day the benchmark's path is dashed under the chosen case. The list
    of cases is the control: native radios, so it works by keyboard, and with
    no script through CSS `:has()`. A click on a line chooses that case too,
    and `?case=TICKER-YYYY-MM-DD` keeps the choice in the URL. The chosen case
    shows its move (net of the benchmark on a market day), what was on that
    day (or "not known" for days older than the event data, never "none"),
    what came next against its usual swing, why it moved, and its path in a table. Why it
    moved is read from `case_studies` with the reader's own session
    (`lib/case-studies.ts`), selecting only the columns the analyst's schema
    lists, never the model, usage, cost or the validator's detail: whether it
    passed is the generated column `validator_ok` (migration
    20261201001100), as the column grants allow. A record that passed its checks is
    shown like a brief's cause: its basis, what a source reported with the
    source linked, our reading under its own label, and the sources, each one
    published more than three days after the day marked "published later".
    Otherwise only the status shows: "not researched yet", "did not pass the
    checks", or "withdrawn as wrong" with the reason. If the read fails, every
    case says "not researched yet". It reads `superseded_at` and
    `superseded_reason`, added by migration 20261201001000. Above that, the
    instrument's whole price history (`chart.history`, each week's close
    adjusted for splits and dividends, on a log scale when every close is
    above zero) marks every past day that moved about as far the same way; the six cases' markers are larger and
    a click on one chooses that case. Every marked day is also listed in a
    table under the chart. An earnings day prints the pack's verdict against
    the estimate as given (never recomputed), which session first could react,
    and the source. A day the benchmark traded away from its index shows the
    move net of the index and says why.
  - **What usually followed days like this:** directly under the chart, as
    the summary of the same idea. The chart marks every day that matched the
    rule; this block leaves out a day less than 20 trading days after one
    already counted, and prints both counts when they differ. What followed
    the days counted is first a sentence each for 1, 5 and 20 trading days:
    in how many cases it was higher, beside all days, the same sentence as by
    the call. Fewer than 10 past cases gives no such sentence, draws no range
    and carries a plain warning.
  - **The two folds:** each of these blocks keeps its count, its short form
    and every warning about the whole in the open, and folds the rest under
    one line (a `details`, so it opens without the page's code and its content
    is in the page from the server): the cases, their charts and causes; the
    range 8 in 10 fell within plus the median, 60 trading days and the days
    themselves. An address with `?case=` opens the first fold.
  - **The move in parts:** how much went with the market, how much with the
    sector and what is left over, as bars from one zero line. It is
    arithmetic and names no cause. Where the flag is the day's own move, it
    stands under the move, before the call and outside the gate (an own-way
    card's stays here, since its sentence gives a leftover by another method).

## Your call (Phase 3b): the first write path

In a card's panel, above the explanation, the owner can record a market call
before reading why: up or down, or beating or trailing a benchmark, over 1, 5,
20 or 60 sessions, with a one-line reason and, optionally, a cause type. The
confirmation says when the call starts: "the close of <date>" from the pack's
`session.next_close` while that close is ahead, otherwise "the next market
close". A call is never edited or deleted, and the form says so before it is
sent. A day is over once a newer day is stored or the close its calls would
have started at has passed (`lib/calls.ts`, `dayIsOver`). On its cards the form
says that a call recorded now is about now, leaves out what followed days like
that one (it stays in its own section above), and is folded shut under "Make a
call from now"; it opens by itself only to show an answer (a refusal).

- **"Why do you think it moved?"** (`components/NameCause.tsx`) stands before the
  call while the card's explanation is hidden, on cards whose cause the model
  looked for, and, where code wrote the brief, on cards that list what else
  happened that day: not where nothing is written yet or it is held back. The
  pinned bar offers "Name the cause first" beside "Show the explanation" ("Show
  the rest" where code wrote it). Once it shows, by a call or on request, the
  box is gone and the reader's words stand under "Why it moved" as "What you
  wrote". They are never judged, scored, sent or saved: the box has no name and
  stands outside the form, and the words live in the page's memory, by day and
  card, until a reload or a sign-out. Signing out does not reload the page, so
  whatever the page remembers of its reader is emptied by the Sign out button
  and again by the sign-in page (`lib/page-memory.ts`); anything new that
  remembers what a reader typed or picked hands its emptying in there. Every page
  also says whom it is drawn for (`export default forReader(Page)`,
  `components/ForReader.tsx`): in a second tab, left open while the reader
  changed or signed out in another, the next page drawn is loaded anew, so the
  header names the right reader and Back finds none of the last one's pages.
  Until it draws a new page, such a tab still shows what it showed.
- **"Practise this card again"** (`components/PractiseAgain.tsx`) ends "Why it
  moved" in practice mode. It takes the card off this browser's opened list, so
  its explanation, tile and bar go back to hidden, empties the box above, and
  leaves the reader at the card's top. A day's story that was open only because
  every card was closes too; one the reader showed by its own button stays, and
  the line under the button says so first. Recorded calls are not touched.
- **After the last card** (`components/LastCard.tsx`, `afterCards` in
  `lib/day-events.ts`): in practice mode, once every card of the day is open, a
  card's foot says so and leads to "What drove the day"; where code wrote the
  day, or no brief is shown, to its releases; and says nothing where there are
  none. It is a way on, never a count of what was got right. The link closes the
  card and moves the focus to that part (`data-close-to`, `DetailPanel.tsx`).
  Practice mode's line that causes stay hidden goes at the same moment. Where
  code wrote the day, its story says once that no cause is given, and the tiles
  do not repeat it.
- **A stock's other days** (`lib/stock-cards.ts`, `components/OtherDays.tsx`)
  end the answer on a card about one stock or fund: the other days it had a
  card, the newest first, five at most, each with what flagged it. A title, a
  cause, a size or a direction is never shown there, so each of those cards
  still asks its question. Search finds the same cards by company, fund or
  ticker, those of a ticker typed exactly first; cards about the whole market
  are not found. A card about a pair is found by either of its names: a second
  read, sent only for a name of a watched pair (`lib/pairs.ts`, held by a test
  against the pipeline's list), for each card's id and subject. It is given up
  on after two seconds, and then the name's own cards stand and a line says the
  pairs could not be read. `&stock=` beside the query keeps the cards to one
  ticker: "See every day" on a card, shown where there are more than five. Both
  ask the database only for the days whose cards hold a ticker from
  `data/instruments.json`, and read each card's id, ticker and check. The card
  gives up on it after one second and the search page after three, and both
  then say it is not available, never that there are none. A day page makes
  this read only with such a card open.
- **The same release on other days** (`lib/same-release.ts`,
  `components/SameRelease.tsx`) ends an open event: the other stored days that
  release, or that company's results, stood on, the newest first, five at most,
  each with the figure as printed and never what the markets did. Under the
  answer of "Name the usual moves" the same days lead to their own practice
  pages. Days are matched by the stored `event_key`, letter for letter, taken
  from the open day's pack. A result stored on two days is listed once, on the
  day it moved on. One read, given up on after a second and then said to be
  unavailable, never that there are none; made only with an event open, or for
  a practice form that is answered. It selects 24 slots of four fields, and its
  address must stay under the 8,000 characters the client warns at
  (`tests/unit/same-release.test.tsx`).

- **An answer to "Name the usual moves" is kept for the visit**
  (`components/StepPractice.tsx`), in the page's memory alone, by reader, day and
  event: the words and picks before they are sent, and the server's reply after. Back
  finds it and leaves the reader's place and focus alone; "Answer again, from
  empty" empties that one event, and a reload or a sign-out empties all. A reply
  for prices that have not moved yet is not kept, only what was picked.

- **What a call can be about** follows the card's check
  (`callTargetOf`, from analyst/schema/principles_and_views.md, "For the
  forms"): a pair card offers only "A beats or trails B"; the fear gauge
  offers VIX ("index level, not tradable") or SPY; breadth and the
  equal-weight gap offer RSP against SPY; sector spreads, news and data
  surprises have nothing the daily job can score, so the form says so.
  Other cards offer the tickers in their subject. The form also posts the
  day and card it came from (never inserted); the action reads that day's
  stored pack, works out what the card offers again, and refuses anything
  else, so a hand-built request can't record a ticker the card never
  offered. A free call's benchmark stays the reader's choice.
- **One table, granted columns only.** The form posts to a Server Action
  (`app/calls/actions.ts`) that inserts into `market_views` with exactly the
  columns the database grants for insert (`lib/calls.ts`, `GRANTED_COLUMNS`),
  less `principle_id`, which waits for the principles form. No user id, date
  or score is ever sent; the database and the daily job fill those.
- **The database decides.** The action runs with the signed-in reader's
  session and the publishable key; row level security allows only the
  owner's account (`app_owner`, migration 0500). A refusal is shown in plain
  words with the database's own message under it. Signed out, or signed in
  anonymously, the action refuses before any insert.
- **On the synthetic copy** the form shows, switched off, with a note, and
  "Your calls" says there are none.
- **"Hide the explanation until I've written my call"** is a checkbox above
  the form, remembered per browser (`lib/hide-why.ts`). It marks `<html>`
  before first paint, so the why, the same-day candidates, the evidence, the
  tiles' cause lines and the day's "What drove the day" never flash; each
  shows "Explanation hidden until you record a call." with a "Show it"
  button. Recording a call opens that card's explanation and the day's, and
  the reveal is remembered for that day. Without JavaScript nothing is hidden.
  History (similar past days, and what followed those counted) stays in
  view: it is a base rate, which is what a call should lean on.
  It is a choice in this browser, not proof: "Your record so far" says the
  record doesn't show whether an explanation was read before a call.

"Your calls" (`/calls`) lists every call newest first, each with its start,
its close and its result ("Not started yet" and "Waiting for the close" until
the daily job dates and scores it). The move is in percentage points: "+1.84%"
for up or down, "+1.84 pts vs SPY" against a benchmark. Above the list, the
**running record** has one row per horizon, never blended: it always shows
how many calls, and no hit rate or average until a horizon has 10 scored
calls ("3 scored so far"). Averages are left out where up/down and benchmark
calls are mixed, since their units differ.

## The written brief (Phase 2)

When a day has a written brief (shape `brief-draft/3` or `/4`) that passes every
check, the day page shows:

- a line above the headline when **code wrote it without the model**
  (`written_by: "code"`), with the reason from `fallback_reason`;
- its **headline and summary** at the top, under the date, then **what drove
  the day** (`day_cause`, under its own `label`);
- on **each card**, its title, what happened, and a "Why" with the basis in
  words (beside a small shape, never colour alone), above the evidence;
- **what to watch next**, and the **sources**, at the end.
- in a `brief-draft/4` brief, each source's **gist**: one line in our own
  words on what it reports (never a quote, so no quotation marks). It shows
  under the source's title, and under each cause that cites it, after the
  reported and read blocks ("The sources, in our words"). A gist longer than
  200 characters, or not text, withholds the brief; a source with none simply
  shows none, as every `/3` brief does.
- in a `brief-draft/5` brief, the writer's words on **the day's events**
  (`explainers`, `analyst/schema/event_explainers.md`, stage 2), in each
  event's panel:
  - **"What the news said"** first: what happened and why it mattered, every
    sentence citing a source, then those sources with their gists;
  - what code accepted, read from each explainer's `code` only (the writer's
    own `consensus`, `guidance` and `fomc_tone` are never read; a stored one
    withholds the brief): the **consensus forecast**, its quote word for word
    in quotation marks with its citation; a company's **guidance**; the
    **Fed's tone**, as the news read it. Guidance and tone also show in the
    band's row;
  - against a consensus, code's label ("Hotter than expected") and its
    recomputed verdicts, joined to the pack's chain by instrument (words-only
    steps skipped, each instrument once, in order). A chain that doesn't join,
    or no accepted consensus, leaves the pack's own reading (the proxy);
  - against the Fed's tone (`code.basis` "tone"), the same: code's label
    ("More hawkish than expected") and verdicts, with the quoted tone before
    them. A tone has no size, so a fired guard always wins over it. Under a
    shown guidance, one quiet line says guidance is shown, never scored;
  - every judged verdict says what it is read against ("read against the
    consensus", "the proxy", "the news's reading of the Fed's tone", or the
    provider's estimate), and a fired guard
    makes every step "not judged", enforced by the page as well as by code;
  - a value the validator refused or the verifier couldn't confirm
    (`<key>_refused` or `<key>_unverified` in the warnings) gets one quiet
    line saying it couldn't be confirmed against its source, never the value;
  - an explainer the independent check withheld (listed in the validator's
    `withheld_explainers`, or a warning `explainer_withheld`, or simply left
    out of `rendered.explainers`) shows nothing of the writer's: that event
    reads as the pack gives it (stage 1), and the rest of the brief stands.

  An explainer for an event the pack doesn't have (or withheld), one written
  twice, words that fail to render, an accepted value that isn't whole (a
  listed source, a quote of at most 40 words and 400 characters, a number, a known direction), or
  a source `about` something not in the brief withholds the whole brief.

A cause, the day's or a card's, is drawn in two blocks that never mix:

- **What a source reported** (`reported`), with a solid rule. Every sentence
  in it cites a source or is a fact code wrote.
- **Our reading** (`reading`), with a dashed rule, under `reading_label`
  ("Our reading, not confirmed by a source"). It is the writer's inference.
- The **channel** (how the cause reached the price) goes in the reported
  block only when `channel_sourced` is true; otherwise it opens the reading.
- Two small labels: the **kind of cause** (`cause_type`, in plain words) and,
  on a card, its **place in the day** (`relation_to_day`). `none_found` and
  `no_day_driver` show no label, since the basis and the day's cause already
  say so. `via` is data only and never shown.
- When a card's cause timing is `unclear`, `unchecked` or `stale`, one line
  says the timing was not confirmed, with the reason. The day's cause has no
  such line: it is never timed against one instrument, so it would show every day.

The written card is joined to the pack card by id. When a day has no written
brief, the page is exactly the statistics-only page.

- **The text is shown as given.** Each field is a list of segments whose
  `text` the analyst's renderer already formatted. The app never reformats a
  `value`. A value segment is a plain `<span class="seg-value">` in tabular
  figures, so it copies as ordinary text. Its `path` is kept as `data-path`,
  and nothing else uses it.
- **Citations count from 1.** A segment with `format: "source"` and `value: N`
  links to `sources[N - 1]`, as `analyst/schema/README.md` says. Its accessible
  name is "[N] publisher: “title”", and it opens with `rel="noopener noreferrer"`.
- **A fact is a clause code wrote** (`{text, ref, facts}`): shown as `text`, in
  tabular figures (`seg-value seg-fact`), like any value.
- **Sources are listed in the order a reader first meets them**, so a
  citation's number is its place in the list. Each reads: publisher, the title
  in quotation marks (it is a quotation), then the date. The date is shown when
  `date_status` is "confirmed", with "(date from the link)" when it is
  "from the link", and not at all when it is "not confirmed". A source with no
  `date_status` (the fixtures) shows `published`.
- **"No cause found" is an outcome, not a fault.** All three bases (reported,
  inferred, unexplained) share one neutral style.
- **Prose fails closed** (`lib/written.ts`). The brief is withheld, and the day
  shows its statistics with a short notice, when any of these is true:
  - the renderer reported problems;
  - the validator did not pass it;
  - it is for another day, or in an unknown shape version;
  - it was rendered from another pack: `rendered.pack_hash` is not the stored
    hash of the pack beside it, or the pack has no stored hash. Both are
    stored strings, compared as they are and never recomputed;
  - its card ids and the pack's differ either way;
  - a segment did not render (`[?]` or an error);
  - a citation points at no source, or a source link is not http(s);
  - a basis, cause type or relation to the day is unknown;
  - the day's cause is missing or unlabelled;
  - a cause has neither reported nor read text, or a reading has no label;
  - a reported cause came too late or after the close (`cause_fit`; the
    validator withholds these too);
  - it does not say who wrote it, or a source's `date_status` is unknown;
  - the headline is empty.

  The reasons go to the server log, not the page.
- **Synthetic sources say so, one by one.** A source with `synthetic: true` is
  tagged "Synthetic example"; the mark comes from the source, not from the file.
- **Live mode reads the written brief from the `briefs` row** (migration
  0400): `getBrief` selects `date, status, pack_hash, data_pack, rendered,
  validator` and passes the row through unchanged (`liveWritten` in
  `lib/briefs.ts`); the checks above decide whether it is shown. A live day
  whose `rendered` is still null reads as statistics only, with no notice.
  The end-to-end stand-in serves the sample written briefs that way, with
  2023-12-19 left unwritten.

Beside the brief, from the data pack:

- **A check that did not run** (`news.check` "did_not_run" or "partial") is
  one quiet line directly under the chance panel, in the pack's own words, and
  again under "How the checks work", so no news flag is never read as quiet
  news. The display keys on `check`, not on the note's wording.
- **The GDELT citation** (`news.citation`, `analyst/schema/news_gkg.md`):
  GDELT's terms ask for a citation and a link wherever its numbers are shown.
  "Source: The GDELT Project" goes on a news-spike card (linked in the panel;
  plain in the tile, whose name is its one link), on the news-coverage line,
  and once under "How the checks work". It is a link only when the url is
  http(s), plain text otherwise, and absent when the pack has none.
- **Topics not measured** (`news.not_covered`): one quiet line under "How
  the checks work", "News topics not measured: recession, export controls,
  …", from the pack's list, so no flag on them is not read as quiet news.
  Nothing when the list is empty, and not repeated when the note printed there
  already says it.
- **Provisional news shares** (`news.provisional`, null on older packs): a
  run made before the UTC day ended reads some of its 24 hourly GDELT files
  and stores nothing. A small "Provisional" mark then goes by the news check
  in "Tests and flags by check", by the news check under "How the checks
  work" with one sentence ("…from 22 of 24 hourly GDELT files, read before
  the UTC day ended…"), and on a news-spike card: by its source in the tile,
  with the sentence in the panel. The sentence is not repeated when the note
  printed there already says it.
- **Completeness**: a day with `complete: false` is a notice listing each
  reason, beside the held-back moves; `complete: null` (a pack the daily run
  did not save) is one quiet line; a complete day shows nothing, unless a
  few small stocks had no close (`completeness.held_back`): then one quiet
  line names them (with `held_back_names`), says the brief leaves them out,
  and what breadth was counted on.
- **The yield curve's provenance** (`lib/provenance.ts`): a curve carried
  from an earlier day (`macro_glance.curve_note`) is one quiet line under the
  yields; where the curve came from (`curve_source`) and closes a second call
  filled in (`completeness.recovered`) are quiet lines in "How the checks
  work", and so is each earlier day's held-back close this run fetched late
  (`completeness.late_closes`, one line per name: "HLT: its close for Dec 1,
  2026 arrived a day late and was added."). The shape carries no run date,
  so the line gives none. All optional: older packs show nothing.
- **Timed later** (`lib/retime.ts`, `lib/retimes-read.ts`): a card saved
  before the day's 5-minute bars were published may be timed again by a later
  run, which stores one row in `brief_retimes` (migration 20261201001300).
  The open card reads its row with the reader's own session, by date, card id
  and the day's current `briefs.pack_hash`, and shows it only when all three
  match, so a row for an earlier version of the pack never shows. It is a
  later note at the end of "The move" ("Timed later, from bars published after
  the brief, on Oct 12, 2024, 7:02 a.m. ET." and the new timing), or, when
  the bars were still not there, "Intraday bars for this move were still not
  available two sessions later, so its timing could not be checked." and the
  run's reason (the job writes this for a failed fetch too, so it never says
  the bars were not published). The brief's cause checked against
  the new timing sits with the explanation, behind the same gate, and only
  beside a written cause. The pack and the brief's words never change. The
  read never fails the page: a missing table, a refused read or a thrown
  error is no note, said only in the server log. Fixtures mode reads
  `fixtures/brief-retimes.json` (synthetic rows for 2024-10-11, one stored
  against another pack hash that must never show).
- **Robust z** is defined once, under the glance table (in "The day at a glance"), in usual daily
  swings: a robust standard deviation, about two days in three within it over many years. A move's size is
  said one way everywhere, "10.9 times its usual daily swing" (`lib/swings.ts`).

## Principles and Industries

Two pages beside the days, linked from the site nav ("Principles", "Industries";
the page on screen is marked). Both read tables from migration
20261202001400 with the reader's own session and only the listed columns
(`lib/boards-read.ts`), and both show a board only while its `pack_hash` is
that day's current `briefs.pack_hash`: the newest matching row, never another
(`pickBoard` in `lib/library.ts`). A failed read, a missing table, a
malformed board (a field the page reads missing or the wrong shape) or no
matching board shows "isn't available" on that page alone; the reason goes to
the server log. Fixtures mode reads `fixtures/library.json` and
`fixtures/industries.json` (synthetic, the analyst's).

- **Principles** (`/principles`, `lib/library.ts`, `components/Library.tsx`):
  every current claim in `library_versions`, grouped by theme (labels from the
  board), each statement led by "Claim:". Each scored claim has two strips
  that are never combined, anywhere: "History to <added> — written knowing
  this period (in-sample)" and "Since added (out of sample)", each a hit rate
  beside its base rate, or "Too few cases (n = X)". p is shown from 20 cases,
  as a number, never a verdict, and only while the board's multiple-testing
  note is on the page. "At this close" lists what fired ("fired (may
  not count as a new case)"), what was due, what is waiting for data (a
  pending trigger is never given a result) and which windows are still open;
  each claim's row carries the same marks, and "Revised N times" when it has
  older versions. `?claim=<id>` opens the claim in the panel: its terms, how
  it is meant to work, its stored cases (drawn, and as a table newest first
  that can list only those that went the expected way or only those that did
  not), when it fails, the by-conditions tables, tonight's readings, the last
  five firings (a date links to its day only when that brief exists) and its
  earlier versions. Watched claims show a reading and a year's line, never a
  hit rate. Without tonight's board the frozen history still shows, and
  before any history is frozen the board alone still shows. Each claim is
  drawn exactly once (`libraryView`): a claim on the board's `missing` list is
  only under "Not scored yet", grouped by theme, in its own words with the
  reason and, for a backfill, each series still short behind a disclosure;
  never also as a scorecard.
- **Industries** (`/industries`, `lib/industries.ts`): signal ratios lead with
  the 20-session change and where it sits in the past year, the level after
  it ("as of this snapshot"); returns, own or against the S&P 500 and sortable
  by any column, grouped as sectors, industries and commodities, with an old
  price basis and any missing figure said beside the fund, and a link to its
  card where the fund leads one that day (`lib/card-refs.ts`: the cards' ids and
  tickers, never the pack); and what each fund
  has moved with, always under "Measured co-movement, not cause." in either
  window and at any width, with r² below each figure and figures under 0.05
  faint. The toggles are links, so they work without JavaScript and each
  view has its own URL.

## Rules the code keeps

- **Numbers come straight from the data pack.** They are formatted in one place,
  `lib/format.ts`: signed, with a true minus sign (U+2212), and missing values
  shown as "n/a". No component builds number text by hand.
- **Rarity is a count of days, not a percentage.** It reads "the most extreme of
  the 2,520 days on record" or "as extreme on 3 of the past 2,520 days (about 1
  in 840)", using the analyst's stored `n_as_extreme`. Tables show the same
  count in a "Days as extreme" column. The count can never claim more days than
  were actually counted.
- **Direction is never shown by colour alone.** Every number has a sign, and
  the sentence says rose or fell. Returns are shown in neutral colours. Blue
  and orange appear only inside charts, where the side of the zero line and the
  printed sign say the same thing.
- **Every chart mark is linear** and starts from a zero line. There are no log
  scales.
- **Cards are addressed by the analyst's stable id** (e.g. `size-brk-b`), never
  by position.
- **A card is named by its `display`** ("SPY and TLT", "PEP"), never by its
  `subject`, which is an id ("SPY|TLT", "PEP:200d"). `cardName()` in
  `lib/describe.ts` falls back to a name made from the id only for older packs.
- **One module knows where briefs come from:** `lib/briefs.ts`.
- **Names hold up out of context.** Each card's "Why" heading and "Show N
  more" control carry visually hidden words naming what they belong to. The
  "Why" heading's visible word is hidden from screen readers, which hear
  "Why: {card title}" whole; a hidden suffix beside it is read with a stray
  space ("Why : …").
- **A table's scroll box is a tab stop only while it overflows**
  (`components/ScrollBox.tsx`), so the keyboard never stops on a box that does
  nothing. Without JavaScript it stays focusable.

## Data

`fixtures/briefs.json` holds five days from the analyst's **synthetic** market:
two unusual, one busy, two quiet. Each row carries the pack's `pack_hash`,
computed once when the file is written, as the analyst does when it saves a
pack. `analyst/tests/test_web_fixtures.py` rebuilds the file and fails if it is
stale. To regenerate it, run this from the repo root:

```bash
analyst/.venv/bin/python web/scripts/make_fixtures.py
```

`fixtures/rendered-briefs.json` holds the written briefs for those same five
days, and `fixtures/rendered-briefs-invalid.json` two briefs that must be
withheld (one with renderer problems, one the validator failed). Both are
byte-for-byte copies of the analyst's files in `analyst/fixtures/`; a unit test
fails when a copy differs. To copy them again:

```bash
npm run fixtures:rendered
```

In fixtures mode only, `MCA_WRITTEN_SAMPLE=render_problems` or
`validator_errors` swaps in the matching invalid brief, so the end-to-end tests
can see a withheld day. Any other value is ignored.

## Modes, and why a live site cannot fall back

One setting picks the mode, and `lib/config.ts` checks it on every request:

| `MCA_DATA_SOURCE` | What the app does |
| --- | --- |
| `fixtures` | Shows the synthetic fixtures, marked "Synthetic data" in the header. Sign-in is off. |
| `supabase` | Reads the live `briefs` table. Every page needs a signed-in reader. |
| unset | Fixtures under `npm run dev`. Under `next start` or a deployment: an error page. |
| anything else | An error page. |

The app fails closed. In each of these cases it shows only a short "This copy of
the app isn't set up" page, with no briefs and no fixtures:

- the setting is missing in production, or misspelt
- `supabase` is chosen without `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`
- Supabase settings are present while the mode is fixtures
- a secret or service-role key is anywhere in the app's environment

The Supabase settings are read on the server at request time and never sent to
the browser. They are deliberately not `NEXT_PUBLIC_` variables.

## Sign-in

- **The code.** `/sign-in` asks for an email address, then for the six-digit
  code Supabase emails to it (`signInWithOtp` with `shouldCreateUser: false`,
  then `verifyOtp`). Sign-in never creates an account. "Sign out" is in the
  header.
- **One gate.** `requireReader()` in `lib/auth.ts` is the only place that
  decides who may read. `lib/briefs.ts` calls it before every live query. It
  checks the access token's signature with `getClaims()` on the server, and
  sends anyone not signed in to `/sign-in?next=<the page they asked for>`.
  `proxy.ts` only refreshes the session cookies; it grants nothing.
- **Google.** "Continue with Google" comes first on `/sign-in`, for invited
  readers, whose accounts are made on their first Google sign-in. It is a
  Server Action (`googleAction`) that asks Supabase for Google's address with
  PKCE: the code verifier goes in this browser's cookies, and
  `/auth/callback` trades the returned code for a session with it, so a code
  is useless in any other browser. The return address is always
  `${SITE_URL}/auth/callback`, built from the server's setting, never from
  the request's Host or forwarded headers. The page to come back to rides in
  a ten-minute httpOnly cookie sent only to the callback, read through
  `safeNext`. Google is on only with `GOOGLE_SIGN_IN=on`, in production or
  on localhost, with `SITE_URL` set; previews have other addresses, not on
  Supabase's list, so they show the email code only. Any failure, a cancel included, comes back
  to `/sign-in` with one fixed line; nothing from the query string is shown.
- **Who may read.** Signed in is not enough. The gate asks the database's
  `my_access()` (migration `20261201001200`) on every request: `owner`,
  `reader` (an invited, confirmed email) or `none`. The owner and invited
  readers read; anyone else, and an account whose check failed, goes to
  `/not-invited`, which says which, shows the account's email and offers
  "Sign out", and nothing else. The invite list lives only in the database.
- **Invited readers read, and only read.** The header marks them "Invited
  reader" and drops "Your calls". The call form shows switched off, without
  its button, under one line: "Making calls is for the app's owner, so the
  form is switched off." The "hide the
  explanation" choice is not offered. `recordCall` refuses anyone but the
  owner before reading or writing, and row level security refuses the insert
  on its own.
- **Guest access.** One shared account the owner makes in Supabase, opened
  with a password the owner hands out. Below the other ways in, `/sign-in`
  has a separate "Guest access" form: one password field, "Enter as guest".
  The address is the server's (`GUEST_EMAIL`), never the form's, so this path
  reaches that account only (`signInWithPassword` in `lib/guest.ts`, through
  `guestAction`). The account is on the invite list, so it reads as an
  invited reader: everything to read, nothing to record. Its address is never
  printed: the header shows a "Guest" badge, and `/not-invited` says guest
  access isn't switched on. Without `GUEST_EMAIL` the block is not drawn, and
  the form, if posted, says guest access is off and calls nothing. A wrong
  password, too many requests and Supabase being down each get one fixed
  line; the reason is logged as code and status, never the password or the
  address. "Sign out" ends this browser's session only, so other guests stay
  signed in.
- **Row level security stays the last line.** The owner and invited readers
  may select from the shared tables (`can_read()`); anyone else reads no rows,
  and anonymous requests read nothing.
- **Nothing reveals whether an address has an account.** An unknown address,
  sign-ups being off, and Supabase's per-address email limit all read like
  success: "If you@example.com has an account, we've emailed it a six-digit
  code." The per-address limit counts here because it only ever fires for
  addresses that have an account.
- **Plain error states:**
  - a wrong or expired code (Supabase does not tell these apart)
  - too many requests or tries from this connection
  - a mistyped address or code
  - Supabase unreachable

  The real reason is logged on the server as an error code and status, never
  the address.

## Going live: the owner's checklist

These steps are the owner's; nothing in the repo does them.

1. **Put the code in the email.** In the Supabase dashboard, open
   Authentication → Emails → Templates. Edit both **Magic Link** and
   **Confirm signup**, replacing each body with:
   ```html
   <h2>Your sign-in code</h2>
   <p>Enter this code to sign in to Market Close Analyst: <strong>{{ .Token }}</strong></p>
   <p>It works once. If you didn't ask for it, ignore this email.</p>
   ```
   Subject: `Your sign-in code`. Without `{{ .Token }}` the email holds only a
   link, which this app does not use.
2. **Check the code settings.** In Authentication → Sign In / Providers →
   Email:
   - **Email** is enabled.
   - **Email OTP Length** is 6.
   - **Email OTP Expiration** is short: 600 seconds (10 minutes) is plenty.
     It cannot exceed 86,400 seconds.
3. **Create your account.** In Authentication → Users, choose Add user →
   Create new user:
   - Enter your email.
   - Tick **Auto Confirm User**.
   - Enter any long random password, then discard it. You will always sign in
     with the code.
4. **Sign-ups, and who may read.** Before migration `20261201001200`, any
   signed-in account could read every brief, so sign-ups had to be off. With
   it applied, an account reads only if it is yours or its confirmed email is
   on `app_viewers`, so Google sign-in can create accounts safely:
   - Apply migration `20261201001200` **before** deploying this version. Until
     then `my_access()` does not exist, every account reads as "couldn't be
     checked", and nobody, you included, gets past `/not-invited`.
   - In Authentication → Sign In / Providers, turn **Allow new users to sign
     up** on, so an invited reader's first Google sign-in makes their account.
     Keep **Allow anonymous sign-ins** off. Email codes still never create
     accounts.
   - Invite a reader in the SQL editor:
     `insert into public.app_viewers (email, note) values (lower(btrim('them@example.com')), 'school group');`
5. **Google.** All of this is in Google Cloud and the Supabase dashboard; the
   Google client secret goes only into Supabase, never into this app.
   1. In Google Cloud → Google Auth Platform, set up the consent screen and
      create an OAuth client of type **Web application**. Under **Authorized
      redirect URIs**, add the callback Supabase shows on its Google provider
      page (`https://<project-ref>.supabase.co/auth/v1/callback`).
   2. While the group is small, leave the app's **Audience** in **Testing** and
      add each reader's Google address as a test user: Google then refuses
      anyone else before Supabase is reached.
   3. In Supabase → Authentication → Sign In / Providers → Google, turn it on
      and paste the client ID and secret.
   4. In Authentication → URL Configuration, set **Site URL** to the
      production address, and add to **Redirect URLs** exactly
      `https://<production address>/auth/callback` and, for development,
      `http://localhost:3000/auth/callback`. Nothing else, and no wildcards:
      previews are not meant to sign in with Google.
6. **Email delivery.** Supabase's built-in mailer:
   - sends only to members of your Supabase organisation
   - sends only a few emails an hour

   Both are fine for one owner. For anyone else, or for more emails, set up
   custom SMTP under Authentication → Emails → SMTP Settings.
7. **Guest access (optional).** For readers you share one password with
   rather than invite one by one:
   1. In Authentication → Users, **Add user** → **Create new user**, with an
      address whose inbox you control and a long password. Tick **Auto
      Confirm User**.
   2. Put that address on the invite list, as for any reader:
      `insert into public.app_viewers (email, note) values (lower(btrim('guest@example.com')), 'guest');`
      Deleting that row switches guests off at once.
   3. In Authentication → Sign In / Providers → Email, keep **Secure email change**
      on. Any guest holds that account's session, so any guest could change
      its password from outside the app: if guests report the password no
      longer works, set a new one in Authentication → Users.
   4. In the same place, keep **Confirm email** on. **Auto Confirm User**
      confirms the guest account only; with the project setting off, anyone
      could sign up with an invited classmate's address and read.
   5. Set `GUEST_EMAIL` (below) to the address. The address is not secret:
      a guest can see it in their own session. Use one you control and don't
      mind guests seeing, and hand out only the password.
8. **Set the deployment's environment.** Set these for the production
   environment, and only these. Never add the secret or service-role key; the
   app refuses to start if one is present.

   | Name | Value |
   | --- | --- |
   | `MCA_DATA_SOURCE` | `supabase` |
   | `SUPABASE_URL` | Project URL, from the dashboard's Connect button or Project Settings → Data API |
   | `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…`, from Project Settings → API Keys |
   | `SITE_URL` | The production address, e.g. `https://example.com`: where Google sign-in returns, and the address the tutor accepts messages from. Without it there is no Google button and no tutor |
   | `GOOGLE_SIGN_IN` | Optional: `on` shows "Continue with Google". Set it only once step 5 is done. Anything else, or nothing, means no Google button, and its sign-in and callback are off |
   | `GUEST_EMAIL` | Optional: the shared guest account's address (step 7). Without it there is no guest sign-in. Never the password |

   Preview deployments without these settings show the setup page, not data.
   With them, previews still show no Google button (`VERCEL_ENV` is not
   `production`). For `next dev`, `SITE_URL=http://localhost:3000`, and
   `GOOGLE_SIGN_IN=on` to try Google.
9. **Check that the live read works.** Do these in order:
   1. Open the site. Any page should go to **Sign in**.
   2. Enter your email. The page says a code is on its way, and the email
      arrives with six digits.
   3. Enter the code. You land on the page you first asked for. The header
      says "Signed in as …" and there is no "Synthetic data" note.
   4. Count the rows in **Trading days**. The number should equal the result
      of `select count(*) from briefs;` in the SQL editor (the list shows the
      newest 250 at most).
   5. Open a day. It should show its cards.
   6. Choose **Sign out**. Opening `/days` should go back to **Sign in**.
   7. Try an address with no account. The page reads the same as for yours,
      and no email is sent.
   8. With an invited reader's Google account, choose **Continue with
      Google**. The header says "Invited reader", there is no "Your calls",
      and a card's call form is switched off with the line above it.
   9. With a Google account that isn't invited, you land on "This account
      isn't invited", with no data, and **Sign out and use another account**
      works.
   10. With `GUEST_EMAIL` set, sign out and use **Enter as guest** with the
       guest password. The header shows "Guest" and no address, there is no
       "Your calls", and a card's call form is switched off.

## Tests

```bash
npm test
```

```bash
npm run e2e
```

- `npm test` runs the unit and component tests:
  - the formatter: sign, minus sign, n/a, and the top-of-scale and 100%
    boundary cases
  - the chart scales and the card sentences
  - the evidence and context sections, including events, which the synthetic
    data lacks
  - the Phase 2 explanation states
  - the written brief:
    - that the fixture copy matches the analyst's and joins by card id
    - the segment renderer, and that values are shown as given
    - citations numbered from 1, including 0 and out-of-range values
    - each basis
    - every reason a brief is withheld, the two invalid samples, and a pack
      hash that differs or is missing
    - that a card prints its `display`, never its subject id
  - sign-in:
    - every configuration case
    - the gate, with the Supabase client mocked, for owner, invited reader,
      not invited and a failed access check
    - Google: the return address (production and localhost only, never from
      the request), the action, the callback and its fixed failure line
    - every form state and error message
    - the field markup
    - that no file in `web/` reads a secret key
- `npm test` also covers the boards: which board shows (a redone pack's never
  does), the strips' exact labels, a pending trigger never scored, a revised
  claim's older versions, last-five links only to days with a brief, the
  industries toggles, sort order (missing values last) and wording, and both
  reads failing closed for a missing table, a refused read or a throw.
- `npm run e2e` runs the end-to-end tests: every fixture day renders, the quiet
  wording appears on quiet days, and the card evidence and small-sample warning
  show where the data has them. The tiles open their panels by click, keyboard
  and URL, with and without JavaScript; Escape returns focus to the tile. With
  every card and reference panel open in turn, nothing scrolls sideways at
  320px, and axe (WCAG 2.2 A and AA) passes at 320px, on desktop
  and in dark mode.

  For the written brief, they check:
  - a day's headline, and each card's own words and basis
  - the 2023-12-19 citation, its link and accessible name, and its source
    marked synthetic
  - the 2024-07-16 inferred cause, and the 2024-10-11 watch-next line with its
    value
  - that no card heading prints a subject id
  - that every written brief fits at 360px
  - on two more servers of the same build (ports 3103 and 3104,
    `MCA_WRITTEN_SAMPLE`), each invalid brief: the day reads "Statistics only"
    with the withheld notice first, none of the prose, every card saying its
    explanation was held back, and no reason on the page

  For the frame (`frame.spec.ts`): `/` is the newest day itself with Latest day
  marked, and the same day by its date is under Days; at `/` a card and a
  reference panel open and close on `/` and the earlier day is linked by date; each page marks itself in the nav; the header is one row on a
  desktop and the tab bar sits at the foot of a phone without covering the
  page's last line; nav links are 44px; an open card hides the tab bar; with
  the font held back 600ms, no page moves more than 0.05 (layout shift); and
  axe passes on the days, a day, Principles and Industries.

  For the day list's rows (`days-list.spec.ts`): SPY's signed move on every
  row, and the rarity badge only on the rare days.

  For "Your call" on the synthetic copy (`calls.spec.ts`): the form shows,
  switched off, above the explanation, and folded away on a day that is over;
  a pair card offers only a call against
  the other fund; hiding the explanation hides the cause lines and the day's
  cause until "Show it", for that card only.

  For "Why do you think it moved?" (`name-cause.spec.ts`): the words are shown
  back under the cause as typed, on that card only, with what is typed before
  the page's code runs; a marked word is in no request, address or store, and a
  reload forgets it. The next reader on the same tab finds nothing of it
  (`sign-in.spec.ts`).

  For a stock's other days (`other-days.spec.ts`, `search.spec.ts`): they wait
  with the answer, and the card each leads to is still closed.

  For the fund-index check, one fixture day per state (`benchmark.spec.ts`):
  - a gap today is a compact notice above the cards
  - a gap on an earlier day only is one dated line, its detail in a closed
    disclosure that opens from the keyboard
  - an unchecked day says so in one quiet line
  - on an ok day no notice shows

  The same build also runs in live mode against `tests/e2e/mock-supabase.mjs`,
  a stand-in for the few Supabase endpoints the app calls. There the tests
  check that:
  - every page asks for sign-in
  - the code flow and every error state work
  - an unknown address reads like a known one
  - the live day list and a day render once signed in, a day with no written
    brief, exactly as before; the list shows SPY's move
  - sign-out works
  - Google sign-in (`google-live.spec.ts`), where the mock's
    `/auth/v1/authorize` stands in for Google's account chooser and checks
    the return address and the PKCE challenge:
    - "Continue with Google" comes first, and Enter in the email field still
      asks for a code
    - an invited reader comes back to the card they asked for, marked
      "Invited reader", with no "Your calls" and the call form switched off
    - an account that isn't invited lands on `/not-invited` from every page,
      sees no data, and signs out; a failed access check says so instead
    - the owner keeps calls; a cancel shows the fixed line only
    - a code replayed in another browser, with no verifier, signs nobody in
  - a call is checked, recorded and listed under "Your calls", with the
    running record per horizon and moves in percentage points; recording one
    reveals that card's explanation and the day's; a refusal from row level
    security is shown plainly (`calls-live.spec.ts`)
  - The day's events: the band above the flags with its nav link, an event opened
    by keyboard at its own URL with Escape returning focus, a pending and a
    withheld event, and a day with none (`events-live.spec.ts`, on the mock's
    2024-12-03, which serves the analyst's `fixtures/event-explainers.json`);
    at the front door, sign-in comes back to `/?event=…` and the event closes
    back to `/`
  - brief-draft/5: the band and the CPI, claims, FOMC and ADI panels with the
    writer's words and what code accepted, and the guard's day
    (`brief-v5.spec.ts`, on ports 3105 and 3106, which serve
    `fixtures/rendered-briefs-v5.json` through `MCA_WRITTEN_SAMPLE=v5_ordinary`
    or `v5_guard`)
  - a live server with a missing setting shows only the setup page
