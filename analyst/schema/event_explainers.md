# `event_explainers` (design draft, not built)

The owner's ask: say what each event was, whether it came in above or below expectations, what usually follows,
and what actually happened, not only how markets reacted. Every event on the day becomes one explainer with
five parts:
1. **What it is:** a static glossary entry.
2. **What came out:** the first print, the previous value, and its revision.
3. **Versus expectations:** a cited consensus, else the naive proxy.
4. **The textbook chain:** a static mechanism.
5. **What actually happened, and did it fit:** computed in code.

Parts 1, 2, 4 and 5 are in the pack, code only, with no model call. Part 3's consensus and the prose come from
the writer, in brief-draft/5, and are checked by the validator. The renderer then recomputes part 5's verdicts
against the consensus direction.

## Which events

- Every macro release and FOMC decision in `events_today`.
- Earnings, when the company is a card's instrument or member, or a cause candidate. That covers `events_today`, and
  `events_prior` when the report came after the prior close and today's session is the first to react.
- One explainer per (event_key, date). Its id is `<event_key>@<date>`, for example `CPI@2026-12-10` or
  `EARNINGS:NVDA@2026-11-19`.

## Pack shape: `event_explainers`

```
{ "version": "explainers/1", "label": "What happened, and what it usually means",
  "flat_swings": 0.5,
  "items": [ <explainer> ... ],
  "note": null | "no tracked event today" }
```

Each explainer:

| field | meaning |
|---|---|
| `id`, `event_key`, `kind` | the id as above; `kind` is `release`, `fomc` or `earnings` |
| `name`, `date`, `time_et`, `timing` | from the calendar. `timing` is `pre`, `during`, `post` or `unknown` (stats/events.timing) |
| `session` | the date of the first session that traded on it (the next session for `post`) |
| `glossary` | `{key, what, who, when, why}`: static text. Glossary keys: the event key with the ticker dropped for earnings, plus `GUIDANCE` and `FED_SPEECH` for the page to link |
| `outcome` | `{headline, rows:[{series, name, units, stat, actual, previous, previous_now, revision, observed, released}]}`. `actual` is the first print as published that day (ALFRED). `previous` is the prior period as first printed. `previous_now` is the prior period as published today. `revision` is `previous_now − previous`. For earnings: `{eps_actual, eps_consensus, eps_source: "finnhub", revenue: null}` |
| `expectations` | `{basis, proxy, consensus}`. `basis` is `consensus`, `proxy` or `none`. `proxy` is the surprise table's row, with `note: "not a consensus forecast"`. `consensus` is null in the pack, except for earnings (Finnhub's EPS estimate, a real consensus with its source named). The rendered brief fills it from the writer's cited consensus |
| `direction` | `above`, `below`, `inline` or null: the headline's actual against the basis. `mixed` for JOBS when payrolls and the unemployment rate disagree (stronger payrolls with higher unemployment) |
| `chain` | `{key, if, steps:[...], caveat: "usually, not always", instruments:[{id, name, kind: price|yield, sign, why}]}`. `sign` is the usual move for a reading **above** expectations: +1, −1, or 0 (no fixed direction, shown but never judged) |
| `observed` | `{window, moves:[{id, move, units, swings, expected, verdict}], shared_with:[ids], judged_against}`. `window` is `close`, or `30m` for FOMC when bars exist. `move` is in % for a price and in bp for a yield. `swings` is the move over the instrument's usual daily move. `expected` is sign × direction. `verdict` is `fits`, `against`, `flat` (|swings| < 0.5) or `not_judged` (sign 0, direction null or mixed, or no move). `shared_with` lists other explainers on the same session: their effects cannot be separated, and the page must say so. `judged_against` is `consensus`, `proxy` or null |

The verdicts in the pack use the proxy direction, or Finnhub's consensus for earnings. The rendered brief
recomputes them when a validated consensus exists, and the page shows the rendered ones when present. A verdict
is never computed from the market move itself, so FOMC is judged only when a cited source calls the decision
hawkish or dovish relative to what was priced.

## Writer: brief-draft/5 additions

```
"explainers": [ { "event": <id enum: today's explainer ids>,
                  "consensus": null | {"value": number, "units": <enum: the headline's units>, "source": N,
                                       "quote": "<verbatim, at most 25 words>"},
                  "guidance":  null | {"direction": "raised"|"maintained"|"lowered"|"withdrawn"|"not_given", "source": N},   (earnings only)
                  "fomc_tone": null | {"direction": "hawkish"|"dovish"|"as_expected", "source": N},                          (FOMC only)
                  "what_happened": "<two to four sentences, prose rules as today, {{source:N}} on each>",
                  "why_it_mattered": "<one or two sentences; a cause not established stays 'same-day candidate, not confirmed'>" } ]
"sources"[i].about: [explainer or card ids]   (required: each source tied to at least one)
```

