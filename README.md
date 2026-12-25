# Market Close Analyst

Every trading day after the close, this measures what moved, flags what was
statistically unusual, finds the past days that looked most similar, and
(from Phase 2) asks Claude to explain it and you to learn from it.

This repository holds **Phase 0 (foundations) and Phase 1 (the statistics
engine)**. Code does the arithmetic. Nothing here calls a language model.

```
analyst/                 Python: data job, statistics engine, tests
  src/mca/data/          one client per source (EODHD, FRED, Treasury, Finnhub, GDELT, S&P 500 list, Fed calendar, Stooq)
  src/mca/stats/         robust z and percentile, the nine checks, flags, sector split, co-movement, events, analogs, history test
  src/mca/pipeline.py    one trading day, start to finish -> the data pack
  src/mca/report.py      the Phase 1 output: a plain-text report built only from the data pack
supabase/migrations/     the database schema, with row level security
.github/workflows/       CI, the 6:15 pm ET daily job, manual tasks
```

## Try it without any keys

```bash
cd analyst && uv venv && uv pip install -e ".[dev]"
```

```bash
.venv/bin/mca demo
```

The demo runs on a **synthetic** market with planted shocks: a chip-stock
crash, stocks and bonds falling together, a volume spike. It shows what a
report looks like. Nothing learned from it applies to real markets.

```bash
.venv/bin/python -m pytest -q
```

Set `MCA_TEST_DATABASE_URL` to a scratch Postgres server to include the schema
and row-level-security tests (CI does this automatically).

## Set it up for real

