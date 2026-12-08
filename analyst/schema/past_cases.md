# `past_cases` and `chart` in the data pack (for the web page)

Code-only, no model: `analyst/src/mca/stats/past_cases.py`. Every card about one stored instrument (a card
with a `ticker`) carries both. Pair and market cards carry neither. The writer strips both before any model
call (`writer.model_view`).

**These are single past cases, not a rate or a forecast.** Show the case's `label` with it. The cause of a
past case is researched later, once, with hindsight. Until then `cause` is null, and the page shows
`cause_status` ("not researched yet") while still showing the price window and the outcome.

## `cards[i].chart`

| field | meaning |
|---|---|
| `dates` | about 504 sessions (two years) of dates, oldest first, ending on the pack's day |
| `closes` | adjusted closes on those dates, 4 significant figures |
| `markers` | dates of the card's **own** past cases (relation `own`) that fall on the chart, to mark on the line; an older case has no marker |
| `history` | the instrument's whole stored history up to the pack's day, **weekly** (each week's last adjusted close): `freq` ("weekly"), `units`, `dates`, `closes`, and `markers`, one per earlier day the instrument itself moved at least about as far in the same direction (the similar-move rule; every such day, not only the cases shown). A marker is `{date, point, z, case}`: `point` is the week's date on the line (the marker sits there), `z` the move in usual daily swings, `case` the past case's id `TICKER:YYYY-MM-DD` (the `case_studies` key) when it is one of the cases shown, else null. Click a marker with a `case` to open that case; one without a case has no research. About 19 bytes a week: 25 years is about 24 KB a card, at most 8 cards |

`closes`, every window's `pct` and `swings`, and `outcome` all come from the same series: the stored adjusted
close (split and dividend adjusted; the raw close where no adjusted one is stored), after the stored price
corrections. Within one pack they agree. A window's `pct` is computed before rounding, so recomputing it from
the rounded `closes` can differ in the second decimal. Adjusted history is as of the pack's build: a later
dividend or split can shift an older pack's closes slightly against a newer pack's.

## `cards[i].past_cases`

| field | meaning |
|---|---|
| `label` | "Past case, researched later with hindsight" |
| `rule` | how cases were chosen, one paragraph: show it in a "how chosen" note |
| `units` | what `pct`, `swings` and `swings_h` mean: show it as the chart's axis note |
| `items` | up to 6 cases, own first (largest move first), then peers |
| `today` | today's window: the same shape as a case's `window`, offsets -5..0 |
| `note` | why `items` is empty, or null |

Each item:

| field | meaning |
|---|---|
| `ticker`, `date` | the instrument and the day of the past move |
| `relation` | `own`, `industry_peer`, `sector_peer`, or `fund_stand_in` (a sector fund's largest members standing in for its holdings) |
| `group` | the industry or sector name for peers; null for own |
| `move` | `return` (fraction), `z` (in usual daily swings), `benchmark` (ticker or null), `benchmark_return`, `net_return` (return minus the benchmark's), `index_return` and `net_of_index` (only when the case day is a benchmark-gap day, below; else null) |
| `market_day`, `spy_z` | true when SPY itself moved 2+ usual daily swings that day. **Show `net_return` beside `return` on a market day**: a "similar move" may just be the market's |
| `swing_note` | "unusually calm before this day, so the size in swings overstates it" when the case day's usual daily swing was below the instrument's 10th percentile of its usual swings up to the pack's day (e.g. a stock pinned by a pending merger); else null. Show it beside `z` and `swings` |
| `benchmark_check` | null unless the benchmark is SPY, QQQ or DIA. Else the fund against its index on the case day and every window day up to the pack's day, as the day page's benchmark check does (SPY: the index rebuilt from its members on prices up to the pack's day, else FRED's S&P 500; QQQ, DIA: FRED's level): `fund`, `state` (`gap`, `ok`, or `unchecked` when the case day was not compared), `days_compared`, `tolerance` (0.005), `gaps` (`date`, `offset`, `fund_return`, `index_return`, `gap`, `against`), `lines` (the same sentences as the day page's benchmark notice) |
| `benchmark_gap` | true when `benchmark_check.state` is `gap`: show its `lines` as the notice. On a gap day the benchmark traded away from its holdings (2026-06-26: SPY -0.72%, the S&P 500 -0.05%), so `net_return` and `benchmark_pct` from that day on are off by the gap; when the case day itself is one, **show `net_of_index` in place of `net_return`** |
| `event` | a stored event that day (`event_key`, `name`, `date`, `time_et`) or null. For a fund or index, only JOBS, CPI, FOMC, PCE, GDP or RETAIL_SALES that day counts. Null for days over ~2 years old means "not known", not "no event" |
| `event.earnings` | earnings only (`event_key` `EARNINGS:<ticker>`), from the stored calendar row, no model: `eps_actual`, `eps_estimate`, `direction` (`beat`, `missed`, `inline` within half a cent, or null when either number is missing), `label` ("beat Finnhub's estimate", or "beat Alpha Vantage's estimate" for a backfilled row: each row is judged only against its own source's estimate; print this, never decide beat or miss on the page), `threshold`, `source`, `source_url`, `estimate_note` ("Finnhub's EPS estimate": name Finnhub with the word), `eps_note` (adjusted, non-GAAP EPS, as Finnhub's earnings-calendar docs say, read 2026-12-01), `missing` (why there is no direction, or null), and `reaction` below. The same rule as the event explainers' |
| `event.earnings.reaction` | the stock on the first session that could react to the report: `session` (the case day), `return` and `net_return` (the same numbers as `move`), `benchmark`, `note` ("reported before the open; this day is the first session that could react", "reported after the prior close; ..."; a report that day with no time stored: "reported that day, time not stored: this day or the next session was the first that could react", the numbers still the case day's). A report after the case day's own close: `session`, `return` and `net_return` are null and `note` says the day's move came before the report. Fits or not, this does not show the report caused the move |
| `outcome` | `swings_1`, `swings_5`, `swings_20`: the move from the case day's close h sessions on, in its usual daily swings (null if not yet known); `follow`, `give_back` (5 sessions on); `pending` |
| `window` | `offsets` (-5..+20), `pct` (cumulative % from the prior close), `swings`, `benchmark_pct` (the benchmark on the same sessions), `complete`, `sessions_after` |
| `cause`, `cause_status` | see "Researched causes" below; until a case is researched, null and "not researched yet" |

Windows use only closes up to the pack's day. A case under 20 sessions old has `complete: false`, and later
days' packs carry a longer window. A stored pack is never rewritten.

Aligned chart: draw each case's `pct` (or `swings`, to compare different stocks) against `offsets`, with
`today` on the same axes. On a market day, also draw `benchmark_pct`.

## Researched causes (behind the MCA_CASES switch; off)

Each past case is researched once, after a night's brief, and kept (`casestudies.py`, migrations 0700 and
0800). **The pack never carries it**: in the pack, `cause` is always null and `cause_status` always "not
researched yet". The page reads the research from `case_studies` (below) and shows the status it gives. (Put on
a re-saved pack, research would change the stored hash and clear the day's kept brief.) The status the page
shows is one of:

- `"not researched yet"`: `cause` is null;
- `"researched later, with hindsight"`: `cause` is the record below;
- `"researched, did not pass the checks"`: `cause` is null. Show the status, not a cause;
- `"researched, then withdrawn as wrong"`: `cause` is null (migration 20261201001000). Show the status and the reason.

`cause`:

| field | meaning |
|---|---|
| `label` | "Past case, researched later with hindsight": show it with the cause |
| `basis` | `reported` (a source states it), `inferred` (consistent with the sources, none states it), `unexplained` |
| `reported` | what the sources say, citing them as `[N]` (1-based in `sources`); empty unless `basis` is `reported` |
| `reading` | the research's own reading: show under "Our reading, not confirmed by a source" |
| `cause_type`, `via` | as a brief card's (`none_found` exactly when `unexplained`) |
| `sources` | `url`, `title` (the headline), `publisher`, `date` (ISO or null), `gist` (one sentence in our words, at most 200 characters, never a quote), `later` |
| `researched_at`, `research_version` | when, and the record's shape (`case/1`) |

`later: true` marks a source published more than three days after the case's day. It may support the
reading, never a reported cause: a reported cause always cites a source from the day before to three days
after. The research model is told the day and its move, never what followed. No figures appear in its text;
the page shows the move from `move` and `window`.

### Reading the research (the planner, 2026-12-01: option i)

The page reads each past case's research from `case_studies` directly, keyed by the past case's `ticker` and
`date` (the table's `day`).
Migration 0700 already lets a signed-in, non-anonymous user select the table (policy `case_studies_read`);
no new policy is needed. The grant covers every column, so the page must select only these:

```
select ticker, day, research, sources, validator->'ok' as ok, research_version, researched_at, hindsight,
       superseded_at, superseded_reason          -- migration 20261201001000, applied 2026-12-01
from case_studies where ticker = $1 and day = $2
```

Never select `model`, `usage` or `cost_usd` for the page. The rule is the pack's (`attach_research`):
- no row: `cause_status` "not researched yet";
- `ok` true: "researched later, with hindsight". Build `cause` as `{...research, label: "Past case, researched
  later with hindsight", sources: sources[].{url, title, publisher, date, gist, later}, researched_at: the date
  part, research_version}`, and show it exactly as above;
- `ok` false or missing: "researched, did not pass the checks". Show the status, never `research`;
- `superseded_at` set (whatever `ok` says): "researched, then withdrawn as wrong". Show the status and
  `superseded_reason`, never `research`. A withdrawn case is not researched again.

`hindsight` is always true (a check in the table): say
"researched later, with hindsight" with every cause.

## Example

`past_cases.example.json` is **synthetic** (`"synthetic": true`): one card from the generated test panel.
It shows the shape only.

`web/fixtures/past-case-earnings.json` is **synthetic**: one card with planted earnings reports (a beat before the
open, a miss after the prior close), for building `event.earnings` and `chart.history`.

`web/fixtures/pack-2026-11-24.real.json` is a **real** pack: 2026-11-24 (TXN, XLV), rebuilt from stored data
by `mca evalpacks 2026-11-24 --log-packs` (Manual tasks run 46553781292, commit d23c74d; it carries
`chart.history` and `event_explainers`), never saved to the
store. Use it to draw the charts and the past-case list with real dates and prices. It is a snapshot: a
later code change can make a fresh pack differ.
