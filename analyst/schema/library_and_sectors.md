# Standard principles library and the industries & commodities board: design note

Status: the reviewer's verdict is BUILD WITH CHANGES (2026-12-02). The planner's decisions and the reviewer's
changes are folded in. Where this text and the section "Reviewer's changes" at the end differ, that section wins. No code, migration or workflow change has been made, and none
should be made before both approve. Out of scope: news, model summaries, EIA/CFTC/fiscal data, and anything that
spends money. Nothing here calls a model.

Two new pages, both computed by the daily job from data it already stores (plus 16 ETFs and 1 FRED series):

- **Principles**: a fixed, code-owned library of cause→effect claims. Each claim is scored every night against
  history by the same engine that scores the owner's own principles (`stats/history_test.py`).
- **Industries & commodities**: returns, measured sensitivities and signal ratios for every sector, industry and
  commodity fund.

## 0. First principles: what a claim must be before it can be scored

A link such as "hot CPI → 2-year yield up" can only be scored if four things are fixed in advance:

1. **A trigger.** A yes/no condition that is known at a close, from data as it stood then.
2. **A target.** Something whose later value we store.
3. **A window.** Where the window starts and how many sessions it lasts.
4. **A direction.** Up, down, over a benchmark or under a benchmark.

The hit rate only means something beside the **base rate**: the same target, window and direction on every day.
"2y up 58% of the time after hot CPI" says nothing if the 2y rises on 55% of all days.

Three kinds of claim in the candidate list do not fit this shape. The library keeps them as separate kinds instead
of forcing them into a hit rate:

- **Co-movement** (for example, "dollar up, gold down" on the same day). This is a sensitivity, not a forecast. It
  belongs on the industries board (B.2): a beta with n and R², labelled "measured co-movement, not cause". The
  library may hold a *forward* version beside it ("after a 20-session dollar rally, gold over the next 20"), which
  is a different claim and is labelled as such.
- **Regime trackers** (for example, the sign of the stock–bond correlation against inflation). There is no trigger
  and no hit. The page shows the current state and its history.
- **Slow claims** (for example, "curve inversion → recession"). There are about four or five cases since 1990.
  The page shows the current state and says "cannot be scored on our history". It never shows a rate.

## A. Standard principles library

### A.1 The file: `analyst/src/mca/library.toml`

The file is code-owned and changes only through a reviewed commit, like `explainers.toml`. It is distinct from the
owner's `principles` rows: the owner never writes it, and every invited reader sees it.

```toml
[[principle]]
id        = "cpi_hot_2y_up"          # stable slug; never reused for a different claim
version   = 1                        # bump on ANY change to test_spec, kind or regimes (A.2 "versions")
added     = 2026-12-07               # the close the version's history is frozen at (set in the reviewed commit)
kind      = "forward"                # forward | tracker | slow
statement = "A CPI print above its recent trend lifts the 2-year Treasury yield on the day."
chain     = "CPI"                    # an explainers.toml key: its steps are the mechanism, shown as written
# or, when no event kind applies, inline steps in the explainers.toml step shape:
# steps = [{ text = "...", instrument = "DGS10", sign = 1 }, ...]
test_spec = { conditions = [{ series = "surprise:CPILFESL", op = ">=", value = 1.0 }],
              target = "macro:DGS2", horizon = 1, expect = "up", window_from = "prior_close" }
regimes   = ["policy", "curve", "credit", "inflation"]   # the splits shown (A.2); default: all four
note      = "Surprise is against a simple stand-in (the mean of the last 3 first prints), not a consensus forecast."
fails_when = "When growth fear dominates, a hot print can be read as demand strength and the 2-year can fall."
```

`fails_when` (required on every `forward` entry): one line of human-written text, reviewed like the statement,
naming the main condition under which the link is known to break. No model writes it. The page shows the claim,
then the chain, then `fails_when`, then the numbers.

There is one scoring engine. `test_spec` has the same shape, the same validator and the same `run()` that
`learn.py` uses for the owner's principles. A `tracker` or `slow` entry has no `test_spec` and has a `display`
block instead (A.3).

**What `history_test` cannot express today**, and the smallest extension for each. Every extension adds a new
series kind or an optional key, and existing specs keep their meaning:

| Gap | Needed by | Smallest extension |
|---|---|---|
| A condition on a release's surprise | CPI, payrolls, retail sales and claims links | Series kind `surprise:<SERIES>`: the size in typical surprises on the release day (as `surprises.py` computes it, first print against the naive proxy); empty on every other day, never 0. Built from the same ALFRED vintages the pack already fetches (one request per series). **Scaled point-in-time:** the typical size at a release is the median absolute surprise over the releases in the 8 years before it (a trailing window, at least 12 releases, the same window `surprises.py` uses with YEARS = 8), never the full sample. So tonight's library value equals the pack's. |
| The window must include the release day | Every same-day event link | Optional key `window_from` (not `start`, which is already the date the history begins): `"close"` (default, today's meaning) or `"prior_close"`, where the window runs from the previous close to the close `horizon` sessions later. The validator allows `prior_close` only when every condition is of kind `surprise:` or `event:`, because those are known before the move they are tested against. A `return:` condition with `prior_close` would test a move against itself. |
| A condition on a scheduled event day | FOMC-day links | Series kind `event:<EVENT_KEY>`: 1 on the stored calendar's event days and 0 otherwise. |
| A yield, spread or breakeven as the **target** | "2y up", "2s10s flatter", "breakevens up", "10y up" | `target` may be `macro:<SERIES>`; the outcome is the change in basis points over the window. `expect` is `up` or `down`, and a benchmark is refused. The base rate is the share of all windows in which the series rose (or fell). |
| Change over N sessions of a macro series | "10y down sharply over a month" | Series kind `macro_chg_<N>d_bp:<SERIES>`, with N from 1 to 252. (`macro_chg_bp` stays the 1-day change.) |
| A ratio of two funds, its N-session change, or a spread | CPER/GLD, XLY/XLP, HYG/IEF, SMH/SPY | Series kinds `ratio:<A>/<B>` (level of the adjusted closes) and `ratio_chg_<N>d:<A>/<B>` (simple change as a fraction, like `return_<N>d`: −0.03 = −3%; see the build notes). (A percentile kind is not needed by any proposed entry, so it is left out; the board in B.2 computes its own.) |
| Policy path | "Hikes or cuts priced" | One derived macro id, `macro:POLICY_PATH` = DGS2 − (DFEDTARU + DFEDTARL)/2, in %, and DGS2 − DFEDTAR before 2008-12-16 (when the Fed moved from a single target to a range). All the macro kinds then apply to it. It is computed in the panel and never stored. |

IQR is not in `outcome_stats` (which returns p10/p90), and that function feeds the pack. The library therefore
computes quartiles itself. `run()` is split into an internal `_cases()` that returns the case and ordinary values,
and `run()`'s own output is unchanged. As a result, nothing in the pack or in `principles.in_sample` changes.

### A.2 The nightly scorecard (per principle, per version)

| Field | Meaning |
|---|---|
| `n`, `hits`, `hit_rate` | Cases and the share that went the expected way (same rule as `run()`: `min_gap` defaults to the horizon, so cases do not overlap). |
| `median`, `p25`, `p75` | The target's move over the window on case days. Units: % for a fund, bp for a `macro:` target, percentage points for over/under. |
| `base_rate`, `base_n`, `base_median` | The same target, window and direction on every day with a closed window. |
| `p_value_vs_base` | One-sided binomial test of hits against the base rate (already in `run()`). Shown as a number, not as a verdict. |
| `by_regime` | The same `n`, `hit_rate` and `median` in each regime bucket (below). |
| `last5` | The last 5 trigger dates with their move and hit (null while the window is open). |
| `triggered_today` | Fired at tonight's close (may not count as a new case: `min_gap` can drop it). |
| `due_today` | A trigger whose window closes at tonight's close (scored tonight). |
| `open` | Triggers whose window is still open, each with the date it closes. |

**Two panels per version, side by side and never blended.** This is the same rule as `in_sample` against forward
scores in `learn.py`:

- **History, up to `added`**: computed once on `panel.asof(added)`, so nothing after that close can leak in. It is
  then frozen.
- **Since added**: only triggers dated after `added`. It is recomputed nightly. Its min_gap chain starts fresh, so
  that no history case overlaps the boundary.

**Minimum n: 20.** This matches `history_test`'s existing note threshold. Below 20, a panel or a regime bucket
shows `"too_few": true` with its n, and the rate, median and quartiles are null. The page shows "too few cases
(n = 12)" and no rate. The p-value is shown only from n ≥ 20 as well.

**Regime split.** The pack's `conditions` block is a single day's reading built from ALFRED vintages. It cannot be
replayed cheaply for every past trigger. The split therefore uses the same block names, but each bucket is defined
by a daily series we store, read point-in-time at the trigger's close:

| Block | Buckets | Series (stored) |
|---|---|---|
| policy | hikes priced (POLICY_PATH > +0.25), flat, cuts priced (< −0.25): one standard move priced | DGS2, DFEDTARU, DFEDTARL |
| curve | inverted (T10Y2Y < 0) / normal | T10Y2Y |
| credit | "credit tight" (HYG/IEF above its trailing 250-session median) / "credit wide" (at or below). The sign is the inverse of a spread's: a falling ratio is widening credit. Null until both funds have 250 sessions: HYG starts in April 2007, so the bucket is null before about April 2008 | HYG, IEF prices (not BAMLH0A0HYM2: FRED's ICE BofA history is short and licence-restricted) |
| inflation | "10-year breakeven above 2.5%" / "10-year breakeven at or below 2.5%" (these exact labels, never "high inflation") | T10YIE (from 2003; before that, the bucket is null) |

Growth has no point-in-time daily series that we store. SAHMREALTIME and CFNAIMA3 are monthly and revised, so
growth is left out of the split rather than read with hindsight. I propose adding it once those vintages come from
ALFRED. The cut-offs (±0.25, 2.5%) are the planner's (2026-12-02); the code does not choose them.

**Versions.** Any change to `test_spec`, `kind` or `regimes` is a new `version` with a new `added`. The old
version's frozen history and its last forward scores stay stored and readable, marked `superseded_by`. A change to
the statement's wording alone (same spec) also bumps the version, so the text a reader saw stays tied to the
numbers shown beside it.

### A.3 The candidate links

Key: **T** = testable with stored data once the A.1 extensions are built; **S** = needs a series or ticker we do
not store (named); **F** = too few cases to score honestly. "Today" means testable with the current
`history_test`, with no extension. The n estimates are rough guesses, not counted (counting needs the build).