1. **Keys.** EODHD (your EOD + Intraday plan), a free FRED key, a free Finnhub key,
   and a free Tiingo key (verify's second source for single stocks and ETFs).
2. **Database.** Create a Supabase project. Copy the *Session pooler*
   connection string (GitHub's runners cannot reach the direct, IPv6-only one).
   Its role must own the tables or bypass row level security (Supabase's
   `postgres` role does): the spending guards read the month's spend from
   `briefs`, `case_studies`, `episodes` and `analogies`, and refuse to spend
   (code writes the brief, "the month's spend could not be read") when a grant
   is missing or row level security applies, even where a policy would show
   every row.
3. **GitHub secrets.** Add `EODHD_API_KEY`, `FRED_API_KEY`, `FINNHUB_API_KEY`,
   `TIINGO_API_KEY` and `DATABASE_URL` under Settings > Secrets and variables > Actions.
4. **Create the tables.** Actions > Manual tasks > `db-init`, on the new,
   empty database only. (Or paste `supabase/migrations/*.sql` into the
   Supabase SQL editor.) Nobody runs `db-init` against the live database
   after that: it applies every file in `supabase/migrations`, including ones
   the owner has not applied yet. It refuses a database that holds rows in
   `instruments` unless `--force --database <name>` names that database.
   Later migrations are applied by hand, one at a time.
5. **Load history.** Manual tasks > `bootstrap`. About 600 EODHD calls,
   well inside the 100,000 a day limit.
6. **Phase 0 gate.** Manual tasks > `verify`. This compares five tickers'
   daily returns with a second price vendor (Tiingo, else Stooq), and SPY with
   the S&P 500 rebuilt from its members. It fails only when two vendors
   disagree about the same instrument. A fund parting from its index while the
   vendors agree (SPY on the 2026 Russell reconstitution day) is listed as a
   market event, not a data error. Also eyeball a few against a public chart.
7. **Phase 1 gate.** Manual tasks > `replay`. This replays March 16, 2020,
   August 5, 2024 and April 4, 2025, which should come out *unusual*, plus five
   calm recent days, which should come out *quiet*. The reports are attached to
   the run.
8. The **Daily close** workflow then runs every weekday at 6:15 pm ET.

## How a flag is decided

A move is flagged only when two measures agree:

- **Robust z-score** of at least 3. This is today minus the median of the
  past year, divided by 1.4826 × the median absolute deviation, so one crash
  cannot stretch the ruler.
- **Ten-year percentile** of at least 99%. This is counted straight from
  history, because real returns have fatter tails than the bell curve.

Every test, flagged or not, is counted. The report prints
*flags vs expected by chance* (tests × 1%) and groups flags on instruments
that usually move together into one card. Every function scores a day using
only data from before it, and a test proves it: changing future prices leaves
past results unchanged.

## Storage budget (Supabase free tier: 500 MB)

The universe (~106 instruments) keeps 30 years of history. The other S&P 500
members keep 11 years, which is what the ten-year percentile for the movers list
needs. That is roughly 2.2 million price rows, about 300 MB with indexes. The
relationships table stores only tracked pairs (~300 rows a day). Unremarkable
check results are stored without their detail.

## Where this differs from the plan

- **20 tables, not 19.** Intraday bars have their own `prices_intraday` table
  instead of sharing `prices_daily`.
- **Consensus forecasts** are not in any feed, so the data-surprise check runs
  only where `calendar_events.expected` is filled. Phase 2 fills it from cited
  news coverage.
- **Lead-lag** is next-day only from daily bars. "Does TSM's morning tell you
  anything about SOXX by the close?" needs intraday history, which builds up
  from flagged days onward. The list uses a multiple-comparison bar, so the
  ~1,500 pairs tried do not produce ~75 chance hits.
- **FOMC dates** are parsed from the Fed's calendar page. If its layout
  changes, the job warns and carries on.
- **Similar story** analogs (the episode library) are Phase 2, since they are
  Claude's job.
- **Ex-dividend days without the split and dividend list.** If EODHD's
  list of the day's splits and dividends fails on all three schedule
  entries, the saved day says so (incomplete, with the reason), and a name
  that went ex-dividend that day carries the dividend drop in its return.
  There is no per-ticker dividend detector to catch it.
- **A 30-minute reaction is kept across recomputes** only while the event's
  timing label (before the open, during the session, after the close) is
  unchanged, since that fixes the reacting session. Known gap: an event
  during the session whose time is revised to another time in the same
  session keeps its label, so the old value (measured from the old time) is
  kept; `event_reactions` stores no event time to tell the two apart.

## The owner's chat and quiz

The page's tutor (migration 20261210001700, applied by the owner) is the
owner's alone: readers, guests and anon see none of it. The browser writes
through the migration's functions, which refuse any other caller.

- **Limits.** At most $0.50 per request, $2.00 per New York day and $20.00
  per UTC month, all inside the shared $90 monthly guard, which
  `chat_reserve` counts across every writer (the nightly brief, research,
  the morning edition and chat). The numbers live in `chat_constants()`,
  `analyst/src/mca/brief/cost.py` and `web/fixtures/prices.json`; tests hold
  the three equal. A refusal names the cap and when it resets. The nightly's
  guard in Python counts chat and morning spend too (`month_spend_parts` in
  `analyst/src/mca/store.py`), and a test holds it equal to
  `month_spend_usd()`.
- **The settle contract.** Before every model request the route reserves
  the request's upper bound (input tokens × 1.25 × the input price, plus
  max_tokens × the output price) with `chat_reserve`. A larger estimate is
  refused, never clamped. It calls `chat_settle` in only two cases:
  - at message_stop, with the final usage;
  - with `p_opened = false` when no stream opened, which releases the
    reservation at $0.

  A stream that opened and never finished gets no call. Its reservation
  stays open at its estimate, because it may have been billed. Stopping on
  the page never aborts the upstream request.
- **What a memory proves.** A view or profile memory must be a span of the
  owner's own typed words (normalised: curly quotes straight, runs of
  whitespace one space, ends trimmed). That proves the words are the
  owner's, not that they mean what the memory says: "rates will rise" is a
  span of "I don't think rates will rise". So the page shows each new
  memory with an Undo that retires it. A lesson is copied from a grade the
  figure check passed and that holds no link, domain or markup. A grade
  whose lesson fails that check is still stored, without the lesson.
- **A grade.** Five marks, each 0 to 2, and each mark's reason of at most
  140 characters, under the lesson's check. A reason that fails it is
  dropped, never the grade. An item with no stored cause to mark against (a
  day with none stored, and every view) is asked reasoning-only. Its grade
  stores mechanism and direction as null, meaning "not graded", never 0.
- **Archived threads.** An archived thread takes no new message and no new
  request. Archiving is one-way. A quiz's thread is archived only once its
  quiz is skipped or graded, and a quiz can always be skipped.