Source budget: the research step gets up to 3 searches per explainer on top of today's per-card budget, capped
at 30, with 8 to 15 sources with gists on a day that has events. The $6 day stop and the $90 month stop still
apply. A larger brief raises brief_high, which leaves fewer case slots. That is noted, not changed.

## What the validator needs

1. **Per-source passages.** Today `cited_passages` keeps only the text. It must keep (url, cited_text) pairs,
   so a quote can be checked against its own source.
2. **A consensus is refused unless all of these hold:**
   - its source N exists and was among the searched URLs;
   - `quote` is a verbatim substring (whitespace normalised) of a cited passage from N's URL;
   - the quote contains a number that equals `value` once the units are scaled ("180,000", "180k" and
     "180 thousand" all match 180 thousands; "0.3%" and "0.3 percent" both match 0.3 %);
   - `units` match the headline's units;
   - the release has an `actual`.

   A refusal rejects the draft and the writer retries, as with today's rules.
3. **Expectation words.**
   - "expected", "expectations", "consensus", "forecast", "estimate", "beat", "missed", "topped", "fell short",
     "better or worse than expected" and "hotter or cooler than expected" are allowed only in an explainer
     whose event has a validated consensus, or a Finnhub consensus for earnings.
   - The direction word must agree with the code's sign: "above expectations" needs actual > consensus.
   - "beat" and "missed" are for earnings only. Macro uses above or below expectations, and hotter or cooler
     than expected for the inflation keys, because "beat" is ambiguous for unemployment or prices.
4. **The proxy is never consensus.** With basis `proxy`, any expectation word in that explainer is refused. The
   renderer always prints the proxy with "not a consensus forecast".
5. **Earnings and FOMC words.** "Raised", "lowered" or "cut guidance" needs a `guidance` with a source.
   "Hawkish" or "dovish" needs a `fomc_tone` with a source.
6. **Everything else stays as it is:**
   - no model-typed numbers (the consensus number lives in the structured field, and the renderer prints it
     with its source);
   - gists stay in the model's own words with no figures, and the quote is the only verbatim text;
   - `about` must name an existing explainer or card id.

## Glossary and chains (draft text, to be hand-checked)

All chains below are for a reading **above** expectations; a reading below reverses every sign. Every chain is
"usually, not always".

**JOBS: Employment Situation.**
- *What:* the monthly count of jobs added or lost (nonfarm payrolls, from a survey of employers), the
  unemployment rate (from a survey of households), and average hourly earnings.
- *Who and when:* the Bureau of Labor Statistics, usually on the first Friday of the month at 8:30 ET, for the
  month before. The two previous months' payrolls are revised in each release.
- *Why:* the clearest read on the labour market, which is half of the Fed's mandate and a driver of wage
  inflation.
- *Chain:* stronger hiring → the economy is seen running hotter → the market prices fewer or later rate cuts →
  the 2-year yield rises most → the dollar firms → gold and long bonds fall. Stocks have no fixed direction:
  good news can be bad news when inflation is the worry.
- *Instruments:*
  - 2-year yield +, TLT −, UUP +, GLD −;
  - SPY 0, XLF 0 (shown, not judged).
- *Headline:* payrolls. *Mixed* when payrolls and the unemployment rate both come in above expectations, or both
  below (stronger hiring with higher unemployment, or the reverse).

**CPI: Consumer Price Index.**
- *What:* the monthly change in prices of a fixed basket of consumer goods and services. Core excludes food and
  energy, and markets watch core month on month most.
- *Who and when:* the Bureau of Labor Statistics, around mid-month at 8:30 ET, for the month before. Seasonally
  adjusted figures are revised once a year.
- *Why:* the first full read on inflation each month, and the Fed sets rates to bring inflation to its 2% goal.
- *Chain:* hotter prices → the market prices fewer cuts or more hikes → the 2-year yield rises, the 10-year
  less → the dollar firms → gold, long bonds, and long-duration growth stocks fall → stocks usually fall.
- *Instruments:*
  - 2-year yield +, TLT −, UUP +, GLD −, QQQ −;
  - SPY − (usually).
- *Headline:* core CPI m/m.

