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
| `move` | `return` (fraction), `z` (in usual daily swings), `benchmark` (ticker or null), `benchmark_return`, `net_return` (return minus the benchmark's) |
| `market_day`, `spy_z` | true when SPY itself moved 2+ usual daily swings that day. **Show `net_return` beside `return` on a market day**: a "similar move" may just be the market's |
| `event` | a stored event that day (`event_key`, `name`, `date`, `time_et`) or null. For a fund or index, only JOBS, CPI, FOMC, PCE, GDP or RETAIL_SALES that day counts. Null for days over ~2 years old means "not known", not "no event" |
| `outcome` | `swings_1`, `swings_5`, `swings_20`: the move from the case day's close h sessions on, in its usual daily swings (null if not yet known); `follow`, `give_back` (5 sessions on); `pending` |
| `window` | `offsets` (-5..+20), `pct` (cumulative % from the prior close), `swings`, `benchmark_pct` (the benchmark on the same sessions), `complete`, `sessions_after` |
| `cause`, `cause_status` | see "Researched causes" below; until a case is researched, null and "not researched yet" |

Windows use only closes up to the pack's day. A case under 20 sessions old has `complete: false`, and later
days' packs carry a longer window. A stored pack is never rewritten.

Aligned chart: draw each case's `pct` (or `swings`, to compare different stocks) against `offsets`, with
`today` on the same axes. On a market day, also draw `benchmark_pct`.

## Researched causes (behind the MCA_CASES switch; off)

Each past case is researched once, after a night's brief, and kept (`casestudies.py`, migration 0700). A pack
saved after that carries it on every card that lists the case. `cause_status` is one of:

- `"not researched yet"`: `cause` is null;
- `"researched later, with hindsight"`: `cause` is the record below;
- `"researched, did not pass the checks"`: `cause` is null. Show the status, not a cause.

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

## Example

`past_cases.example.json` is **synthetic** (`"synthetic": true`): one card from the generated test panel.
It shows the shape only.

`web/fixtures/pack-2026-11-24.real.json` is a **real** pack: 2026-11-24 (TXN, XLV), rebuilt from stored data
by `mca evalpacks 2026-11-24 --log-packs` (Manual tasks run 46480831387, commit 7744bc3), never saved to the
store. Use it to draw the charts and the past-case list with real dates and prices. It is a snapshot: a
later code change can make a fresh pack differ.