- **Letters and digits, whatever the locale.** The span check's word
  boundaries and the lesson check use the ICU collation `und-x-icu`, not the
  database's LC_CTYPE: a letter or digit is Unicode category L* or Nd, so 'é'
  is one and '½' is not. Before applying, run
  `select 'é' collate "und-x-icu" ~ '[[:alnum:]]';` (it must say true) and,
  for the record, `select datctype from pg_database where datname =
  current_database();`. Without ICU the migration fails as it is applied.
- **Deleting by hand** (as the table owner; nothing here is deleted from the
  browser):
  - A thread: `delete from chat_threads where id = ...`. Its messages go
    with it. Memories taken from them stay, with their source set to null.
  - A quiz: delete its rows in order. First any lesson memory kept from its
    grade, then the grade, then the answer, then the item. Only then can its
    thread be deleted.
  - Memories: newest first, since a memory that another supersedes cannot go
    before its successor.
  - `chat_usage` rows are never deleted.
- **Closing a reservation left open** (a request died mid-stream): it counts
  at its estimate until closed. Insert one row naming it, with `user_id` and
  the reservation's `id`. Make it 'settled' with what the provider's console
  shows was billed (with model, the four token counts and round), or
  'released' at cost 0 only when nothing was billed. Never update or delete
  a row. During an API incident, held requests add up: four held 5xx
  requests use $1.82 of the $2.00 day, and the owner can close them by hand.
- **Known limit (guard-lock).** Chat reservations serialise on one advisory
  lock, but the nightly and morning jobs check the guard in Python without
  it. A chat reservation and a job's reservation in the same moment can pass
  the $90 guard by at most one chat estimate ($0.50) plus one high estimate
  of the other run ($6.00 nightly, $1.50 morning). A later unit makes the
  jobs take the lock too.

## The morning briefing

`mca morning --date D` is a dry run: it writes the two request bodies, the
cost estimate and the plan to `reports/`, and sends and saves nothing.
`--send` writes and saves the date's edition. It runs only with
`MCA_WRITER_SEND=1` set, and needs migration 20261209001600 applied.

Both kinds of run print one line, `morning facts: ` and JSON, for a reader
who cannot open the run's artifact; a paid run prints it before it reserves
anything. It holds the close the edition rests on (`basis_date`, and `note`
when a later close is not saved), the holiday's name, the agenda's day, the
month's spend, the stored edition, the date's lock (`free`, `open` or
`settled`), the leads as counts, and each request's size, sha256 and
code-written instructions. A feed's text is never printed, and nothing the
morning run prints from a model, a page or the database can start a GitHub
workflow command or a new line (`analyst/src/mca/morning/runlog.py`).

- **Switches.** `MCA_MORNING=off` writes a free edition by code. The writer
  switch `MCA_WRITER` must be `on` for the model to write.
- **The month's spend.** A run that cannot read it stops and fails: nothing
  is reserved, written or sent.
- **One paid edition a date.** The reservation row in `morning_usage` is the
  lock. `--force` lets a run replace a stored model edition, but it does not
  lift the lock: once a paid run for the date has settled, replacing its
  edition also needs `--second-paid` with `MCA_SECOND_PAID=1` set. A
  withheld edition is never replaced by a run, even one that was already
  running when the edition was withheld.
- **Hiding a wrong edition.** `mca morning --withhold DATE` (Manual tasks:
  `morning` with those arguments, the send box off) sets the stored edition
  to withheld: the page stops showing it on its next load, nothing is
  deleted, and no model is called. It fails when the date has no edition.
  **The edition is hidden only when the run is green and prints the row read
  back as `status withheld`.** Manual tasks waits while a Daily close runs,
  and a waiting run can be replaced by a newer one without a word. The owner
  can do the same at once with the statement at the top of migration
  20261209001600. Only the owner shows an edition again, with
  `update morning_briefs set status = 'ok', render = jsonb_set(render,
  '{status}', '"ok"') where date = '...';`.
- **How a run closes its reservation.** *Released* ($0, frees the date for a
  retry) only when no call's stream opened: the client could not be made, or
  the API refused the request before it streamed. *Settled* at the recorded
  spend (even $0, which still holds the date) when every call that opened
  returned its final message, whether the run then printed the model's
  edition, fell to code's, or kept a stored edition. *Left open* when any
  call opened a stream and never finished, even if earlier calls were
  recorded: it may have been billed for an amount the run cannot know. The
  run then saves code's edition (unless a model or withheld edition is
  stored), and fails with one line saying the reservation is open.
