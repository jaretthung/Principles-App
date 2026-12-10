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

## Next: Phase 2

Claude writes the cards from the data pack (`briefs.data_pack`) using web
search, a validator checks every number against it, the timing test runs on
the stored intraday bars, and the reading view is built in Next.js.
