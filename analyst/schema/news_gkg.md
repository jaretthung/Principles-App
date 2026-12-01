# News coverage from GDELT GKG files (replaces the DOC API)

The DOC API (`data/gdelt.py`) answers HTTP 429 every night. `data/gkg.py` reads the same news from GDELT's
15-minute Global Knowledge Graph files and counts topics by **theme code**. Sources and dates are in that
module's docstring.

## What is measured

Per UTC day, the 24 files stamped on the hour (every 4th of 96). For each topic: the percent of records read
that carry any of its codes. A day with fewer than 20 files read has no value; it is never filled in.

| topic | GKG theme codes | was (DOC phrase topic) |
|---|---|---|
| inflation | ECON_INFLATION | inflation |
| federal_reserve | EPU_POLICY_FEDERAL_RESERVE | federal_reserve |
| trade_policy | EPU_CATS_TRADE_POLICY, ECON_TRADE_DISPUTE | tariffs (no tariff theme exists) |
| oil_price | ECON_OILPRICE | oil_supply (no supply theme exists) |
| debt_ceiling | EPU_CATS_DEBT_CEILING_GOV_SHUTDOWN | us_treasury_debt |

Not covered by GKG themes (no theme of their own; none is approximated): recession, export_controls, taiwan,
ai_spending, bank_stress.

Measured 2026-11-30 (`mca gkg 2026-11-30`, dry run): 24 of 24 files, 24,517 records, 6 seconds. inflation
2.63%, federal_reserve 0.41%, trade_policy 0.45%, oil_price 1.05%, debt_ceiling 0.31%.

Stored as macro series `news:<topic>` with source `gdelt_gkg`. No `news:%` rows were stored before (checked by
the planner, 2026-12-01), so the measure does not mix with the DOC API's share of articles.

## A UTC day is stored only once it has ended

The nightly run starts around 22:15 UTC, when the day's UTC files are 22 or 23 of 24. Stored values never change
(insert-only), so a share stored then would miss the last hour or two for good. The planner's decision
(2026-12-01): `jobs.update_news` stores a UTC day only once it has ended, or once all 24 of its files were read
(`jobs.news_day_closed`); the 20-file rule still applies to a closed day. The nightly window
(`jobs.news_days`) is the run's day, the two before it, and back to the previous trading day, so the next run
stores the day whole (a Friday by Monday's run; a day before a holiday too). `mca gkg --write` follows the same
rule and lists what it left out in `not_stored_open`.

For the run's own pack, the open day's shares are used in memory only (the news-spike check reads them), and the
pack's news section says so:

```json
"provisional": {"files_read": 22, "files_expected": 24, "stored": false}
```

`provisional` is `null` on a day whose shares come from the store. The note adds: "Today's shares are
provisional: N of 24 hourly GDELT files were read before the UTC day ended; they are not stored, and the next
run stores the whole day."

## Terms

"Any use or redistribution of the data must include a citation to the GDELT Project and a link to this website
(https://www.gdeltproject.org/)" (https://www.gdeltproject.org/about.html, read 2026-12-01). Every page or
brief that shows a news-coverage number shows the citation.

The pack's `news.citation` field is an object, not free text with a link in it:

```json
{"text": "The GDELT Project", "url": "https://www.gdeltproject.org/"}
```

`text` is the name to show; `url` is always an `https://` URL. It is `gkg.CITATION`, and a test checks the shape.

## Writing never changes a stored value

`mca gkg ... --write` inserts only: a `(series, date)` already stored is left as it is. It refuses, printing why
and returning 2 before fetching anything, when either:
- the store lacks the two methods below (today's `upsert_macro` is `ON CONFLICT DO UPDATE` and would overwrite), or
- any stored `news:` series has a source other than `gdelt_gkg` (`gkg.foreign_sources`). The DOC API wrote the
  same names (`news:inflation`, `news:federal_reserve`) with source `gdelt`; GKG shares are a different measure.

A file GDELT redirects is not followed (a missing slot). Any failure while reading a file (a bad or encrypted
zip, corrupt compressed data) makes that slot missing and counts none of its records; only a 403 or 429 stops
the run.

## Needed from the build session (files this change does not edit)

Status 2026-12-01: items 0 to 2 are built, and item 3's `manual.yml` option `gkg` (args as for `mca gkg`; dry
run unless `--write`). The baseline run itself and item 4 remain. The nightly step (`jobs.update_news`) stores
nothing while any stored `news:` series has another source, and logs which.

0. In `store.py`, for PgStore and CacheStore:

   ```python
   def insert_macro_if_absent(self, df: pd.DataFrame) -> int:
       """New macro rows only: a stored (series, date) keeps its value and source. Returns rows sent."""
       x = df.copy()
       x["date"] = pd.to_datetime(x["date"]).dt.date
       return self._copy_upsert("macro_series", MACRO_COLS, self._rows(x, MACRO_COLS), ["series", "date"],
                                update=[])          # nothing to update -> "on conflict ... do nothing"

   def macro_sources(self, prefix: str) -> dict[str, set[str]]:
       """Each stored series whose name starts with `prefix`, and the sources its rows came from."""
       f = self._frame("select distinct series, source from macro_series where series like %s",
                       (prefix.replace("%", r"\%").replace("_", r"\_") + "%",))
       return {s: set(g["source"]) for s, g in f.groupby("series")} if not f.empty else {}
   ```

   Tests wanted: a stored row is unchanged after an insert with the same `(series, date)` and another value or
   source; a new row is inserted; `macro_sources("news:")` lists only `news:` series (an `_` in the prefix is
   not a wildcard).

1. `jobs.update_macro`, behind the existing `news` switch: call `gkg.coverage(days)` in place of
   `gdelt.coverage()`, with `days` = the last 3 UTC days up to the run's day (since widened back to the previous
   trading day, and the open day no longer stored: see above). That is 72 files a night, about 20 seconds. Store with
   `store.insert_macro_if_absent(macro_long(cov.rename(columns=lambda c: f"news:{c}"), gkg.SOURCE))`, not
   `upsert_macro`: a stored value is never changed. The attrs contract is the same as before
   (`missing`, `refused`), plus `not_covered` and `days`. The log line's topic count is `len(gkg.THEME_MAP)`.
2. `pipeline.news_status`: count topics from `gkg.THEME_MAP`, not `gdelt.TOPICS`. Add `not_covered`
   (`list(gkg.NOT_COVERED)`) and `citation` (`dict(gkg.CITATION)`, the object above) to the pack's `news` section, and say in the note
   that the topics in `not_covered` are not measured at all. Their absence from flags means nothing.
3. Baseline: the check needs 20 to 30 days of history (`checks.py` news_spike: `min_z_history=20`,
   `min_pct_history=30`). Once, as a manual task: `mca gkg <30 days ago> <yesterday> --write`, 720 files, a few
   minutes. A `manual.yml` option `gkg` with args is the build session's.
4. Front end: show `citation` wherever a news-coverage number or flag appears.

`gdelt.py` and its `TOPICS` can stay as they are: once (1) is in, the nightly job no longer calls them.