| # | Candidate | Class | What it needs, and roughly how many cases |
|---|---|---|---|
| 1 | hot CPI surprise → 2y up | T | `surprise:`, `prior_close`, `macro:` target. n ≈ 25–30 for surprises of +1 or more if ALFRED vintages go back ~10 years; more if deeper. |
| 2 | hot CPI → S&P down | T | `surprise:`, `prior_close`. Same n as #1. |
| 3 | strong payrolls → 2y up (equity sign by regime) | T | `surprise:PAYEMS`, `macro:` target. Equity sign: a second entry with target SPY, read through `by_regime`. |
| 4 | hawkish FOMC tone → 2y up, 2s10s flatter | S | Needs an independent tone score for each statement. Using the day's 2y move as the "tone" would make the test circular. A tone score means a text classifier: phase 3, not here. |
| 5 | real yields up (DFII10) → gold down | S → T | Store DFII10 (FRED, verified; one call backfills from 2003). Then `macro_chg_<N>d_bp:DFII10` → GLD. n ample. |
| 6 | real yields up → IGV/QQQ under SPY | S → T | DFII10 as #5; IGV and QQQ are stored. |
| 7 | dollar up (UUP) → gold down | T today | Co-movement goes on the board; forward: `return_20d:UUP` ≥ +3% → GLD down over 20 sessions. UUP from 2007. |
| 8 | dollar up → commodities down | T today | Same shape: targets DBA and CPER (from 2011), or USO. |
| 9 | oil up → energy over SPY | T today | `return_20d:USO` ≥ +10% → XLE over SPY over 20 sessions. |
| 10 | oil up → airlines under | S, then likely F | Needs JETS (B.1; from 2015). 20-session oil rallies ≥ 10% with a 20-session gap give perhaps 10–15 cases. Proposed as an entry that will show "too few" until n ≥ 20. |
| 11 | oil up → breakevens up | T | `macro:T10YIE` target (stored). |
| 12 | curve steeper → regional banks over | S → T | Needs KRE (B.1; from 2006). Condition `feature:curve_chg_20d_bp` exists today. |
| 13 | HYG under IEF → small caps under / SPY weak next 5 | T today (spread form), T (ratio form) | `feature:hy_oas_chg_20d_bp` exists; the HYG/IEF form needs `ratio_chg_`. |
| 14 | 10y down sharply → homebuilders over | S → T | Needs XHB/ITB (B.1; from 2006). Condition `feature:y10_chg_20d_bp` exists. |
| 15 | 10y down → utilities / real estate over | T today | XLU from 1998; XLRE only from 2015, so its entry may show "too few". |
| 16 | copper/gold up → 10y up | T | `ratio_chg_20d:CPER/GLD`, `macro:DGS10` target. CPER from 2011. |
| 17 | VIX spike → SPY rebound over 5–20 sessions | T today | `macro:VIXCLS` ≥ 30 and `feature:vix_chg_1d`; two horizons as two entries. |
| 18 | earnings beat → drift | Does not fit | This is a pooled cross-section (every name with a result), not one target. It needs a different test shape, which breaks "one engine". Deferred; the per-name EPS history (Finnhub) would be its input later. |
| 19 | XLY/XLP falling → SPY weak | T | `ratio_chg_20d:XLY/XLP`. Both from 1998. |
| 20 | weak retail sales → XLY under | T | `surprise:RSAFS`, `prior_close`. |
| 21 | claims surprise up → 2y down | T | `surprise:ICSA` (weekly, so n is large), `macro:` target. |
| 22 | SMH under SPY 20 sessions → SPY forward | T | `ratio_chg_20d:SMH/SPY`. |
| 23 | stock–bond correlation vs inflation level | tracker | `feature:stock_bond_corr_60d` (stored) beside T10YIE; no hit rate. |
| 24 | curve inversion → recession | slow | Show T10Y3M/T10Y2Y days inverted and the SAHMREALTIME reading; "cannot be scored on our history". |

**The proposed final library (25 entries: 22 forward, counting the VIX rebound at two horizons; 1 tracker; 2 slow).** Thresholds are first proposals for the
planner, set from the series' typical sizes, not tuned on outcomes.