- **The stop.** After an edition that went wrong, no run pays for another, on
  any date, until a person has looked (`analyst/src/mca/morning/stop.py`).
  What stops: too few pages read; over half of the last draft's sentences
  gone from the page; a run that paid and still ended in code's edition; a
  reservation still open; and a withheld model edition. `--force` and
  `--second-paid` do not pass a stop. Meanwhile code writes the edition, free,
  with reason `morning_off`; the usage entry's `error` names the stops, and is
  empty when the switch itself is off. A dry run prints a line that begins
  `stopped:`.
- **Clearing a stop.** Someone reads the edition that stopped, and the owner
  says yes. Then `mca morning --clear-stop DATE` adds one free row that names
  what it clears, and prints it. It clears only what stands at that moment,
  and it refuses while a reservation of that date is open. An edition that is
  shown again and then withheld again, unchanged, stays cleared.
- **Closing a reservation a run left open** (it died mid-call): insert one
  `morning_usage` row naming it, with the same date and gen. Make it
  'settled' with what the provider's console shows was billed:
  `insert into morning_usage (date, kind, gen, reservation, cost_usd, entry)
  select date, 'settled', gen, id, BILLED, '{"run": "morning", "stop":
  ["died"]}' from morning_usage where id = 'RESERVATION';`. The stop then
  stands until it is cleared. Make it 'released' (cost 0) only when nothing
  was billed: that frees the date and ends the stop. Never update or delete a
  row. Until it is closed, no date gets a paid edition.

**Where an edition's facts come from.** The searches give addresses, not
text a program can read, so between the searches and the writing code reads
up to eight of the pages they found, one small call each
(`analyst/src/mca/morning/read.py`). Everything after that rests on the pages'
own words:

- The writer is shown up to about 4,000 characters of each page and may tell
  only what they say. A page's text is marked as data; nothing in it is an
  instruction.
- A figure or a quotation must stand in a cited page, the figure beside what
  the sentence is about. Code cuts the few parts of the page nearest to each
  sentence, with the sentences around them, and the independent check reads
  those (`analyst/src/mca/morning/passages.py`). A sentence with no such part
  is removed.
- The copy a page call returns can be an old one. A copy fetched before the
  last close, or at an unknown time, is background: it supports no news, no
  figure and no headline.
- When no page with running text can be read, the run stops before the write
  call, code writes the edition, and the usage entry's `error` says why.
- The run's last line gives the pages found, tried, read and readable.
  `too_few yes` means under three readable pages, or under half of those
  tried: it stops the next paid edition (above). The line also counts
  the gists (the line under each source): asked of the independent check,
  and not printed. A gist that is not printed changes nothing else.
- A paid run prints `morning run ...` lines with its counts: queries and pages
  found (each once), pages tried, read and readable, why others were not, a
  draft's problems by rule, and for each sentence its passages and the check's answer. No address,
  title or page text is printed or stored with them.
- **What this cannot see:** whether a page is right. A page that states
  something false supports a false sentence.

**The probe.** `mca morning --probe --date D` writes no edition. It shows, as
counts and shapes only, what the research call gives back and how many of the
pages it finds can be read through the API's web fetch tool: never an
address, a title, a query, a note or a page's words. By itself it is free:
the checks and the cost estimate. With `MCA_WRITER_SEND=1` (the manual run's
send box) it is paid: two searches and up to eight pages, at most $0.25 by
its high estimate. `D` is a day with no trading, because the cost is booked in
`morning_usage` under it and takes that date's one paid edition. Both switches
hold it, `--send` does not go with it, and an open reservation is closed as
above.

- Before a page is read, by an edition or the probe, the runner asks its
  address what it serves (HEAD, or one GET whose body is never read when a
  site does not support HEAD), and only HTML and plain text are read. A site's
  refusal is respected.
- Not in the high estimate: a site that says HTML to the runner and serves
  the tool a PDF, which could cost up to $0.50. Reading stops after such a
  page (`analyst/src/mca/morning/pages.py`).

## Next: Phase 2

Claude writes the cards from the data pack (`briefs.data_pack`) using web
search, a validator checks every number against it, the timing test runs on
the stored intraday bars, and the reading view is built in Next.js.
