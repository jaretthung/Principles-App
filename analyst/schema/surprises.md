# `surprises` in the data pack (for the web page)

How far each of the day's tracked releases landed from a naive proxy, in typical surprises. It is built by
`analyst/src/mca/surprises.py`. It is not scored, it is not a consensus forecast, and the brief's writer does not
get it (`writer.NOT_FOR_MODEL_TOP`). Show it beside the day's events and their stored reactions (`reactions`,
joined on `event_key`).

| field | meaning |
|---|---|
| `version` | `surprises/2` (`/1` had no `surprise_units` or `kind`; stored days keep it) |
| `label`, `rule` | the section's title, and one line on the method to show as its note |
| `proxy_note` | "simple stand-in, not a consensus forecast": **always show it next to the stand-in** (older packs: see below the tables) |
| `items` | one row per series of each tracked release on the day |
| `missing` | the same keys as an item's first seven, plus `reason` and `kind`. The reasons, with their kind: "no vintage dated the release day" (FRED was late; `no_release_vintage`), "too few earlier prints for the stand-in" (`no_proxy`), "fetch failed tonight" (`fetch_failed`; the exception is in the run log; a section saved before 2026-12-05 says "fetch failed: <ExceptionType>"), "not fetched (stored data only)" (`not_fetched`); a reason added later and not yet listed reads `other` (never a failed section). Tell them apart by `kind`, never by the words of `reason` |
| `note` | "no tracked release today", or null |

Each item:

| field | meaning |
|---|---|
| `event_key` | JOBS, CPI, PPI, GDP, PCE, RETAIL_SALES, JOBLESS_CLAIMS, JOLTS, INDUSTRIAL_PRODUCTION or HOUSING_STARTS |
| `series`, `name`, `units` | the FRED series and what its headline is. For example, PAYEMS is "Payrolls, monthly change" in thousands |
| `surprise_units` | the unit of `surprise` (and `typical`): "% points" when `units` is "%" (a difference of percentages), else the same as `units` |
| `stat` | `level`, `change` (in units) or `mom` (% month on month) |
| `observed`, `released` | the period the release is for, and the release day |
| `first_print` | the headline as published that day. A change is against the prior period as published that same day |
| `previous` | the prior period's headline as first printed (its own release day) |
| `previous_now`, `revision` | the prior period's headline as published on this release day, and `previous_now` minus `previous`: the release's revision of last period. Null when the vintage lacks it |
| `proxy`, `proxy_rule` | for a level, "previous first print"; for a change, "mean of the last 3 first prints" |
| `surprise` | `first_print` minus `proxy`, in `surprise_units`, kept to 4 decimals before anything is read from it (P2b', 2026-12-05: float residue of the stand-in's mean is never a surprise). Its sign gives `direction`; exactly 0 is "at the stand-in" |
| `direction` | "above the stand-in", "below the stand-in" or "at the stand-in". **Use only these words for the sign**, never "good", "bad", "beat" or "miss" |
| `typical` | the median absolute surprise over earlier releases (from about 8 years of vintages), each kept to 4 decimals; the median itself is not rounded again (stated to 4 decimals). Null below 12 |
| `size` | `surprise` / `typical`: "1.8 typical surprises". 0.0 when `surprise` is 0, whatever `typical` (at the stand-in); null when `typical` is null, or 0 with a non-zero `surprise`. Packs stored before P2b' keep their figures, including a size computed from float residue (a "surprise 0.0" with a non-zero size): show as stored |
| `n_history` | how many earlier surprises `typical` is from |
| `size_reason` | null when `size` is given; else why not, in the reader's words: "N earlier releases, 12 needed", or "most earlier releases came in exactly at the stand-in, so there is no typical surprise to measure this one against" (`typical` 0). Print it as stored. On every item from 2026-12-03; packs stored before then lack the key |
| `size_reason_key` | null when `size` is given; else the stable key of `size_reason`: `too_few_releases`, `typical_zero` or `sized_elsewhere`. Match on it, never on the text. Additive (2026-12-05, P2b'); packs stored before then lack it |

Packs stored before the stand-in wording landed keep the older words: "naive proxy, not a consensus forecast", "above/below/at the proxy", "too few earlier prints for the proxy", and the `size_reason` "most earlier releases came in exactly as expected, so there is no typical surprise to measure this one against"; the keys and `kind` values are unchanged.

Since `surprises.OBS_BACK` reached the default branch (the push that added this paragraph; its date is that commit's
in git log) the table's ALFRED read (and the page history's copy, `display.surprise_history`) takes observations from
a year before the 8-year window, so a release inside the window whose period began before it counts, as it does in
the stored first prints the library sizes from. Packs saved before then, whatever date the code was written, read
observations from the 8-year mark only: their `typical`, `size` and `n_history` (and the history's `n_earlier`) can
differ slightly from the stored history's for the same release. Their `first_print`, `proxy`, `surprise` and
`direction` are the same. Nothing recomputes a stored pack.

UMICH_SENTIMENT is not tracked: FRED does not always carry the preliminary print on its release day. The daily
run and evaluation packs read ALFRED, one request per series. `mca analyse` fetches nothing and keeps what the
day's run stored.
