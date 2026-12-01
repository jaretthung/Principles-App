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

## Terms

"Any use or redistribution of the data must include a citation to the GDELT Project and a link to this website
(https://www.gdeltproject.org/)" (https://www.gdeltproject.org/about.html, read 2026-12-01). Every page or
brief that shows a news-coverage number shows the citation.

The pack's `news.citation` field is an object, not free text with a link in it:

```json
{"text": "The GDELT Project", "url": "https://www.gdeltproject.org/"}
```

`text` is the name to show; `url` is always an `https://` URL. It is `gkg.CITATION`, and a test checks the shape.

## Needed from the build session (files this change does not edit)

1. `jobs.update_macro`, behind the existing `news` switch: call `gkg.coverage(days)` in place of
   `gdelt.coverage()`, with `days` = the last 3 UTC days up to the run's day. The 6:15 pm ET run is 23:15 UTC, so
   today has 23 hourly files, over the 20 needed. That is 72 files a night, about 20 seconds. Store with
   `macro_long(cov.rename(columns=lambda c: f"news:{c}"), gkg.SOURCE)`. The attrs contract is the same as before
   (`missing`, `refused`), plus `not_covered` and `days`. The log line's topic count is `len(gkg.THEME_MAP)`.
2. `pipeline.news_status`: count topics from `gkg.THEME_MAP`, not `gdelt.TOPICS`. Add `not_covered`
   (`list(gkg.NOT_COVERED)`) and `citation` (`dict(gkg.CITATION)`, the object above) to the pack's `news` section, and say in the note
   that the topics in `not_covered` are not measured at all. Their absence from flags means nothing.
3. Baseline: the check needs 20 to 30 days of history (`checks.py` news_spike: `min_z_history=20`,
   `min_pct_history=30`). Once, as a manual task: `mca gkg <30 days ago> <yesterday> --write`, 720 files, a few
   minutes. A `manual.yml` option `gkg` with args is the build session's.
4. Front end: show `citation` wherever a news-coverage number or flag appears.

`gdelt.py` and its `TOPICS` can stay as they are: once (1) is in, the nightly job no longer calls them.