| id | Condition | Target, window, expectation |
|---|---|---|
| `cpi_hot_2y_up` | surprise:CPILFESL ≥ +1 | macro:DGS2, 1 session from prior close, up |
| `cpi_hot_spx_down` | surprise:CPILFESL ≥ +1 | SPY, 1 from prior close, down |
| `payrolls_strong_2y_up` | surprise:PAYEMS ≥ +1 | macro:DGS2, 1 from prior close, up |
| `payrolls_strong_spx` | surprise:PAYEMS ≥ +1 | SPY, 1 from prior close, up (read `by_regime.policy`) |
| `claims_up_2y_down` | surprise:ICSA ≥ +1 | macro:DGS2, 1 from prior close, down |
| `retail_weak_xly_under` | surprise:RSAFS ≤ −1 | XLY under SPY, 1 from prior close |
| `real_yields_up_gold_down` | macro_chg_20d_bp:DFII10 ≥ +25 | GLD, 20, down (needs DFII10) |
| `real_yields_up_igv_under` | macro_chg_20d_bp:DFII10 ≥ +25 | IGV under SPY, 20 (needs DFII10) |
| `dollar_up_gold_down` | return_20d:UUP ≥ +3% | GLD, 20, down |
| `dollar_up_commodities_down` | return_20d:UUP ≥ +3% | DBA, 20, down |
| `oil_up_energy_over` | return_20d:USO ≥ +10% | XLE over SPY, 20 |
| `oil_up_breakevens_up` | return_20d:USO ≥ +10% | macro:T10YIE, 20, up |
| `oil_up_airlines_under` | return_20d:USO ≥ +10% | JETS under SPY, 20 (needs JETS; expected "too few") |
| `steeper_banks_over` | feature:curve_chg_20d_bp ≥ +25 | KRE over SPY, 20 (needs KRE) |
| `credit_widening_smallcaps_under` | ratio_chg_20d:HYG/IEF ≤ −3.0% (proposed; see the reviewer's changes, J) | IWM under SPY, 5 |
| `y10_drop_homebuilders_over` | feature:y10_chg_20d_bp ≤ −40 | XHB over SPY, 20 (needs XHB) |
| `y10_drop_utilities_over` | feature:y10_chg_20d_bp ≤ −40 | XLU over SPY, 20 |
| `copper_gold_up_10y_up` | ratio_chg_20d:CPER/GLD ≥ +5% | macro:DGS10, 20, up |
| `vix_spike_rebound_5` / `_20` | macro:VIXCLS ≥ 30 and feature:vix_chg_1d ≥ +5 | SPY, 5 / 20, up (two entries) |
| `cyclicals_fading_spx_weak` | ratio_chg_20d:XLY/XLP ≤ −5% | SPY, 20, down |
| `semis_lagging_spx` | ratio_chg_20d:SMH/SPY ≤ −5% | SPY, 20, down |
| `stock_bond_corr` (tracker) | — | feature:stock_bond_corr_60d with T10YIE; 1-year history |
| `curve_inversion_recession` (slow) | — | days T10Y3M < 0, SAHMREALTIME |
| `sahm_rule` (slow) | — | SAHMREALTIME ≥ 0.50: current reading and date first crossed |

**Pre-registration.** The thresholds above are fixed before any outcome has been looked at. None may be changed
after an outcome is seen. An entry whose threshold gives n < 20 on history shows "too few"; the threshold is never
loosened to get a rate. `payrolls_strong_spx` stays `expect = "up"` and is read through `by_regime.policy`.

**Deferred, so they are not lost:**
- #4 FOMC tone → 2y up and 2s10s flatter: needs an independent tone score per statement (phase 3).
- #18 earnings beat → drift: a pooled cross-section; needs a pooled engine.
- An `event:FOMC` non-directional entry (how large the FOMC-day move is against ordinary days, no direction):
  needs an absolute-move expectation the engine does not have.

**New data this needs:**

- FRED: DFII10 (one call, backfill from 2003) and SAHMREALTIME (display only).
- B.1: JETS, KRE, XHB.

None of these costs money. Everything else is stored today.

### A.4 Storage

There are two hard limits:

- Nothing enters the writer's request body; the /4 bodies stay byte-identical.
- Packs and `pack_hash` are write-once.

So the library lives in **its own code-owned tables**. It never goes in the pack or in `principles`. Read access
follows the pattern of the other shared tables: `can_read()`, authenticated only, nothing for anon. The browser
writes nothing. Drafted shapes follow (these are not migrations):

```sql
-- One row per (principle, version): the definition and its frozen history panel. Written once.
create table library_versions (
  id              text    not null check (id ~ '^[a-z0-9_]+$'),
  version         int     not null check (version >= 1),
  kind            text    not null check (kind in ('forward', 'tracker', 'slow')),
  statement       text    not null check (statement <> ''),
  chain           jsonb   not null,            -- the steps as shown (copied from explainers.toml when keyed)
  test_spec       jsonb,                        -- null for tracker / slow
  regimes         text[]  not null default '{}',
  added           date    not null,             -- history frozen at this close
  history         jsonb,                        -- the A.2 scorecard as of `added`; null for tracker / slow
  superseded_by   int,                          -- the newer version, set once when it is added
  created_at      timestamptz not null default now(),
  primary key (id, version)
);

-- One row per night: every principle's since-added panel, flags and open triggers, as one document. Written once.
create table library_board (
  date        date        primary key,
  version     text        not null,             -- engine version, e.g. 'library/1'
  board       jsonb       not null,             -- C.1 shape
  computed_at timestamptz not null default now()
);
```

A keep-fixed trigger (as on `principles` and `case_studies`) forbids updates to everything except `superseded_by`,
which can be set once from null.

A board row (here and in `industry_board`) is written **only for a day saved complete**. An incomplete day gets no
row, and the page shows the last complete board with its date. Re-running a complete day does `on conflict do
nothing`, so the first snapshot is kept and `computed_at` is shown (the planner leans this way; the reviewer
decides).

**Size.** Each nightly board is roughly 23 entries × ~1.5 KB ≈ 35 KB, or about 9 MB a year. The versions table is
negligible. This fits inside the free 500 MB alongside the ~300 MB in use today. Supabase compresses jsonb (TOAST),
so the real size is lower. One row per night lets the front end read the latest board in one query
(`order by date desc limit 1`).

### A.5 Run cost and place in `daily.yml`

The library is one step, `mca boards --today "$DAY"`, shared with B.3. It runs **after `retime`, last of the
work** (the order is save, writer, cases, learn, retime, boards, then the upload and the watchdog; the reviewer's L,
2026-12-02), with the same isolation as retime:

- `if: '!cancelled() && steps.gate.outputs.go == ''true'''`
- `continue-on-error: true`
- `timeout-minutes: 5`
- no model key

It reads the stored panel and writes only `library_versions` and `library_board`. It cannot touch the save or the
writer, which have already finished by then.

**Cost:** zero money and no model calls. The free ALFRED/FRED calls are one per `surprise:` series (4: CPILFESL,
PAYEMS, ICSA, RSAFS). Today's are already fetched for the pack, but the library needs the full vintage history, so
4 more requests, plus 2 for DFII10/SAHMREALTIME. The panel load is shared with `learn` if they become one process.
If they stay separate, the panel load (~20–40 s today) is paid again.

The scoring itself is about 22 vectorised `run()`s over ~7,500 sessions each, which takes well under a second
each. The one-off history panels are computed once per version. The extra time per night is about **30–60 s**,
mostly the panel load and the ALFRED fetches. I would measure it on the first run before claiming more precision.

The `test_gate` step-order test would gain one index. That is the only workflow change, and it is made after
approval.

## B. Industries and commodities

### B.1 Sixteen industry ETFs

KRE, KBE, XHB, ITB, XBI, XOP, OIH, XME, IYT, XRT, ITA, GDX, URA, TAN, HACK, JETS. They join `universe.py` as
`asset_class = "industry"` (a new class) with a plain label, for example "Regional banks". They are not added to
the brief's sector table, so the brief's request body does not change. (B.3 has a test for this.)

**Checking that they appear in the nightly bulk file.** The nightly save already makes one whole-exchange bulk
request (`eodhd.bulk_last_day`), and all US names come in that one file. There is no extra call per ticker. The
check proposed is a **manual, read-only workflow task**: `mca probe-industries --day <last session>`.

- It makes **one** bulk request for the last session (the same call the save makes; about 100 API credits of the
  plan's 100,000 a day; no money).
- It prints, for each of the 16, whether a row dated that day is present, with its close and volume.
- It writes nothing to the database and does not touch the key except through the existing settings.

It would be added to `manual.yml`'s allowed commands, and only the owner or the planner dispatches it (I do not).
It is not run yet.

**Backfill cost: 16 history calls**, one per ticker for its full history (`eodhd.history`, 1 credit each). Plus 1
FRED call for DFII10 and 1 for SAHMREALTIME. Approximate inception dates (the probe confirms what EODHD actually holds):

| Ticker | Inception |
|---|---|
| KBE, KRE, XHB, ITB, XBI, XME, XRT, XOP | 2006 |
| OIH | 2011 (the current fund; earlier history depends on what EODHD carries) |
| IYT | 2004 |
| ITA | 2006 |
| GDX | 2006 |
| URA | 2010 |
| TAN | 2008 |
| HACK | 2014 |
| JETS | 2015 |

The bootstrap's 30-year start simply returns from inception. At about 500 rows per year, the 16 add roughly 140k
price rows, about 15 MB. This is not run yet either.

### B.2 Nightly figures per fund

The rows cover every fund in `sector` (14), `industry` (16) and `commodity` (6), plus SPY as the reference:

- **Returns:** 1-, 5- and 20-session and year-to-date (from the last close of the prior year), in %. The same four
  relative to SPY, in percentage points (fund minus SPY).
- **Sensitivities ("measured co-movement, not cause").** For each window of 60 and 250 sessions and each driver,
  a univariate least-squares fit of the fund's daily % return on the driver's daily change. Shown: `beta`, `r2` and
  `n` (days with both values). I propose univariate over joint fits because each beta then reads on its own ("on
  days the 10y rose 10 bp, this fund moved −0.6% on average"). Joint fits split shared moves between correlated
  drivers in ways a reader cannot see.

| Driver | Daily change | Beta reads as |
|---|---|---|
| `y10` | DGS10 change, bp | % per +10 bp |
| `oil` | USO return, % | % per +1% |
| `dollar` | UUP return, % | % per +1% |
| `credit` | HYG return − IEF return, percentage points | % per +1 pp (positive = credit rallying) |

  - **Minimum n:** 40 for the 60-session window and 150 for the 250-session window. Below that, `beta` and `r2` are
    null and `too_few` is true. A newly listed fund shows "too few" until it has enough history.
- **Signal ratios:** CPER/GLD, XLY/XLP, HYG/IEF, SMH/SPY, KRE/SPY and IWM/SPY. All are stored today except KRE.
  For each:
  - `level` (ratio of adjusted closes, "as of this snapshot": adjusted closes drift as dividends are added, so a stored level is not compared across snapshots);
  - `chg_20d` (% change of the ratio over 20 sessions);
  - `pctile_1y` (the percentile of today's level among the last 250 sessions, 0–100);
  - `n` (sessions in that year).

  If a ratio's inputs are missing, it is omitted and listed under `missing`; it is never filled.

### B.3 Storage and isolation

This follows the same constraints as A.4 and A.5.

**Table** (one row per night, written once):

```sql
create table industry_board (
  date        date        primary key,
  version     text        not null,             -- 'industries/1'
  board       jsonb       not null,             -- C.2 shape
  computed_at timestamptz not null default now()
);
```

- Read: `can_read()`, authenticated only, anon nothing. The browser writes nothing.
- Size: about 37 funds × ~400 B + 6 ratios ≈ 16 KB a night, or about 4 MB a year.

**Workflow:** the same step as A.5. One command, `mca boards --today "$DAY"`, writes both boards after `retime`,
last of the work, with continue-on-error and a 5-minute timeout. The 36 univariate fits × 2 windows × 4 drivers use the existing
vectorised `rolling_ols`, which takes well under a second. The extra time per night is a few seconds on top of A.5.

**Isolation tests**, to be written with the build:

- The /4 request body for a fixed pack is byte-identical with and without the 16 new tickers stored. They must not
  reach the sector table or any brief section.
- `pack_hash` of a stored pack is unchanged.
- The boards step's failure does not change the save's exit code.

## C. Read shapes for the front end

General rules (the same as the existing pack):

- Percent figures are numbers in percent units, so 1.25 means 1.25%.
- Basis points are labelled `_bp`.
- Dates are ISO `YYYY-MM-DD`.
- A null means "not computed" and always comes with a reason field or a `too_few` flag. It is never a zero.

### C.1 Principles page: `library_versions` and the latest `library_board`

The front end reads all rows of `library_versions` where `superseded_by is null` (older versions on request) and the
latest `library_board` row.

`library_versions` row (as stored):

```json
{
  "id": "cpi_hot_2y_up", "version": 1, "kind": "forward",
  "statement": "A CPI print above its recent trend lifts the 2-year Treasury yield on the day.",
  "chain": {"event": "CPI", "chain_if": "headline above what was expected",
            "steps": [{"text": "...", "instrument": "DGS2", "sign": 1}]},
  "test_spec": {"conditions": [{"series": "surprise:CPILFESL", "op": ">=", "value": 1.0}],
                "target": "macro:DGS2", "horizon": 1, "expect": "up", "window_from": "prior_close"},
  "spec_text": "Core CPI at least 1 typical surprise above a naive proxy (the mean of the last 3 first prints, not a consensus forecast) → 2-year yield higher by the close",
  "fails_when": "When growth fear dominates, a hot print can be read as demand strength and the 2-year can fall.",
  "units": "bp",
  "added": "2026-12-07",
  "history": {
    "label": "History — the claim was written knowing this period (in-sample)",
    "asof": "2026-12-07", "n": 27, "hits": 18, "hit_rate": 0.667, "too_few": false,
    "median": 6.0, "p25": 1.5, "p75": 11.0,
    "base_rate": 0.512, "base_n": 2510, "base_median": 0.0, "p_value_vs_base": 0.06,
    "first_case": "2016-05-17", "last_case": "2026-10-15",
    "by_regime": {
      "policy": [{"bucket": "hikes_priced", "n": 9, "too_few": true, "hit_rate": null, "median": null}, ...],
      "curve": [...], "credit": [...], "inflation": [...]
    },
    "note": "Surprise is against a simple stand-in, not a consensus forecast."
  },
  "superseded_by": null
}
```

- `units` is `"%"` (a fund, up or down), `"pp"` (over or under) or `"bp"` (a `macro:` target). It applies to
  `median`, `p25`, `p75`, `base_median` and every `move` below.
- `hit_rate` and `base_rate` are fractions from 0 to 1. The page renders them as percents.
- `spec_text` is the code's plain-words rendering of the spec, so the page never parses `test_spec`. Every
  surprise entry's `spec_text` itself carries the naive-proxy wording, not only `note`.
- `statement` is shown as a claim, prefixed "Claim:", never as a fact. `fails_when` is null only for
  tracker and slow entries.

`library_board.board`:

```json
{
  "asof": "2026-12-08", "pack_hash": "9f2c…", "version": "library/1", "computed_at": "2026-12-08T22:41:07Z",
  "multiple_testing_note": "22 claims are tested here; at a 5% threshold about 1 would look significant by chance.",
  "triggered": ["vix_spike_rebound_5", "vix_spike_rebound_20"], "due": ["oil_up_energy_over"],
  "entries": [
    {
      "id": "cpi_hot_2y_up", "version": 1,
      "since_added": {"label": "Since added (out of sample)", "n": 0, "hits": 0, "hit_rate": null, "too_few": true,
                      "median": null, "p25": null, "p75": null,
                      "base_rate": null, "base_n": 0},
      "triggered_today": false, "due_today": false,
      "today_reading": [{"series": "surprise:CPILFESL", "value": null, "reason": "no release today"}],
      "last5": [{"date": "2026-10-15", "move": 7.0, "hit": true, "panel": "history"}, ...],
      "open": [{"date": "2026-12-08", "closes": "2026-12-09", "reason": null}],
      "superseded_versions": 0,
      "regime_today": {"policy": "cuts_priced", "curve": "normal", "credit": "tight", "inflation": "above"},
      "error": null
    },
    {
      "id": "stock_bond_corr", "version": 1, "kind": "tracker",
      "reading": {"value": -0.31, "label": "60-session correlation, SPY with TLT",
                  "with": {"series": "T10YIE", "value": 2.31, "units": "%"},
                  "history_1y": [{"date": "2025-12-08", "value": 0.12}, ...]}
    },
    {
      "id": "curve_inversion_recession", "version": 1, "kind": "slow",
      "reading": {"t10y3m": 0.42, "days_inverted_last_250": 0, "sahm": 0.37,
                  "note": "cannot be scored on our history (about 4 recessions since 1990)"}
    }
  ],
  "missing": [{"id": "real_yields_up_gold_down",
               "statement": "After a sharp rise in real yields, gold falls over the following month.",
               "theme": "rates_policy", "target_label": "GLD",
               "reason": "history not backfilled yet: DFII10 starts 2010-01-04, expected 2003-01-02; ..."}]
}
```

Each `missing` item carries the entry's `statement`, `theme` and `target_label` from library.toml, so the page can
show "Claim: … — not scored yet: <reason>". An entry is listed once. Its reason is the freeze guard's when the
guard kept it out of `library_versions` tonight; otherwise it is the error that stopped its row.

Null rules:

- `too_few` true → `hit_rate`, `median`, `p25`, `p75` and `p_value_vs_base` are null. Show "too few cases (n = X)".
- In `last5`, `move` and `hit` are null while that trigger's window is open.
- `error` holds a short string if that entry failed tonight. Its other fields are then null; show the error, not
  zeros. Since 2026-12-05 it is "tonight's reading could not be computed", with `error_key`
  "reading_not_computed" (present only when `error` is); the entry's `missing` item has the same words and
  `reason_key`. The exception is in the run log. In `history`, a recomputation that fails adds "history not
  recomputed tonight" to `check`, and a version whose history fails at the freeze stores `history_error` "the
  history could not be computed when this version was frozen". Boards and versions stored before then may still
  hold "<Error>: <message>" in these fields; they are never rewritten. A `missing` item has `reason_key` only for
  these three reasons (`reading_not_computed`, `history_unchecked`, `version_not_computed`).
- `regime_today` buckets are null where the series has no value at that close (for example, T10YIE before 2003).
- A `since_added` panel is never added to `history`. Show them as two columns.
- `triggered` and `due` are always lists (empty, never null). `multiple_testing_note` is always present; the page
  shows it in the header as written and does not compute it.

#### library/2 (planner, 2026-12-03): what the page adds

Rows written from this version on carry `"version": "library/2"`. Rows already stored stay `library/1`, since board
rows are write-once, so the page treats every key below as optional and reads `version` to know which shape it has.
Every `library/1` number is computed as before; tests/golden/library_v1_board.json pins that. `library_versions` rows
are unchanged.

Each number belongs to one sample: `history` (frozen at `added`) or `since_added`. Nothing combines the two.

- Per forward entry, `history` (null when the version has no stored row: not frozen yet, or the versions not read):
  - `sample: "history"`, `frozen_at` (the version's `added`);
  - `n`, `hits`, `hit_rate`, `too_few`, `base_n`, `base_rate`, `base_label`: copied from the stored
    `library_versions.history`, never recomputed;
  - `ci50`, `ci95`: Wilson [lo, hi] for hits/n (z 0.6745 and 1.96), 4 dp, edges pinned at 0 and 1; null under 20
    cases, as `hit_rate` is;
  - `outcomes: [{date, closes, move, hit}]` (scored cases, in the claim's unit, as `last5` shows them) when n ≤ 150,
    else `quantiles: {"at": [0, 5, …, 100], "values": [21 numbers]}` (min and max included; the same interpolation
    as p25 and p75). Exactly one is non-null, unless `check` failed: then both are null;
  - `check`: "ok" when the history recomputed tonight as of `added` gives the frozen n, hits, hit_rate, median,
    p25, p75, first_case and last_case. Otherwise the reason, e.g. "history list differs from the frozen version
    (frozen: n 41, hits 27; tonight: n 40, hits 26)". The recomputation reads only the first prints created at or
    before the version's `created_at` (the freeze's boundary, below); a version that records how many it read and
    reads a different count tonight says "first prints read tonight differ from those read at the freeze: ICSA 913 vs
    912", with `outcomes` and `quantiles` null;
  - `check_key` (the planner, 2026-12-05, P2v; additive and optional, absent on boards stored before it): a stable
    key for the first problem `check` names, so the page matches the key and never the text. One of `library.
    CHECK_KEYS`, in its fixed order: "ok", "first_prints_differ", "not_recomputed", "history_differs",
    "regime_unrecoverable". `check` names every problem (joined by "; ") in that order, and the key is the first
    one's. The `check` text is unchanged. check_key is "ok" exactly when `check` is "ok" (both come from one list
    of problems in history_block; pinned by a test). The page reads it this way (the planner, 2026-12-05): a key
    that is present decides alone; a key that is absent means the board was stored before P2v, and the stored
    `check` text decides, as before. Board only: the model view carries no board;
  - `by_regime`: the frozen rows, each with `hits`, `ci50`, `ci95`. The frozen row stores no hits, so hits is
    round(hit_rate × n), kept only when it gives back the stored rate within its 4-dp rounding; otherwise hits and
    both bounds are null and `check` names the row. A reconstructed count is never off by one.
- `since_added` gains `sample: "since_added"`, `since` (= `added`, so n 0 can read "No cases since <date>"), `ci50`,
  `ci95`, and `outcomes`/`quantiles` by the same rules (n 0: `outcomes` is [], not null). Its `by_regime` rows gain
  `hits`, `ci50`, `ci95`. Its `base_rate` (with `base_n`, `base_label`) was already there: the since-added base rate
  is `since_added.base_rate`, the history one `history.base_rate`. `p_value_reason` (board only; the frozen
  version rows keep their shape) is null exactly when `p_value_vs_base` is given, else why not: "too few cases to
  test", "no comparable days", "the target moved the way the principle expects on every comparable day, so there is
  nothing to test the hit rate against" (base rate 1), or "the target never moved the way the principle expects on a
  comparable day, so there is nothing to test the hit rate against" (base rate 0). Reader-facing text on the board
  says "principle", never "claim" (the planner, 2026-12-03; boards stored before then keep their words).
- Per entry, `note` (optional within library/2, no version bump; the planner, 2026-12-03): the entry's caveat as
  library.toml words it tonight, only for an entry whose stored version row has a note. The page prints it when
  present, else the stored row's `note`. The stored row's `note` stays the record, what was written when the version
  was frozen (library_versions is written once); the board's is a display caveat that may differ from it in wording
  only, never a new caveat (a new caveat is a new version).
- Per entry, `expect_words`: the claimed side in words, for a chart of `move`: "higher", "lower", "XLY ahead of
  SPY", "XLY behind SPY"; null for tracker and slow entries. For every claim, relative ones included, `move` is the
  target's change over the window, minus the benchmark's whenever the claim has one (over/under need one; up/down
  may take one), in the claim's unit, and `hit` is move > 0 for `expect` up and over, move < 0 for down and under.
  The words follow the benchmark: an up claim with a benchmark reads "<target> ahead of <benchmark>".
- Per entry, `evidence: {history, since_added, label}`, from case counts only: history under 20 "too few cases",
  20–59 "thin history", 60 or more "long history"; since added 0 "not yet tested since added", 1–19 "few cases since
  added", 20 or more "tested since added"; `label` joins the two with ", ". Null for tracker and slow entries.
- Per entry, `funds: {target, benchmark, conditions}`: the tickers the test spec names (a FRED target gives null;
  conditions from return_Nd:X and ratio_chg_Nd:A/B). Null for tracker and slow entries.
- A forward entry with `error` still has `history` and `funds` (neither depends on tonight's scoring); its
  `evidence` then reads the history alone.
- Board level:
  - `evidence_rubric: {history: [{min, max, label}], since_added: [{min, max, label}], joiner, text, watch_text}`;
    `watch_text` is "Watched, not scored: no forward test is defined for this entry.";
  - `interval_note`. "windows do not overlap" holds by construction: `load()` refuses a `min_gap` below the horizon,
    and `chain_dates` keeps cases at least `min_gap` sessions apart, so a case's window ends at or before the next
    one's starts; the two samples are chained separately and a trigger whose window straddles `added` is in neither;
  - `base_rate_note`: what the base rate is (same sample, same window length and start, every day the base label
    names, fired or not; those windows overlap, so it has no range);
  - `links_note`: card_links ties a card to a principle only through the card's own ticker (the claim's target, or
    a fund its condition reads); a release belongs to the day, not to a card, so the principles a release tests are
    in `release_links`, never in `card_links`;
  - `card_links: [{card, claim, via, key, name, fired, opened}]`, from the day's pack cards, exact (no theme or
    name matching), only for scored claims with a frozen history; cards without a ticker are skipped. `name` is the
    pack's `display.names` entry for the card's ticker, else the ticker. Ordered by card, then via (target,
    condition), then claim id:
    - `target`: the card's ticker is the claim's target, and the claim fired today or an earlier firing's window
      takes in today. `opened` is that firing's date (today's when it fired today); `fired` is today's firing only;
    - `condition`: the card's ticker is one of `funds.conditions` and the claim fired today;
  - `release_links: [{claim, key, name, fired, reason, sides_differ}]`, board level, one row per (release, claim);
    `name` is the release's explainers.toml glossary name (the name its explainer shows, e.g. "Weekly jobless
    claims"; the key when the glossary has none). The releases are the
    pack's in-window events without a ticker (`candidates.in_window`, the rule the cards' cause candidates use), and
    `key` is the event's `event_key`, the same key the day page's surprise history uses. A claim is linked when its
    condition is a surprise in one of that release's series (surprises.RELEASES), only for scored claims with a frozen
    history. Listed fired or not. `reason` is null exactly when `fired` is true; when not fired it is always a
    sentence: the surprise size against the threshold (rounded away from the threshold, never shown as -0.00), or
    that there is no first print (or no reading) for today, or, when the surprise was large enough, the claim's other
    condition that was not met or had no reading. Ordered by release, then claim id. A release no claim reads gives
    no row. The sibling fixture web/fixtures/library-links-error-synthetic.json has both lists null with their errors;
  - `card_links_error`, `release_links_error`: null on a healthy night. A list that could not be built that night is
    null, with its `*_error` the exception type (e.g. "KeyError"): [] means looked and found none, null means could
    not look, so the page can say "not available tonight". `release_links_error` is "NoReleaseKeys" when no release
    key was found while the pack's `event_explainers` hold a release or rate decision that reacted today (state
    "reacted"; one "pending" reacts after the close, so finding none then is [] as usual). A reading aid never costs
    the night its board: the failure is logged and in the run's issues ("release links: KeyError"), and the rest of
    the board is unchanged;
  - all eight board keys are always present.
  - Today's surprise size is the pack's (the planner, 2026-12-03): `library.board(today_sizes=pack_sizes_today(pack,
    day))`. A surprise condition's `today_reading` entry adds `source` ("pack" when the day's pack has an item for the
    series released that day, else "stored first prints"), `board_value` (the stored first prints' reading,
    surprises.sizes, which the case lists use) and `sides_differ` (true when `value` and `board_value` fall on
    opposite sides of the condition's threshold). `value` decides `triggered_today`, `release_links` (their `fired`,
    the number in their `reason`, and their own `sides_differ`) and card_links' `opened` for today's firing; the case
    lists and `since_added` stay on the stored first prints, so with `sides_differ` today's firing and today's place in
    the case list can disagree (`today_size_note` says so on the board, for code; `today_size_text` is the same rule
    in a reader's words, with no key names, for the page to print once where a `sides_differ` reading shows). A
    release with a print but no size reads
    "<release>: the surprise has no size (<surprises.size_reason>)": "N earlier releases, 12 needed", or "most earlier
    releases came in exactly as expected, so there is no typical surprise to measure this one against" (and, where the
    two readings disagree on whether it has a size, "the stored first prints and the day's surprise table disagree on
    whether it has a size"); "no first
    print stored for today" is only for a release with none. Each night logs one line per series released that day:
    "boards <day> surprise <SID>: pack X, stored first prints Y, gap ±Z". A library/2 board written before this (no
    `today_size_note`, no `source` on its readings) was decided by the stored first prints: absent means "stored
    first prints".
  - A stored first print that lands today from a day that is not a calendar release day of its event (ALFRED's
    vintage came late) neither fires nor sizes its condition (the planner, 2026-12-03, option (i)): that
    `today_reading` entry has `value` null, `board_value` null, `sides_differ` false, `reason` "first print arrived
    after the release day" and `reason_key` "late_first_print". When the release calendar could not be read that
    night, or holds no dates for the event, a landing print is not read either: `reason_key`
    "release_calendar_missing", `reason` "the release calendar could not be read tonight, so the first print
    released December 3, 2026 is not used" (or "holds no jobless claims dates"); plain words only, the exception
    goes to the run log. Match on `reason_key`, never the text. `reason_key` is present only on those readings;
    every other reading is byte-for-byte as before.
  - Every `today_reading` row has `label`, its series in a reader's words (library.reading_label): "Core CPI, m/m
    surprise", "VIX, 1-day change", "USO, 20-session return", "VIX"; never the raw id, and two readings of one claim
    never share one. A board written before 2026-12-03 has no label.
- `web/fixtures/library-links-sides-synthetic.json` (`links_example(sides_differ=True)`): the links day with the
  pack's core CPI size (1.5 typical surprises) passed as today's, above the CPI claims' threshold while the stored
  first prints size the same print below it, so both CPI claims fire today with `sides_differ` true on their release
  links and core CPI readings: the page's one end-to-end case of the sentence. Only the CPI claims differ from
  library-links-synthetic.json. In the links fixtures, USO and GLD carry made-up display names and SPY and XLE none,
  so `card_links[].name` shows both a stored name and the ticker in its place.
- Fixtures: `web/fixtures/library.json` (the real-data sample; its pack has no cards and no in-window release, so both
  lists are []) and `web/fixtures/library-links-synthetic.json` (`mca.library_sample.links_example()`, made-up
  cards and prints, `synthetic: true`), which carries fired and not-fired target links, a condition link, and fired
  and not-fired release links. `web/fixtures/events-day-library-synthetic.json` (make_fixtures.events_day_library)
  is the board for the events day (`events-day-synthetic.json`: same date and pack_hash) on the synthetic market cut
  at that date, with its `library_versions`: CPI linked to two claims that fired and one that did not, jobless claims
  and the jobs report's claims fired, and a link whose key (RETAIL_SALES) has no event that day; its second
  row (`case: links_error`) is the same board with `release_links` null and `release_links_error` "KeyError";
  its third (`case: links_sides`, the planner, 2026-12-03) is the same board with the day's stored core CPI and
  payrolls first prints sized at 0.5 typical surprises (below the claims' threshold of 1) while the pack sizes them
  at 4.19 and 2.98, so the fired CPI and JOBS links and those claims' readings carry `sides_differ` true (two
  releases with a sides line) and jobless claims, sized the same by both, does not.
  Hand-set there: the release keys (that pack's `events_today` is empty, so they are its `event_explainers`
  releases plus RETAIL_SALES), the board's first prints for the day (each set so the board's size equals the
  pack's surprises item), and one claim in that file's library only (`cpi_very_hot_2y_up`, core CPI at 5 or more).
  For a link whose key joins no event, the reason reads as if the release came out ("no first print stored for
  today"), so the page should rely on the join, not on the reason, to say there is no event.
  The 2-year yield: the synthetic one is a smooth wave, so over a stretch it only rises (or only falls) and a 2-year
  claim's base rate is exactly 1 (or 0). library.json is built on `sample_panel(rates_noise=True)` (daily noise on
  DGS2 from its own generator; T10Y2Y follows, every other series unchanged). events-day-library-synthetic.json stays
  on the plain panel on purpose: it is the page's tested case of a base rate of exactly 0 or 1 with
  `p_value_vs_base` null and its `p_value_reason` (claims_up_2y_down: since-added base rate 0 with enough cases).
  The tests and the library/1 golden board keep the plain panel.

### C.2 Industries & commodities page: the latest `industry_board`

```json
{
  "asof": "2026-12-08", "pack_hash": "9f2c…", "version": "industries/1",
  "label": "measured co-movement, not cause",
  "funds": [
    {
      "ticker": "KRE", "name": "SPDR S&P Regional Banking ETF", "group": "industry", "label": "Regional banks",
      "close": 61.23,
      "ret": {"d1": -0.84, "d5": 1.92, "d20": 6.40, "ytd": 12.1},
      "rel_spy": {"d1": -0.61, "d5": 1.10, "d20": 3.95, "ytd": -4.3},
      "sens": {
        "w60":  {"y10": {"beta": 0.62, "r2": 0.18, "n": 60}, "oil": {...}, "dollar": {...}, "credit": {...}},
        "w250": {"y10": {"beta": 0.48, "r2": 0.11, "n": 250}, ...}
      },
      "missing": []
    }
  ],
  "ratios": [
    {"id": "CPER/GLD", "label": "Copper over gold", "level": 0.0912, "chg_20d": 3.4, "pctile_1y": 71, "n": 250},
    ...
  ],
  "units": {"ret": "%", "rel_spy": "pp", "y10": "% per +10 bp", "oil": "% per +1%", "dollar": "% per +1%",
            "credit": "% per +1 pp of HYG minus IEF", "chg_20d": "%", "pctile_1y": "0-100"},
  "missing": [{"ticker": "JETS", "reason": "no close in the bulk file today"}]
}
```

- `group` is `"sector"`, `"industry"` or `"commodity"`.
- `ret.ytd` is null in the first session of a year only if there is no prior-year close (a fund listed this year).
- A sensitivity with `n` under its minimum is `{"beta": null, "r2": null, "n": 31, "too_few": true}`.
- A fund held back tonight appears in `missing` with its reason and no row in `funds`.
- `pctile_1y` is null when `n` < 200.
- The page always shows the board-level `label`. Every sensitivity is co-movement, never cause.

#### industries/2 (planner, 2026-12-02): what the page adds

Rows written from this version on carry `"version": "industries/2"`. Rows already stored stay `industries/1`, since
board rows are write-once, so the page treats every key below as optional and reads `version` to know which shape
it has. Every `industries/1` number is computed as before; tests/golden/industries_v1_board.json pins that.

- Per fund:
  - `score: {d1|d5|d20: {z, percentile, n_history, n_as_extreme, history_since}}`: the pack's yardstick, the same
    one as the glance strip, on that horizon's change. `percentile` is of the size of the change around its
    median. d5 and d20 changes overlap, and `units.score` says so.
  - `closes_60`: the close on each of the board's `sessions_60`, null where none.
  - A fund with `basis_stale` set: that one flag covers both `ret` and `score` (both come from the same closes), so
    the page greys both from it. There is no separate flag on `score`.
- Each sensitivity adds:
  - `se`: HC1, "assumes independent days".
  - `typical_move`: the median absolute daily driver change on the same fitted days.
  - `per_typical`: beta × typical_move, in %. It is for one driver alone, and these never add up across drivers.
  - All three are null whenever beta is.
- Each ratio adds:
  - `levels_1y`: aligned to `sessions_250`.
  - `read_as` and `also_moves_with`: authored text, never joined to a number.
- Board level:
  - `drivers_today.<driver>: {change, observed, stale}` for all four drivers: each driver's latest published daily
    change, in the unit its beta is per (y10 in tens of bp). `observed` is the date the change is for; `stale` is
    true when that is before the board's day. The values are the pack's `display.glance` rows (DGS10, USO, UUP,
    HYG-IEF), so the board and the glance strip show the same move; a pack with no glance gets the same rows rebuilt
    by the strip's code on the same panel. `change` is null only when nothing is usable; then `observed` and `stale`
    are null too and `missing` gets `{"driver", "reason"}`, e.g. "no DGS10 value for <day> yet". Never "no change".
    Each entry also carries the glance row's `spans` (how many equity sessions the change covers: 1, or more when the
    sessions between two stored values have none, e.g. the session after a bond-market holiday with stocks open; null
    with no change) and, when it is over 1, `spans_reason` and `spans_caveat`, printed by the page verbatim, the
    reason beside the change and the caveat beside the "N× typical". Added within /4 without a version bump (the
    planner, 2026-12-03); a board read from a strip stored before it has no `spans` key: not recorded, never 1.
    Every figure is kept as computed.
  - `sessions_60` and `sessions_250`.
  - `read_as_note`.
  - `r2_negligible_below` (0.02): a display threshold. The page greys a sensitivity whose r2 is under it.
  - `units` gains a sentence for each new key.