**PCE: Personal Income and Outlays (PCE prices).**
- *What:* the monthly change in the prices of what households buy, from the national accounts.
- *Who and when:* the Bureau of Economic Analysis, near the end of the month at 8:30 ET, for the month before.
- *Why:* the Fed's 2% goal is stated in PCE prices, and core PCE is the trend gauge it watches most. It is often
  less surprising than CPI, because forecasters can estimate it from CPI and PPI.
- *Chain:* as CPI, usually smaller.
- *Instruments:* 2-year yield +, TLT −, UUP +, GLD −, QQQ −, SPY − (usually).
- *Headline:* core PCE m/m.

**GDP: Gross Domestic Product.**
- *What:* growth in the inflation-adjusted value of everything the economy produced in a quarter, expressed as
  an annual rate.
- *Who and when:* the Bureau of Economic Analysis, quarterly. The advance estimate comes about a month after
  the quarter ends, then second and third estimates in the next two months.
- *Why:* the broadest measure of growth, though markets often know much of it already from monthly data.
- *Chain:* faster growth → yields rise → the dollar firms → small caps and cyclicals usually do better than
  defensives → long bonds fall.
- *Instruments:*
  - 2-year yield +, 10-year yield +, TLT −, UUP +, IWM +;
  - SPY 0.
- *Headline:* real GDP q/q annualised.

**RETAIL_SALES: Advance Monthly Retail Trade.**
- *What:* the monthly change in sales at stores, online sellers and restaurants. It is in dollars, not adjusted
  for prices.
- *Who and when:* the Census Bureau, around mid-month at 8:30 ET, for the month before, revised in the next
  releases.
- *Why:* a timely read on consumer spending, the largest part of the economy.
- *Chain:* stronger sales → stronger consumer demand → yields rise → the dollar firms → consumer discretionary
  stocks usually rise → long bonds fall.
- *Instruments:*
  - 2-year yield +, TLT −, UUP +, XLY +;
  - SPY 0.
- *Headline:* retail sales m/m.

**FOMC: Federal Open Market Committee decision.**
- *What:* the Fed's rate-setting committee sets the target range for the federal funds rate and explains it in
  a statement.
- *Who and when:* eight scheduled meetings a year. The statement comes at 2:00 p.m. ET and the chair's press
  conference at 2:30 p.m. Projections ("the dots") come in March, June, September and December, and the minutes
  three weeks later.
- *Why:* the policy rate anchors every other rate. Markets move on how the decision, statement and projections
  compare with what futures already priced, not on the decision alone.
- *Chain:* more hawkish than priced (a higher path of rates) → the 2-year yield rises → the dollar firms →
  long-duration growth stocks and gold fall → stocks usually fall.
- *Instruments:* 2-year yield +, UUP +, TLT −, QQQ −, GLD −, SPY − (usually).
- *Judging:* only with a sourced `fomc_tone`. The window is 30 minutes when bars exist, else the close.

**EARNINGS: a company's quarterly report.**
- *What:* the company's profit per share (EPS) and revenue for the quarter, and often guidance for the next
  quarter or year.
- *Who and when:* the company itself, before the open or after the close. Consensus is the average of analysts'
  estimates (here Finnhub's EPS estimate). Reported "adjusted" EPS may differ from the GAAP figure.
- *Why:* a stock's price reflects expected future profits, so what moves it is the result against consensus,
  the guidance against consensus, and how much the stock had already run up into the report (positioning).
- *Chain:* results above consensus → the stock usually rises, but guidance often matters more (a beat with
  lowered guidance often falls) → a large company can move its peers and its sector fund the same way.
- *Instruments:*
  - the stock +;
  - its sector fund 0;
  - peers 0.
  - Positioning, shown: the stock's move over the 20 sessions before the report, in usual swings.
- *Judging:* the stock against the EPS direction, and against the guidance direction when it is sourced. When
  the two disagree, the verdict is `not_judged` and the page shows both.

**Other keys**, glossary only at first, with chains to follow:
- PPI, JOBLESS_CLAIMS, JOLTS, INDUSTRIAL_PRODUCTION, HOUSING_STARTS, UMICH_SENTIMENT;
- GUIDANCE and FED_SPEECH, for the page to link.

## Build order (after tonight's run, local first)

1. Pack, code only:
   - `explainers.py` with the static glossary and chains;
   - the outcome rows from the surprise table's vintages, adding `previous` and `revision`;
   - observed moves and verdicts.
2. Writer brief-draft/5: the schema, the prompt, and the larger source budget.
3. Validator: the per-source passages, and rules 2 to 5 above.
4. The renderer's consensus recomputation.
5. The front end builds from this doc.
