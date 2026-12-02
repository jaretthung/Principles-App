# Earnings backfill: older company results, labelled by source

`mca earnbackfill` adds company results older than the nightly Finnhub rows to `calendar_events`. The code is in
`src/mca/data/earnhist.py` (the source's parser) and `src/mca/earnbackfill.py` (which names to ask, what to add,
what to skip). No schema change: `calendar_events` already has `source` and `source_url`.

## Why

Finnhub's earnings calendar is the nightly source. Its free tier serves "1 month of historical earnings and new
updates" (https://finnhub.io/docs/api/earnings-calendar, read 2026-12-01), so stored results start in late
2026. Past cases older than that show earnings as not known.

## Sources (read 2026-12-01)

| source | what it gives | depth | limits and terms | key |
|---|---|---|---|---|
| Alpha Vantage `EARNINGS` (https://www.alphavantage.co/documentation/, "Earnings History") | per quarter: `fiscalDateEnding`, `reportedDate`, `reportedEPS`, `estimatedEPS`, `surprise`, `reportTime` (`pre-market` / `post-market`) | whole history in one call; the IBM demo goes back to 1996, with estimate and timing every year | free key: "25 API requests per day" (https://www.alphavantage.co/support/); licence "for personal, non-commercial use" (https://www.alphavantage.co/terms_of_service/) | new: `ALPHAVANTAGE_API_KEY` (owner's step) |
| Finnhub `/stock/earnings` (https://finnhub.io/docs/api/company-earnings) | actual, estimate, period; no report date, no timing | free tier "Last 4 quarters" | personal use only; no redistribution of "data or derived results" (https://finnhub.io/terms-of-service) | existing |
| SEC EDGAR (data.sec.gov) | actuals only (GAAP), filing dates | not verified: sec.gov refuses automated access without a declared User-Agent, even for its doc pages | US government data | none, but needs a contact User-Agent (`SEC_USER_AGENT`, owner's step); not built |

Finnhub says its calendar EPS is "non-GAAP, which means they are adjusted to exclude some one-time or unusual
items". Alpha Vantage does not say which basis it uses.

## Rules

1. Tracked names only: the universe's stocks (`instruments.in_universe` and `asset_class = 'stock'`).
2. One source per row, named in `source` (`alphavantage`). Beat or miss comes only from a row's own actual and
   estimate (`stats/earnings.direction`). An actual is never compared with another provider's estimate: providers
   differ on adjusted against GAAP EPS.
3. A row with no estimate is shown as the reported figure, with no beat or miss.
4. The date is the release date (`reportedDate`), not a filing date, so a past case's reaction day is right.
   `reportTime` becomes `bmo` / `amc`; anything else is left empty.
5. The quarter is named by its fiscal end date ("TXN earnings (quarter ended 2019-12-31)"). Alpha Vantage gives
   no fiscal quarter number, so none is invented.
6. Never touch a stored row. A fetched report within 5 days of any stored `EARNINGS:<ticker>` row (any source)
   is skipped. Writing is `INSERT ... ON CONFLICT DO NOTHING`.
7. Dry run by default. Up to `--limit` calls (25) a run. The names asked are those with no stored Alpha Vantage
   row, in ticker order, starting at a point that moves one name each day, so nothing is remembered between
   runs, every pending name is first in line at least once every N days (N pending names) even when runs stop
   early, and a name that fails or returns nothing is not first again the next night. Calls are 1.2 s apart.
8. Alpha Vantage's `Note` or `Information` answer is about the key (the daily limit): no further call that run.
   Its `Error Message` answer is about the symbol: that name is reported under `errors` and the run goes on.
   Alpha Vantage's documentation does not say how class-share tickers are written. The universe has one,
   `BRK-B`; it is asked as stored, and if it fails it is reported, not retried each night.
9. Only reports at least 35 days old are kept (`--asof` defaults to today minus 35 days, ET). Finnhub's free
   calendar covers about the last month, so the two sources never offer the same recent report.
10. No report dated on or before the session after the name's first stored price date (`store.listing_cut`).
    Alpha Vantage returns a row dated on the listing day, which is not an earnings release. Three were stored
    before this rule (ARM 2023-09-14, PLTR 2020-09-30, REAL 2019-06-28). They stay stored, and every reader
    leaves them out: both `load_panel` (through `build_panel`) and `stored_events` go through
    `store.without_listing_rows`. A run counts such rows per name under `listing_day_rows`, not as reports, and
    never writes them, in a dry run and a write alike. The rule is skipped for a name whose first stored price is
    the first date in the stored history, because there the history does not show when it listed. Every run
    prints, and keeps under `listing_cut` in `reports/earnbackfill.json`, the tracked names the rule applies to,
    with the date through which their reports are left out, and under each name the stored rows the rule hides
    (`listing_hidden`). Expected: ARM 2023-09-14, PLTR 2020-09-30 and REAL 2019-06-28, one each, and none for any
    other name; a name with more had its prices start late for another reason (a gap, or a spin-off the provider
    reports quarters for before its listing), and is looked at before more names are loaded. `--limit 0` makes no
    call and shows only these lists.

## Needed from the build session (files this change does not edit)

### (a) `Store.insert_events_if_absent(df)` and `Store.stored_events()`, in `store.py`

`--write` refuses to run without `insert_events_if_absent`. Without `stored_events`, the command falls back to
`load_panel().events`, which works but loads every price.

```python
# PgStore
def insert_events_if_absent(self, df: pd.DataFrame) -> int:
    """New calendar rows only: a row whose (event_key, date) is stored is left exactly as it is."""
    x = df.copy()
    for c in EVENT_COLS:
        if c not in x.columns:
            x[c] = None
    x["date"] = pd.to_datetime(x["date"]).dt.date
    x = x.astype(object).where(x.notna(), None)
    return self._copy_upsert("calendar_events", EVENT_COLS, self._rows(x, EVENT_COLS), ["event_key", "date"],
                             update=[])          # no columns to update -> "on conflict ... do nothing"

def stored_events(self) -> pd.DataFrame:
    return self._frame(f"select id, {', '.join(EVENT_COLS)} from calendar_events where event_key like 'EARNINGS:%%'")
```

`_copy_upsert` already writes `do nothing` when no columns are left to update. CacheStore needs the same two
methods (append only the rows whose `(event_key, date)` is absent).

Tests wanted:
- a stored Finnhub row and an incoming Alpha Vantage row with the same `(event_key, date)`: afterwards the
  stored row is unchanged in every column (`source`, `name`, `actual`, `expected`, `time_et`);
- a new `(event_key, date)` is inserted with its `source`;
- the number returned counts the rows sent.

### (b) `upsert_events` must not mix providers in one row

Today a later Finnhub fetch for a stored `(event_key, date)` overwrites `name`, `source` and `source_url`, and
keeps the stored `actual` / `expected` where Finnhub has none (`keep_existing`). On a backfilled row (for example
a bootstrap that asks Finnhub for 730 days), that gives Finnhub's name and source with Alpha Vantage's
estimate. Rule: when the stored row's `source` differs from the incoming row's, leave the stored row untouched.
One way: add `where calendar_events.source = excluded.source` to the `on conflict ... do update`.

Tests wanted: a stored `alphavantage` row, then `upsert_events` with a `finnhub` row for the same key and date:
the row is unchanged. A stored `finnhub` row, then a `finnhub` row with a new actual: updated as today.

### (c) Readers name the row's source, not always Finnhub

`stats/past_cases._eps` and `explainers._earnings` use `stats/earnings.SOURCE`, `ESTIMATE_NOTE` and `EPS_NOTE`,
which name Finnhub for every row. Proposed in `stats/earnings.py` (Finnhub's entry unchanged):

```python
SOURCES = {
    "finnhub": {"label": "Finnhub earnings calendar", "url": "https://finnhub.io/docs/api/earnings-calendar",
                "estimate_note": "Finnhub's EPS estimate", "eps_note": EPS_NOTE},
    "alphavantage": {"label": "Alpha Vantage earnings history",
                     "url": "https://www.alphavantage.co/documentation/#earnings",
                     "estimate_note": "Alpha Vantage's EPS estimate",
                     "eps_note": "EPS as Alpha Vantage reports it; it does not say whether it is adjusted or GAAP."},
}

def source_info(source) -> dict:
    """How to label a stored earnings row. Unknown sources are named as stored, with no claims about basis."""
    return SOURCES.get(str(source), {"label": str(source), "url": None,
                                     "estimate_note": f"the estimate from {source}", "eps_note": None})
```

`LABELS` ("beat Finnhub's estimate") becomes per source too, e.g. `f"beat {estimate_note}"`. Both readers then
take `source_info(row["source"])`.

Tests wanted: an `alphavantage` row in a past case is labelled Alpha Vantage with its URL; a `finnhub` row is
labelled exactly as today; a row with no estimate has no direction and says so.

Separately: `EPS_NOTE` says "Finnhub does not say whether it is adjusted or GAAP". Finnhub's calendar docs now
say non-GAAP (quoted above).

### (d) Workflow

A `manual.yml` option `earnbackfill` (args e.g. `--limit 25` for a dry run, `--limit 25 --write`) and the
`ALPHAVANTAGE_API_KEY` secret passed to it. `keycheck.py` could list the new key too.

## Checking Alpha Vantage before writing (`--compare`, read-only)

Rows are insert-only and never rewritten, and a wrong before-open / after-close label would tie a past case to
the wrong session. `mca earnbackfill --compare --limit N` fetches as of today (names with stored Finnhub rows
first), writes nothing, and reports in `reports/earnbackfill_compare.json`:

- `finnhub`: for each Alpha Vantage report within 5 days of a stored Finnhub row for the same name, agreement
  per field (date, `time_et`, actual EPS, estimate; EPS equal to the half cent), and every differing row.
- `prices`: over the whole fetched history, per name and decade (and per decade overall), the share of reports
  where the session the stated timing implies (before the open: the report date; after the close: the next
  session) moves more, net of SPY, than the session before it (`implied_wins`), and the same share with the
  timing flipped (`flipped_wins`). Real timings: `implied_wins` well above `flipped_wins`. Timings filled in by
  default: the two about equal. Reports with no timing or no prices are counted (`untimed`, `no_prices`). A
  report dated on a day with no session (a weekend, a holiday) points both timings at the same pair of sessions,
  so it is counted per decade as `non_session` and left out of both shares.

`--timing-from YYYY` (with or without `--write`) keeps every report's date, EPS and estimate but leaves the time
not known for reports before that year, for when the check supports timing only from some year on.
`--compare` cannot be combined with `--write`.

## Which timings are stored (`earncheck.timing_rule`, every non-compare run)

The check above, run on 12 names on 2026-12-01 (1,191 reports), found stated timings that pick the session
that moved in about 80% of reports from 2000 on (flipped: about 45-50%), and no signal in the 1990s. Two
name-decades after 2000 showed no gap. So every run, dry or --write, decides per name and decade, from all that
name's fetched reports and the stored prices, and keeps a report's date, EPS and estimate either way:

- before `--timing-from YYYY` (planned: 2000): time not known;
- no price history for the name: time not known;
- fewer than 10 reports that prices can judge in the decade: time not known;
- implied_wins minus flipped_wins under 0.15: time not known;
- implied_wins under 0.6 (the implied session is not usually the one that moved, e.g. TSM in the 2020s,
  which reports outside US hours: 0.50 vs 0.286): time not known;
- otherwise the time is kept.

The run prints, per name, each decade's decision and reason, and `reports/earnbackfill.json` holds them under
`timing`, so they can be read in a dry run before anything is written. No extra provider call is made.

A caution for later studies: timings are kept because the price reaction on the implied session was larger,
which is the same reaction an earnings-reaction study would measure, so any backtest run on the kept timings
is mildly biased toward finding that the reported timing picks the move.

`--names A,B,...` fetches exactly those tracked names (in that order, up to `--limit`) instead of the daily
rotation, so a `--write` can cover the same names a dry run was read for. A dry run stores nothing, so it
does not move the rotation: the next day starts one name later in the same pending list.