- No implied move and no joint fit: nothing on the board combines drivers.

#### industries/3 (planner, 2026-12-03): which sensitivities to grey

Rows written from this version on carry `"version": "industries/3"`; stored rows keep their version. Every
industries/2 key and number is unchanged.

- Each sensitivity adds `beta_within_2se`: true when |beta| < 2 × se (HC1), decided by the analyst on the unrounded
  values, since the stored beta and se are rounded to 3 places. Null whenever beta is. The page greys a
  sensitivity on this flag and never divides beta by se itself.
- Why not one r2 line: each driver is fitted on its own, and for one regressor |t| < 2 is about r2 < 4 / (n + 2),
  so 0.065 for the 60-session window and 0.016 for the 250-session one. HC1 moves the edge further on fat-tailed
  days.
- What it says: this driver alone shows no detectable linear relation with the fund over the window. It assumes
  independent days, and with 288 cells some will look real by chance, so it is a reading aid, not a test result
  (`units.beta_within_2se`). The economic size is `per_typical`; a slope can be detectable and still small.
- `r2_negligible_below` stays on the board, unchanged, for industries/2 rows; the page greys those on r2 as before.

#### industries/4 (planner, 2026-12-03): the driver view

Rows written from this version on carry `"version": "industries/4"`; stored rows keep their version, so a /3 row
lacks every key below because of its age, never because something failed. Every industries/3 key is kept, and
every number but `per_typical` (below) is computed as before; the units text of `typical_move` and `per_typical`
changes with it (below). The driver view (pick a driver, see which funds have tended to move with it) prints these as stored: the
page never multiplies, converts or picks a value out of a cell.

