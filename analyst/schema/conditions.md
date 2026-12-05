# `conditions` in the data pack (for the web page)

Where growth, inflation, policy and pricing, the curve and credit stood on the pack's day. Read-only and free,
built by `analyst/src/mca/conditions.py`. It is not scored, not a forecast, and not given to the brief's writer
(`writer.NOT_FOR_MODEL_TOP`).

| field | meaning |
|---|---|
| `version` | `conditions/1` |
| `label` | "Conditions on the day" |
| `asof` | the pack's day |
| `rule` | one line on the sources: show it as the panel's note |
| `units` | what `reading`, `change_3m`, `change_12m`, `observed` and `known_from` mean |
| `blocks` | in this order: `growth`, `inflation`, `policy` ("Policy and pricing"), `curve`, `credit`; each `{block, label, rows}`, so the regime reads in one glance |
| `missing` | `{series, name, reason}` for each series with no value: "not stored", "no value within 3 sessions of the day", "no value known by this day", "fetch failed tonight" (the exception is in the run log; a section saved before 2026-12-05 says "fetch failed: <ExceptionType>"), or "not fetched (stored data only)" |
| `error` | only when the section could not be built at all |

Each row:

| field | meaning |
|---|---|
| `series`, `name` | the FRED id and a plain name. `DGS2-target_mid` is derived: the 2-year yield minus the fed funds target range's midpoint |
| `units`, `kind`, `freq` | the level's units; `kind` `pct` (changes in %) or `diff` (changes in the level's units); `freq` `d`, `w`, `m`, `q` |
| `level` | the value on the day |
| `observed` | the date the value is for (a monthly series: the first of its month) |
| `known_from` | the date that value became known. For a revised series, when FRED published that vintage; it can be weeks after `observed` |
| `source` | `ALFRED` (revised series, as published by the day's close) or `stored` (market series, on or before the day, carried at most 3 sessions) |
| `change_3m`, `change_12m` | over 3 and 12 months (monthly), 1 and 4 quarters, 13 and 52 weeks, or 63 and 252 sessions; null when the history is shorter |
| `reading` | one plain line, only where the level's meaning follows by arithmetic or definition; else null. Show it under the level |

Readings, all of them:

- `T10Y2Y`, `T10Y3M`: below 0, "the curve is inverted"; above 0, "the curve slopes up".
- `DGS2-target_mid`:
  - below 0: "the market prices cuts over two years";
  - above 0: "prices hikes over two years";
  - at 0: "no change priced".
- `DFF`: inside or outside the target range.
- `NFCI`: below 0, looser than average; above 0, tighter than average.
- `PCEPILFE`: the 12-month rise above, below or at the Fed's 2% goal.
- `A191RL1Q225SBEA` (real GDP, q/q annualised): output grew, shrank, or was unchanged in the latest quarter.

Show a row's `observed` and `known_from` beside the level, so a monthly figure is never read as today's.

## Series

- Growth:
  - `PAYEMS` (thousands);
  - `UNRATE`;
  - `ICSA` (weekly);
  - `INDPRO` (%);
  - `RSAFS` (%);
  - `A191RL1Q225SBEA` (quarterly).
- Inflation:
  - `CPIAUCSL` (%);
  - `CPILFESL` (%);
  - `PCEPILFE` (%);
  - `T5YIE`, `T10YIE`, `T5YIFR`.
- Policy and pricing:
  - `DFEDTARU`, `DFEDTARL`;
  - `DFF`;
  - `SOFR`;
  - `DGS3MO`, `DGS2`;
  - `DGS2-target_mid`.
- Curve:
  - `T10Y2Y`;
  - `T10Y3M`.
- Credit:
  - `BAMLH0A0HYM2`, `BAMLC0A0CM`, `BAMLC0A4CBBB`;
  - `NFCI` (weekly).

(%) marks a `pct` series. Revised series are read from ALFRED as of the day, one request per series in the daily run
and in evaluation packs, so a replay of an old day shows what was knowable then. The ALFRED probe (run
46466596997) found FRED adds a release's vintage on the release day for each of these, except GDP once in twelve;
`known_from` shows the actual date. A re-analysis from stored data (`mca analyse`) fetches nothing and keeps the
stored panel. Without a FRED key the revised series are listed in `missing` as "not fetched".

Market series are stored daily (`MACRO_SERIES`). A series the store has never held is fetched from two years back
on its first run, so its 12-month change is there from the first day.