- Board level, `driver_moves.<driver>: {label, unit, strip_id, change, observed, stale, typical: {w60, w250}}` for
  all four drivers:
  - `label` and `unit` are the glance strip's: the row's name and its change unit ("bp" for the 10-year yield, "%"
    for oil and the dollar, "percentage points" for credit).
  - `strip_id`: the id of that glance strip row (y10 DGS10, oil USO, dollar UUP, credit HYG-IEF), so the page links
    a strip row and its driver from a stored id. Added within /4 without a version bump (the planner, 2026-12-03:
    an additive, optional field whose absence only removes an affordance): a /4 board stored before it has none,
    and the page then shows no link.
  - `spans`, `spans_reason`, `spans_caveat`: `drivers_today`'s, as they are (absent where it has none).
  - `change`, `observed`, `stale` are `drivers_today`'s in that unit (the 10-year yield ×10: bp, 1 decimal; the
    others 2 decimals). Three states: today's change (`stale` false), an earlier day's (`stale` true, `observed` the
    day it is for), or none (all three null, with `missing` `{"driver", "reason"}` as in industries/2).
  - `typical.<w>: {value, n, min_n, too_few}`, shaped as a cell's too_few: `value` the median absolute daily change
    of the driver over the window's sessions where it has a value, in the same unit; `n` how many such sessions;
    `min_n` the window's minimum (40 of 60, 150 of 250, the cells' rule). `value` is null exactly when `too_few`
    (n under min_n), so the page can say "N sessions, M needed", and then every cell of that window and driver is
    `too_few` too.
  - No negative zero: a change that rounds to 0 is 0.
- Board level, `typical_text`: the sentence that defines the typical move and `per_typical`, printed verbatim. It
  says "has tended to move", never a cause.
- Board level, `score_text`: the legend for each fund's `score.<horizon>.percentile`, printed verbatim, with no z:
  the share of up to the last 2,520 earlier changes of the same length that were closer to their median than this
  one, either direction, ties counted half; d5 and d20 overlap. The page draws its rarity mark from the stored
  percentile and `n_as_extreme`, never from `n_as_extreme` ÷ `n_history`.
- Board level, `closes_60_text`: what `closes_60` holds: adjusted closes as stored, and under `basis_stale` closes
  before `since` on the old basis, so the step into `since` includes the split or dividend.
- Per fund, `closes_60_gaps: [{from, to, reason}]`: the runs of `sessions_60` where `closes_60` is null, `reason`
  "before the fund's first stored close" or "no stored close". [] when the line has no null.
- `per_typical` is null exactly when `beta` is (tested). Its meaning differs by version, so the page never mixes the
  two under one head line: industries/2 and /3, beta × the cell's own fitted days' typical move (`typical_move`);
  industries/4, beta × the board's typical move for the window and driver, the same size for every fund: the move
  `driver_moves.<driver>.typical.<window>.value` states in the reader's unit, taken unrounded in the unit beta uses
  (for the 10-year yield, bp ÷ 10). Every cell with `beta_within_2se` false is nonzero with beta's sign; a grey cell
  may round to 0. On /4 the units text says so: `units.per_typical` names `driver_moves` and says it is not beta ×
  `typical_move`, and `units.typical_move` says it is the median over the cell's own fitted days and not the size
  `per_typical` is for (stored beta × stored `typical_move` differs from `per_typical` for a fund with fewer days
  than its driver). /2 and /3 rows keep their text (`industries.UNITS_V3`).
- Fixtures: `web/fixtures/industries.json` stays industries/3 (the page's main fixture until its driver view reads
  /4); `web/fixtures/industries-v4.json` is the same board as industries/4, with the pack's glance built before the
  day's 10-year yield (stale) and without the dollar fund's close (missing), so the head line's three states are
  there; its panel also lacks 110 sessions of the 10-year yield before the 60-session window, so the y10 driver's
  w250 typical is too_few (`{"value": null, "n": 139, "min_n": 150, "too_few": true}`), as is every fund's w250 y10
  cell.

### Fixtures

With the build, `web/scripts/make_fixtures.py` gains one `library_versions` list, one `library_board` and one
`industry_board`, generated from the synthetic panel. This follows the same pattern as the pack fixtures. The
front end can build against them before any table exists.

## Decisions (planner, 2026-12-02)

1. Extensions: the full A.1 set. Surprise size is scaled point-in-time (trailing 8 years of earlier releases), and
   every surprise entry's `spec_text` carries the naive-proxy wording.
2. Minimum n: 20 for panels and regime buckets; 40 and 150 for the 60- and 250-session sensitivities.
3. Regimes: policy path ±0.25; credit against the trailing 250-session median HY OAS; inflation "10-year breakeven
   above 2.5%" (that label exactly); growth left out until it is point-in-time.
4. Thresholds: pre-registered as listed in A.3, never changed after an outcome is seen, never loosened to reach
   n ≥ 20.
5. Storage: three tables as drafted. A board row is written only for a day saved complete. Whether a redone complete
   day keeps its first snapshot is the reviewer's call (the planner leans yes, with `computed_at` shown).
6. One combined step, `mca boards`, with the A.5 isolation. Superseded by the reviewer's L: retime first, then boards
   last of the work (before upload and watchdog).
7. `probe-industries` is added to `manual.yml` in the build. The planner dispatches it, then the 16 + 2 backfill
   calls, after the reviewer clears the build. All 16 ETFs, DFII10 and SAHMREALTIME go in.
8. `fails_when` on every forward entry (A.1).
9. Statements are labelled "Claim:"; the board carries `multiple_testing_note`, computed from the number of
   forward entries scored (N claims; about N × 0.05 would look significant by chance).
10. The board's top level carries `triggered` and `due` id lists, for a later day-page link. No day-page change in
    phase 1.
11. Deferred items are listed in A.3.

Build order once the reviewer clears the design:
(i) engine extensions and tests, proving `in_sample` and the pack outputs unchanged;
(ii) `library.toml`, scorecards and fixtures;
(iii) universe additions, the industry board and isolation tests;
(iv) a migration draft for the three tables (the reviewer reads it before the planner applies it);
(v) the workflow step and the manual probe.
The fixtures and the C.1/C.2 shapes go to the front end as soon as (ii) and (iii) exist.

## Reviewer's changes (2026-12-02), part of the build

The reviewer's verdict was BUILD WITH CHANGES, and the planner accepted every point. Each point below is binding.

**MUST**

- **A. Industry funds never reach the brief or completeness.** Today `checks.check_size` and `check_volume` iterate
  every `p.tickers()`. NON_EQUITY and NO_VOLUME have no "industry", so the 16 would get flags, then cards, then
  writer sections, and would change which other names pass. `tolerable_gap` (jobs.py) would mark a day incomplete
  for a missing JETS close.
  - Fix: exclude asset_class "industry" from the flag checks and from completeness. A missing close is listed in
    `industry_board.missing`.
  - Every asset_class consumer is checked: checks.py (size, volume), candidates.py, past_cases.py, quality.py and
    calibration.py.
  - Test: the full pack and `pack_hash`, built from a fixed panel, are identical with and without the 16 stored.
    (This is stronger than checking only the /4 body.)
- **B. Regime buckets are read at the close before the window starts.** That is the prior close for
  `window_from = "prior_close"`, else the trigger close. Reading them later would put the scored move into its own
  bucket.
- **C. Base rate over the evaluable span only.** `base_n` counts only days on which every condition series has a
  value. For surprise entries, it also starts only at the first release that could fire under the trailing-window
  minimum (12 earlier releases). The window rule (`window_from`, horizon) is the same as for the cases.
- **D. `window_from`.** It replaces `start_at` and takes "close" or "prior_close".
  - A validator test refuses a spec that mixes `prior_close` with any condition that is not `surprise:` or `event:`.
  - `event:` days come only from a calendar known in advance: the scheduled FOMC dates, the release calendar. An
    unscheduled action is never back-filled as a scheduled day.
- **E. `run()` is a literal wrapper over `_cases()`.**
  - A golden test shows `run()`'s output is byte-equal before and after, for every spec in the tests and for each
    stored spec shape. So `in_sample` and learn's scores cannot change.
  - The new code paths raise only `SpecError`, `KeyError` or `TypeError`, which learn already catches per principle.
    A library bug therefore cannot stop learn from scoring the owner's principles.

**SHOULD** (all in the build)

- **F. Labels and the boundary.**
  - The history panel is labelled "History — the principle was written knowing this period (in-sample)" (rows
    frozen before 2026-12-04 say "the claim"; the page prints its own "History", not this label).
  - The since-added panel is labelled "Since added (out of sample)". It is the only out-of-sample figure.
  - Each entry shows its count of superseded versions, and old versions stay readable with their numbers.
  - The A.3 thresholds are frozen in the **first** build commit, before anyone computes a history panel.
  - Triggers dated in (`added` − horizon, `added`] fall in **neither** panel: their windows straddle the date the
    claim was added.
- **G. Both boards are keyed by (date, pack_hash)**, like `brief_retimes`. The front end reads the row whose
  `pack_hash` equals the day's current `briefs.pack_hash`, for the latest date. Rows are still written only for days
  saved complete. Table changes:
  - `library_board`: `primary key (date, pack_hash)`, `pack_hash text not null check (pack_hash <> '')`.
  - `industry_board`: the same.
  - A redone day with a new pack gets a new row. The old row stays, and the front end ignores it.
- **H. `pending`.** A trigger whose target value is missing or stale at run time stays open, with `move` and `hit`
  null and a `reason`. For example, DGS2, DGS10 and T10YIE are often not yet on FRED at 22:15Z. It is never scored on
  a missing or stale value. The same applies in `last5`. In C.1, `open` entries carry
  `"reason": "DGS2 for 2026-12-08 not published yet"` or similar.
- **I. No nightly full-vintage ALFRED fetch.** First prints are stored once, and only new releases are appended:
  ```sql
  create table release_first_prints (
    series        text  not null,               -- CPILFESL, PAYEMS, ICSA, RSAFS, ...
    release_date  date  not null,               -- the day the value was first published
    period        date  not null,               -- the month or week it describes
    value         double precision not null,    -- as first published that day (a change: against the prior
                                                 -- period as published that same day)
    vintage_date  date  not null,               -- ALFRED's realtime_start; equals release_date (else not stored)
    created_at    timestamptz not null default now(),
    primary key (series, release_date)
  );
  ```
  - It is in the same migration draft. It is write-once (a keep-fixed trigger) and read through `can_read()`; the
    browser writes nothing.
  - Nightly, the job appends a release when ALFRED shows a vintage dated that release day. That is one small
    request per series, and only on a release day.
  - The one-off backfill is a manual task the planner dispatches.
  - `surprise:` reads this table, so the library and the pack's surprise table agree on the first print.
- **J. Regime gaps.**
  - POLICY_PATH before 2008-12-16 uses DFEDTAR (A.1).
  - Credit uses HYG/IEF from our own prices (A.2 table). BAMLH0A0HYM2 is used for neither the bucket nor the entry.
  - `credit_widening_smallcaps_under` becomes `ratio_chg_20d:HYG/IEF ≤ −3.0%`. The proposed number comes from the
    ratio's typical size, not from any outcome:
    - The daily return of HYG minus IEF has a typical standard deviation of about 0.5–0.6%, so its 20-session
      standard deviation is about 2.5%.
    - −3.0% is about 1.2 standard deviations, roughly the 10th percentile of 20-session changes.
    - It is also about the relative loss of a +75 bp spread widening at HYG's duration of about 3.5, plus a small
      Treasury rally in IEF.
  - The figure is an estimate: our stored prices are not reachable from this session, and the free public source
    refused. It is the planner's to freeze, with or without first printing the condition series' own percentiles
    (no outcomes) in the first build commit.
- **K. `NO_DISPLAY = {"PCOPPUSDM"}`.** This deny-list lives in code. The `library.toml` validator refuses it as a
  target, condition or display series. A test scans both boards' JSON and `library_versions` for it.
- **L. Nits.**
  - Ratios show `chg_20d` and `pctile_1y`. `level` is kept, labelled "as of this snapshot".
  - `triggered_today` means "fired (may not count as a new case)".
  - Step order in `daily.yml`: save, writer, cases, learn, **retime**, then **boards** last of the work, before the
    upload and the watchdog. Boards has the same isolation as retime.
  - Time budget: two recent normal nights reached the end of `learn` at 4.2 and 5.8 minutes (runs 46540203153 and
    46781389949: save 83–164 s, writer 133–147 s, learn 28 s). Retime is capped at 5 minutes and boards at 5. Even
    at both caps the work ends under about 16 minutes. The expected total is about 7 minutes, so the ~15 minute aim
    holds unless a cases run is long.

**Storage after these changes:** four tables in one migration draft. The reviewer reads it before the planner
applies it.
- `library_versions`: keyed by (id, version), as drafted.
- `library_board`: keyed by (date, pack_hash).
- `industry_board`: keyed by (date, pack_hash).
- `release_first_prints`: keyed by (series, release_date).

## Build notes (step i, 2026-12-02)

- **`event:<KEY>` is deferred.** `fomc.py` keeps unscheduled meetings in `calendar_events` (March 2020), and the
  table does not mark them. A series built from it would therefore back-fill unscheduled actions as scheduled
  days (D). No proposed entry uses `event:`. `window_from = "prior_close"` is accepted only with `surprise:`
  conditions until the calendar marks scheduled meetings.
- **`ratio_chg_<N>d` is a simple change as a fraction**, like `return_<N>d` (−0.03 = −3%). It is not a log change.
  `macro_chg_<N>d_bp` is in basis points.
- **The VIX spike threshold**, frozen in `library.toml`, is `macro:VIXCLS ≥ 30` and `feature:vix_chg_1d ≥ 0.20`.
  `vix_chg_1d` is a log change, so 0.20 is about +22% in a day; the A.3 table's "+5" was written as points before
  the feature's units were checked.
- **POLICY_PATH before 2008-12-16 needs DFEDTAR stored.** It is not in `MACRO_SERIES` today. It is one FRED call,
  added in step (iii) with DFII10 and SAHMREALTIME. Until it is stored, the policy bucket is null before 2008-12-16.
- **The extensions live only behind `extended=True`** (`history_test.cases`).
  - `run()` and `validate()` without it refuse every new key and kind exactly as before. A test shows this.
  - `tests/golden/history_run.json` (8 specs × 2 as-of dates) was written by the unchanged engine and is checked
    byte for byte.
- **`surprises.sizes()` equals `surprises.score()`** on every release day, checked for all three stats. The
  library's surprise size is therefore the pack's for the same day.

## Build notes (step iii)

- **The 16 are outside `UNIVERSE`.** They are in `universe.INDUSTRY_FUNDS`, with lookup rows from `industry_meta()`
  (`in_universe` and `is_sp500` false). The synthetic market, the attribution name list built from `UNIVERSE` and
  every fixture are unchanged.
- **Two chokepoints, both closed by default.**
  - `store.load_panel(industry=False)` drops the funds' prices and lookup rows before the panel is built
    (`store.build_panel`).
  - `store.instruments(industry=False)` drops their lookup rows (`store.only_pack_names`). This is the table the
    brief's validator, the writer's name list and the case research read; with the rows in it, "Banks", "Airlines"
    or "Solar" would become instrument names and could change whether a brief passes.
  - Only the daily save (`update_day`, which stores their closes from the bulk file it already fetches) and the
    industries board ask for them.
- **Completeness.** `update_day` never requires a fund's close, never retries one, and a failed split or dividend
  re-fetch of one is logged, not an issue. The funds are left out of the earnings-calendar query.
- **Macro.** DFII10 and SAHMREALTIME are in `MACRO_SERIES`, listed in `BOARD_ONLY_MACRO`: a failed nightly fetch of
  either is logged, not an issue. DFEDTAR ended on 2008-12-15, so it is in `HISTORY_ONLY_SERIES`, for the backfill
  only, never fetched nightly. `fredterms` lists it for its licence notes.
- **Tests** (`tests/test_industries.py`). The whole nightly save runs twice on the synthetic market: with the 16
  stored, and as before the build (no lookup rows, no prices). The pack, `pack_hash`, the `build_requests` body and
  `instruments()` are identical. A missing JETS close, a failed XRT re-fetch and a failed DFII10 fetch each leave the
  day complete.
- **The board** (`mca/industries.py`, `web/fixtures/industries.json`).
  - The pack's held-back names and the pack's suspect-move screen apply. A fund caught by either is listed under
    `missing` with its reason. `quality.SUSPECT_MOVE` has no `industry` class, so the default 45% applies until the
    planner sets one.
  - A fund's own `missing` lists the return fields it cannot fill (`ret.ytd`: no close in the prior year).
  - A fit whose driver did not move returns null with a reason.

## Build notes (step iv)

- **Migration draft `20261202001400_library_and_industry_boards.sql`: not applied.** The reviewer reads it first;
  the planner applies it after 1300.
- **Five tables: the four drafted above, with the reviewer's G and I, and `fund_refetches` (see the shape notes
  below).**
  - `library_versions`: keyed by (id, version). It holds the `version_row` fields (with `theme` and
    `target_label`) plus `engine_version`. Its
    checks: a forward row has a test, a `fails_when`, units and a history or its error; a tracker or slow row has
    neither test nor history. A keep-fixed trigger allows one change only: `superseded_by`, set once from null,
    to a later version of the same id (a foreign key).
  - `library_board` and `industry_board`: keyed by (date, pack_hash), with references to `briefs`. They are
    written once, and the job inserts with `on conflict do nothing`.
  - `release_first_prints`: keyed by (series, release_date), with `vintage_date = release_date` and a finite
    value. Written once.
- **Access.** `can_read()` for authenticated readers only. Anon reads nothing and the browser writes nothing.
  `test_demo_access.py` lists the five tables among the shared tables (unfilled until they are written).
- **Tests:** `tests/test_migration_1400.py`.

## Build notes (shapes, with steps iii and iv)

The planner moved these into the (iii)+(iv) push, so the migration draft and the three fixtures are final once.

- **Labels from code (the front end's (a) and (c)).** The page maps nothing:
  - Every entry has a `theme`, one of `rates_policy`, `inflation`, `dollar_commodities`, `credit`,
    `equity_leadership` or `volatility`. The validator refuses any other value. The theme is stored on
    `library_versions` with `target_label`, so a change to either is a new version. The board gives the theme as
    `{id, label}` (`library.THEMES`).
  - `target_label` says what the claim measures: "2-year Treasury yield", "XLE vs SPY", or a tracker's series.
  - Every regime bucket is `{id, label, detail}`, for example "hikes priced" with its full definition. The same
    shape is used in `by_regime` and in `regime_today`.
  - `superseded_versions` is renamed `superseded_count`.
  - Every trigger in `last5` and `open` has a `state`:
    - `scored`;
    - `open`: the window has not closed;
    - `pending`: the window has closed and the target value is missing, and `reason` says which.
  - Each panel has a `base_label`: "all CPI release days" for a surprise entry, otherwise "all sessions with data".
- **Words for the thresholds (the planner's 2, the reviewer's VIX item).** Each kind has one unit
  (`library.KIND_UNITS`; the features' units are in `FEATURE_WORDS`), and the toml value is written in that unit.
  `spec_text` reads, for example, "the HYG/IEF ratio fell 3% or more over 20 sessions" and "VIX rose about 22% or
  more in a day". A log change is shown as e^x − 1; no frozen value changed.
  `test_every_threshold_is_in_its_series_unit` checks every condition the library uses against its series.
- **The slot rule (the reviewer's 3).** The cases are chosen by `library.chain_dates`: every firing whose window
  has closed, kept after `min_gap`, whether scored or not. So a trigger whose target value is missing for good
  keeps its slot. It is listed under the panel's `unscored` with a reason, and a later firing inside its `min_gap`
  is not a new case. The rule is the same in both panels. `history_test.run`, which serves the owner's
  principles, keeps its own rule and its golden outputs.
- **A reading's age (the reviewer's 4).** A tracker or slow reading and its `with` value carry `asof` (the close
  the value was stored for, before any carry) and `stale` (older than 5 sessions). Today's reading of a forward
  entry carries `carried_from` while the engine carries a FRED value forward (at most 3 sessions). After that the
  value is null with a reason.
- **`basis_stale` (the planner, on the depth answer).** A failed re-fetch of an industry fund after a split or
  dividend is recorded in `fund_refetches`, the fifth table in draft 1400, which is insert-only. The nightly save
  then tries that fund again each night (one EODHD call per stale fund, normally none) until a re-fetch succeeds.
  The industries board shows the fund with `basis_stale = {since, reason}` from `store.stale_funds(day)`. The day
  and the pack are never affected. Before migration 1400, nothing is recorded. Since 2026-12-05 the stored reason
  is the fixed "history not re-fetched after a split or dividend" (the error is in the run log); a row recorded
  before then may carry the error in brackets, and is never rewritten.
- **A fund target's missing close inside a window.** The engine (`analogs.forward_returns`, which is shared and
  golden-tested) counts the window over the fund's own closes, so the window ends one session later. Only a close
  missing at the trigger itself makes the trigger `unscored`. This is left as it is.

## Build notes (step v)

- **Nightly, `mca boards --today "$DAY"`** (`mca/boards.py`). It is the step after the retime in `daily.yml`, last
  of the work. It has `continue-on-error`, a 5-minute limit and no model key, and `test_gate` pins its place.
  - Nothing is written for a day not saved complete, or before migration 1400.
  - The day's first prints are appended from the pack's own surprise table: the same ALFRED reading, with no extra
    request.
  - Both boards are then written once for (day, pack_hash), from `load_panel(industry=True)`.
  - Each part is isolated: a failure is logged and the others still run. The pack and its hash are unchanged
    (tested).
- **By hand (manual.yml), in this order, dispatched by the planner:**
  1. `probe-industries --day D`: read-only, one bulk request.
  2. `industry-history`, then `industry-history --write`: the 16 funds' lookup rows and history (16 EODHD calls)
     and DFII10, SAHMREALTIME and DFEDTAR (3 FRED calls). Stored values are never changed.
  3. `firstprints`, then `firstprints --write`: ALFRED, one request per series per year from 1996, so about 31 × 4
     free calls. Stored ones are kept.
  4. `library-versions`, then `library-versions --write`. No provider calls. Each version's history is frozen at
     `added` and written once. The dry run shows which entries would freeze and which still wait. It also sets
     `superseded_by` on an older version when a newer one is added.
- **Before the backfills,** the nightly boards still write. Entries whose series are not stored yet (the surprise
  entries, the JETS, KRE and XHB targets) are listed under the board's `missing`.

### The reviewer's four items (2026-12-02), with step (v)

1. **Evaluable span** (`library.span_start`, `in_span`). A firing before the target's or benchmark's first valid close
   (plus one session for the prior close) is not a case at all, so it is neither scored nor unscored. JETS, listed
   2017-10-02, has no unscored slots before then.
2. **Stretched windows** (`history_test`, extended path only). A close window that covers more than h+2 panel
   sessions for h closes is unscored, with the reason "the {t} window covers {n} sessions for {h} closes (a halt or
   a gap in the provider's closes)". A single missing close (h+1) is still scored, as before. The owner's `run()`
   is unchanged: the golden outputs are byte-equal.
3. **The freeze guard** (`library.freeze_refusal`, `depth_gaps`). A forward version is frozen (by hand only since
   the follow-ups below) only when every series its history reads reaches back to its expected start:
   - **Close and macro series:** from `DEPTH_FLOOR` (1996-01-01), or from the series' own first day if that is
     later (`FIRST_DATES`: fund inceptions; DFII10 and T10YIE from 2003-01-02; DFEDTARU and DFEDTARL from
     2008-12-16). The tolerance is 10 days.
   - **DFEDTAR:** needed from the floor, and only when the floor is before 2008-12-16, the day it ended.
   - **First prints:** from `FIRST_PRINT_FLOOR` (1996-01-01). The tolerance is 62 days, one monthly release.
   - **What a series is read for:** its conditions, target, benchmark and regime blocks (`stored_series`). VIX is
     the close if it is stored, otherwise VIXCLS.

   An entry that fails gets no row that night. It is listed in the board's `missing` as "history not backfilled
   yet: <series> starts <date>, expected <date>" (or "<series> not stored, expected from <date>"). Nothing is ever
   frozen partly. Trackers and slow entries have no history to freeze (their rows are written by hand too, below).

   The nightly step ran this before the library board (`done["library_versions"]`). It no longer writes a version
   row: see "Follow-ups after go-live". If the live store is shallower than the table expects, nothing freezes and
   the board says why. That is a safe failure, and the table changes only in a reviewed commit.
4. **A malformed re-fetch** of an industry fund (any exception, not only SourceError) is recorded as a failed
   re-fetch, and the fund shows `basis_stale`. It never raises out of the save. For a pack name, anything other
   than a SourceError still raises.

### How `added` is set

`added` stays the pre-registration close (2026-12-02 for the first entries) and is never moved. The freeze is
computed later from data up to `added` only, and only once the depth check passes. Counting the days between
`added` and the freeze as in-sample would mislabel days that are genuinely out of sample.

### Follow-ups after go-live (2026-12-02)

- **The nightly step never writes a library_versions row** (the planner and the reviewer: a freeze is permanent,
  so it is a deliberate act). `mca boards` calls `library_versions` with `write=False` only to list each forward
  entry not frozen yet in the board's `missing` as "history not frozen yet" (`boards.NOT_FROZEN`), whether or not
  it would pass the guard. It writes both boards. Tracker and slow entries read the stored series directly, so their
  readings are on the board before their version rows exist. Only the manual `library-versions --write` writes a
  version row (tracker, slow, and forward entries that pass the guard), after the planner has read its dry run. A
  second `--write` changes nothing.
- **Daily completeness.** Each daily condition, target and benchmark series needs at least `DAILY_MIN` (200)
  values on the panel's sessions in each full calendar year to `added` (partial first and last years are skipped):
  "<series> values in <year>: n, expected at least 200". The dry run prints, for each such series, its fewest
  values in a full year, so the threshold is checked against the live store before anything freezes.
- **Recency covers regime series too.** Only ended series (`RECENCY_EXEMPT`: DFEDTAR and `HISTORY_ONLY_SERIES`)
  are exempt; a stale T10Y2Y, DGS2, HYG, IEF or T10YIE would freeze wrong regime labels for the last days.
- **Units on readings.** Each tracker or slow reading, and its `with`, carries `units` from
  `library.DISPLAY_UNITS`: stock_bond_corr_60d is "correlation" (a 60-session coefficient from −1 to 1), T10YIE is
  "%", and T10Y3M and SAHMREALTIME are "pp". A display series without units fails a test.
- **Where a surprise entry's history starts.** Its `spec_text` ends "; first prints available from <year>", the
  year of `expected_start` for its first-print series. ICSA is from 2009 and RSAFS from 2001; the others are from
  1996. A reader can see why its history is shorter than the others'. The year follows `FIRST_PRINT_STARTS`, which
  is set to ALFRED's actual first release before any surprise entry is frozen.

- **The current year's ALFRED request.** FRED refuses a `realtime_end` after its own today, which is the date in US
  Central time (400: "can not be after today's date"). The planner's first dry run, at 05:50Z, therefore got no
  2026 first prints. `boards.alfred_year` now clamps `realtime_end` to `fred_today()` (America/Chicago), and a year
  not started yet in Central time is no request. The pack's own fetch is unaffected: its `realtime_end` is the
  trading day, and a session closes at 21:00Z, when Chicago is already on that date. The nightly append makes no
  request.
- **The dry run's coverage line.** For each series it logs the earliest and latest release found and the count in
  each year, so the first-print starts are set from what ALFRED holds.
- **Per-series first-print starts** (`FIRST_PRINT_STARTS`). The dry run found no ALFRED vintages for ICSA before
  2009, or for RSAFS before 2001. Those series are expected from 2009-01-01 and 2001-01-01 (62-day tolerance), to
  be tightened from the per-year counts. Every other series is expected from 1996-01-01.
- **Recency and completeness** (`library.recency_gaps`, part of `freeze_refusal`). A frozen history can never be
  corrected, so a forward entry is also refused when either of these holds:
  - A series it reads has no value within 5 sessions of `added`. The reason reads "<series> last value <date>,
    expected within 5 sessions of added <date>". Regime series are checked too (see below); DFEDTAR, which ended
    in 2008, is not.
  - A first-print series fails one of two checks:
    - its latest release before `added` is more than 45 days old (monthly) or 10 days old (weekly: ICSA): "<series>
      first prints end <date>, expected within N days of added <date>";
    - a full calendar year, from its expected start to `added`, has fewer than 9 monthly or 40 weekly releases:
      "<series> first prints in <year>: n, expected at least m".

  These items join the same "history not backfilled yet: " list, separated by "; ".
- **One entry's depth check failing** (an unknown feature name) refuses that entry with "the history behind this
  claim could not be checked tonight" (`reason_key` "history_unchecked"; the error is in the run log, 2026-12-05).
  The other entries still freeze.

### Before the first-print write (2026-12-02)

The planner's dry run at 5ca16a3 (run 46826541966) found 1941 first prints and wrote none. The first release of each
series in ALFRED, from 1996 on, was:

| Series | First release | Count by year |
|---|---|---|
| CPILFESL | 1996-12-12 | 1 in 1996, then 12 a year |
| PAYEMS | 1996-01-19 | 12 a year |
| RSAFS | 2001-06-13 | 7 in 2001, then 12 a year |
| ICSA | 2009-05-28 | 32 in 2009, then 51 to 53 a year |

Each series has 11 in 2025.

- **`FIRST_PRINT_STARTS` is each series' first release** (the table above). The depth check expects first prints
  from these dates. The backfill requests no year before them, so there are no more 400 "does not exist in
  ALFRED" lines; that run sent 18 such requests.
- **A surprise entry's `spec_text`** ends "; first prints available from <Month YYYY>". The month matters: one
  print in December 1996 does not make CPILFESL available from 1996.
- **Each period once.** `surprises.first_prints` starts each request with no prior observation, so the first
  vintage in a year is taken as a release even when it only revises earlier months. With one request per year,
  that could store a false row in January: a period already released in December, dated the revision day. The
  shared function is unchanged, because the nightly pack uses it. `backfill_first_prints` keeps each period at
  its earliest release and logs "dropped as repeats: n". The 5ca16a3 counts, exactly 12 in each full year for the
  monthly series, suggest n is 0. A series' very first row is the first vintage of the first year requested. It is
  a release only if ALFRED's first vintage fell on a release day, so its date should be checked against the
  release calendar.
- **The dry run's sample**, per series:
  - what `value` means;
  - the first 3 and last 3 rows;
  - every gap between releases longer than 45 days (monthly) or 10 days (ICSA);
  - the rows on the planner's check days (`boards.CHECK_DAYS`).
- **The correlation reading has no unit** (`units` null). The other readings keep %, pp and bp.
- **When the nightly read of the stored versions fails,** every forward entry is listed in `missing` as "frozen
  histories not read tonight" (`boards.NOT_READ`), so none drops off the page. An entry whose version row cannot
  be computed is listed alone, as "tonight's version could not be computed" (`reason_key` "version_not_computed";
  the error is in the run log, 2026-12-05), and flagged in the nightly run's
  issues ("library version <id>: <Error>"); the others go on (in the manual --write as well). Any other failure in
  that step does not mark everything NOT_READ either: the frozen entries keep their scorecards and each forward
  entry not stored yet is listed as "history not frozen yet". A library.toml that cannot be loaded fails the
  library parts only; the industry board is still written.
- **The library-versions dry run shows the whole guard ahead of time.** A forward entry refused because its
  `added` date is not a stored close yet also logs "history checks in the stored data: …": its depth and recency
  findings, or "none failing". The reason on the board stays the date.

### The target range's history (2026-12-02)

The planner's library-versions dry run at f6ba422 (run 46834740737) gave every forward entry the same finding:
"DFEDTARU starts 2024-12-01, expected 2008-12-16; DFEDTARL starts 2024-12-01, expected 2008-12-16". Both series
were added to MACRO_SERIES after the backfill, so the nightly fetch first saw them FIRST_SIGHT_DAYS (730) back, and
no task fetched more. The policy regime (POLICY_PATH: DGS2 minus the target midpoint, DFEDTAR before 2008-12-16)
reads them, and every forward entry has the policy regime.

- **`mca macro-history --series DFEDTARU,DFEDTARL [--write]`** (manual.yml task `macro-history`) fetches each
  series' full FRED history in one free call and adds only the rows dated before its first stored value. A stored
  (series, date) is never changed, and a gap after the first stored value is left alone. The dry run logs, per
  series, FRED's count and range, where the store starts, and how many earlier rows it would add, with their first
  and last dates.
- **The other macro series the forward entries read** are DFEDTAR, DFII10, DGS10, DGS2, T10Y2Y, T10YIE and VIXCLS,
  regime blocks included. The depth check reads every one of them, and in that dry run only DFEDTARU and DFEDTARL
  fell short. T10Y2Y is read directly by the curve regime and is stored deep enough. DGS10 minus DGS2 is used only
  if T10Y2Y has no value at all. It is not in the dry run's daily coverage list because that list covers the series
  a test conditions on, targets or benchmarks against; regime series are checked for depth and recency only.
- **The pack does not change.** The pack reads DFEDTARU and DFEDTARL only in the conditions panel: the level on
  the day, its change over 63 and 252 sessions, and the 2-year yield minus the target midpoint. With two years
  stored, rows before that cannot reach any of these for a day today or later. A test builds the whole pack with and
  without the older rows and gets the same pack_hash. A stored pack and its pack_hash are write-once and are never
  rebuilt.
- **The library-versions dry run also prints the regime series' coverage** (the planner, 2026-12-02): after the
  gated daily series, each series only a regime block reads (T10Y2Y, DFEDTARU, DFEDTARL, DFEDTAR; HYG, IEF, DGS2
  and T10YIE are already listed where a test reads them) gets the same "fewest values in a full year" line, counted
  to its own last value (DFEDTAR ended on 2008-12-15) and marked "(regime series: not gated)". It is printed only:
  the freeze guard checks regime series for depth and recency, not DAILY_MIN.
- **The library-versions dry run lists each claim against its stored version** (the planner, 2026-12-05, P2v). Per
  current forward entry, recomputed on tonight's code: "<id> v<N>: n X, hits Y, hit_rate Z; " and one of "same as
  stored vN" (every CHECKED figure equal), "differs from stored vN (stored: n X, hits Y; tonight: n X', hits Y';
  differs: <each CHECKED figure that differs, stored -> tonight>)", or
  "not stored yet: would be frozen" followed by the comparison with the latest stored version of the id, if any. A
  stored version is recomputed on the first prints created at or before its `created_at` (as the nightly board reads
  it); one not stored yet on every stored first print (as `--write` would freeze it). It writes nothing, `--write`
  is unchanged, and the nightly step (no `forward`) prints none of it.
- **A change of method is a new version** (the planner, 2026-12-05, P2v). A change to the method by which a history
  is computed, with the claim unchanged, is made as a new version: a copy of the entry with only `version` changed.
  `library.load` refuses a version equal to the one before it in every `library.DEFINITION` field (kind, theme,
  statement, fails_when, test_spec, regimes, chain, steps: what defines the claim and its test; not `note` or
  `display`) whose `added` differs, so a change of method, note or display never moves the in-sample cutoff. The old version stays stored and readable; `library-versions --write` freezes
  the new one on that night's code. A reworded note needs no version: the board reads the note live from
  library.toml for an entry whose stored row has one, and the stored row keeps the note it was frozen with
  (test_the_board_rewords_a_stored_note_and_never_adds_one).

## First prints: the nightly fill and the freeze boundary (P3, the planner, 2026-12-03)

- **The fill.** After the day's own surprise items, the boards step appends the earlier releases the pack's page
  history read (`display.surprise_history.series[*].releases`, the last 24 of each series released that day), at the
  pack's 4-dp precision, through the same insert-only write (`on conflict (series, release_date) do nothing`; the
  table's trigger refuses any update or delete). A release no run stored (a missed night, a failed read, a release on
  a market holiday) is filled at the series' next release, before that night's board reads the table. No pack and no
  hash changes. Every night logs three lines, zeros included:
  "boards <day> first prints filled: N (SID date, …)",
  "boards <day> first prints differing from stored: K (largest gap X at SID date, period P)" (a pack or history
  value that differs at 4 dp from a stored row for the same series and period; a count only, nothing is
  overwritten), and "boards <day> first prints filled on a non-calendar day: M (…)" (stored as is, vintage-dated like
  every other row; "not checked (the release calendar was not read: <type>)" when the calendar read failed). If the
  table cannot be read, the day's own first prints are still written; the fill and its two checks are skipped, the
  three lines say so ("filled: skipped (…)", "not checked") and the night's issues list "first prints read: <type>".
- **The freeze boundary.** `library-versions --write` reads the first prints and the database clock T in one
  statement (`with t as (select now() …) … where created_at <= t`), freezes on exactly those rows, and stores every
  version row of the run with `created_at = T` (an explicit value; migration 1400 puts no constraint on the column
  beyond its default, and nothing else reads it with another meaning). Each forward history that reads first
  prints records how many of each series the freeze read, under `history.first_prints_read` (`{"CPILFESL": 191}`):
  not in CHECKED, never read by the page, absent on the 2026-12-02 versions (absent: no comparison). The board
  recomputes each frozen history on the rows created at or before its version's `created_at`; the since-added sample
  and any new freeze read every row.
- **Operating rule.** Never run `library-versions --write` while a Daily close, or any job that writes first prints,
  is running or queued (`boards.FREEZE_RULE`, in the command's help). In Actions, daily.yml and manual.yml share the
  `daily-close` concurrency group, so they never overlap; a run from a terminal is not serialised with them. The
  command refuses (exit 1) while a day saved in the last 40 minutes (complete or not: the next entry may recompute an
  incomplete day complete) has no library board for its pack.
- **`mca first-prints-freeze-check`** (manual.yml, read-only): for every stored version with a history, its CHECKED
  figures (a) on the rows its boundary admits, (b) on every row, (c) on complete data (the table plus what the fill
  would add from every saved pack, in memory), the rows (a) leaves out, and, for a version with no recorded count,
  the rows of its series created in the hour before its `created_at`. Each version ends with one line: "reproduces",
  or its findings ("filter changes inputs", "complete data differs (re-freeze candidate)", "filter does not
  reproduce the freeze", "N first print(s) created in the hour before the freeze: decide"). Exit 1 when (a) does not
  give the frozen figures, a row is listed in that hour, or a recorded count differs.
- **`mca first-prints-freeze-check --rounding`** (manual.yml, read-only; the planner, 2026-12-05: P2a): what two
  roundings would change, side by side: "prints rounded" (P2b: every first print to `surprises.PRINT_DP` (4) decimals
  where it is derived and where a stored one is read) and "prints and surprise rounded" (P2b': each surprise kept
  to PRINT_DP too and its typical the median of those, not rounded again, `surprises.sized`: a surprise of 0 is size
  0.0, at the stand-in, whatever the typical, and a typical of 0 gives no size). For every stored version with a
  history: its CHECKED figures frozen, as stored and under each rounding; "reproduces the freeze: prints rounded
  yes/no; prints and surprise rounded yes/no"; then per rounding "rounding changes nothing" or "rounding changes: "
  with each figure that moves, the days on which the conditions hold differently and the case dates dropped or added,
  and on its own line the days that become evaluable or null (said, not counted: no CHECKED figure counts evaluable
  days; P2b' gives a repeat against a zero typical size 0.0 where it was null). Each day is named with its kind and
  the unrounded operands (series, surprise, typical) of every release on it as stored: "residue surprise" (every
  |surprise| below `surprises.RESIDUE`, 1e-9: a repeat), "residue typical" (every release residue of one kind or the
  other; a typical below it means no size was measurable) or "real crossing" (any release that is not residue, or no
  operand to read: one repeat never hides another series' crossing on the same session). Then, on every
  stored first print, each release whose size under any of the three is within 0.01 of the bar of a `surprise:`
  condition of a checked version, or that a rounding moves across it (tested on every day, for every bar), with its
  kind; and per series the releases whose surprise prints as 0.0 with a non-zero size, and whose typical prints as 0.0.
  The last line counts the changes by kind for each rounding. Exit 1 when a rounding changes a frozen figure,
  whatever its kind, or moves a stored size across a bar; the kind guides the planner's ruling. P2b and P2b' are
  pushed only on the planner's reading of it on the live data.
