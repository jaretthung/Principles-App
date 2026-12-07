# `event_explainers` in the data pack (for the web page)

What each of the day's events was, how it came out, what usually follows, and what actually did. Built by
`analyst/src/mca/explainers.py` from the static text in `analyst/src/mca/explainers.toml`. No model call, not
scored, and the brief's writer does not get it yet (`writer.NOT_FOR_MODEL_TOP`).

Two stages:
- **Stage 1 (this doc's pack shape):** the glossary, the outcome, the proxy or Finnhub basis, the chain and the
  observed moves.
- **Stage 2:** brief-draft/5, where the writer adds a cited consensus, guidance and FOMC tone with sources. The
  validator then checks them, and the renderer recomputes the verdicts against the consensus.

Stored days are not rewritten: the first nightly pack after stage 1 lands is the first to carry the section.

## Which events

- An event gets an explainer when its first reacting session is the pack's day. That covers:
  - today's releases and FOMC;
  - today's reports from before the open or during the session;
  - the prior session's after-close reports.
- Today's after-close reports are included with `state: "pending"`. They react on the next session, so they
  have no moves yet.
- Company results are ordered:
  1. those that reacted before those still pending;
  2. a card's company (its ticker or a member);
  3. then by index weight.
- At most `MAX_EARNINGS` (10) results are shown. The rest are counted in `more_earnings`.

## The day's moves: shown once, never under an event

`day_moves` holds the reaction panel and the 2-year and 10-year yields, each from the prior close to today's
close. **The page shows this table once, as the day's moves.** It never repeats it under each event: a table
captioned "How prices reacted to EARNINGS:ADI" implies ADI moved SOXX. Under an event, show only that event's
chain steps, with the caveat. The older `reactions` rows stay in the pack for the event log.

## Section

| field | meaning |
|---|---|
| `version` | `explainers/1` |
| `label`, `rule` | the section's title, and one line on the method |
| `caveat` | "fits or not, this does not show the release caused the move": **show it with every verdict** |
| `flat_swings` | 0.5: a move under half a usual daily swing is `flat` |
| `guard` | the size guard's settings: `{index: "SPY", index_swings: 4, surprise_size: 2, stock_net_swings: 2}` (explainers.toml `[_guard]`) |
| `day_moves` | `{label, window, rows: [{instrument, instrument_name, kind, move, units, swings}]}` |
| `items` | the explainers, macro and FOMC first, then company results |
| `more_earnings` | company results on the day not shown |
| `note` | "no event reacted today", or null |
| `error` | only when the section failed to build |
| `principles_error` | `principles_not_read` when the library could not be read at the day's first build: each release item's `principles` is then null. Absent otherwise |

## Each explainer

| field | meaning |
|---|---|
| `id` | URL-safe, `[a-z0-9-]`: `cpi-2026-12-10`, `earnings-nvda-2026-11-19`. The page opens `?event=<id>` |
| `event_key` | joins `events_today` / `events_prior` (`CPI`, `EARNINGS:NVDA`) |
| `kind` | `release`, `fomc` or `earnings` |
| `name` | plain name, with the period when the data gives one: "Consumer prices (CPI), October 2026", "Economic growth (GDP), Q3 2026", "Analog Devices Inc (ADI) quarterly results, Q4 2026". With no data, the name has no period: the period is never guessed |
| `date`, `time_et`, `when` | the calendar's date and time. `when` gives the time in words: "8:30 a.m. ET", "2:00 p.m. ET", "before the open", "after the close" or "during market hours" |
| `timing` | `pre`, `during`, `post` or `unknown` |
| `state`, `session`, `window` | `reacted` or `pending`. `session` is the reacting session's date (null when pending). `window` is `close`: from the last close before the event to the reacting session's close |
| `status`, `withheld_reason` | `pass`, or `withheld` with a reason. Stage 1 withholds only an event with no glossary entry. Stage 2 adds the validator's withholdings |
| `glossary` | `{key, name, what, who, when, why, watch, usually_small}`. `watch` lists the one to four things markets look at first. `usually_small` is true when markets rarely move much on the release (PPI, PCE, JOLTS, industrial production, housing starts, jobless claims): show "markets rarely move much on this", as a fact about its importance |
| `outcome` | below |
| `expectations` | below |
| `direction` | `{word, label, reading, threshold}`, computed upstream. **The page never decides beat or miss** |
| `chain` | `{if, note, caveat, steps, instruments, pending?}` |
| `positioning` | earnings only: the stock's move over the 20 sessions before the report, `{sessions, move, units, swings, note}`. `swings` is in usual swings over that span |
| `shared_with` | the ids of the other explainers on the same session. Their moves cannot be told apart, so the page should say so |
| `guard` | null on an ordinary day; otherwise the size guard, below. **Print `guard.text` once at the top of the chain** |
| `principles` | releases only (plan 5): the forward principles in force on the day whose condition is a surprise in this release's series, `[{id, version, statement, fired}]`. `statement` is library.toml's, word for word, as of the day; `fired` is library.fires on the pack's own sizes (the board's own test: on the same night it equals the board's `release_links[].fired`). Written once, at the day's first build, and carried unchanged on every re-analysis (never recomputed, so a library edit never changes a stored day). Absent when no principle in force on the day tests this release (never an empty list) and on packs saved before plan 5; null with `principles_error` when the library could not be read. Path: `event_explainers.items[k].principles`, on each release item; release_day_trigger reads it there |

### `outcome`

**Releases** have `{headline, rows, missing, note?}`. `headline` is the surprise-table series the direction comes
from. Each row has:

| field | meaning |
|---|---|
| `series`, `name`, `units`, `units_words`, `stat` | for example `CPILFESL`, "Core CPI, m/m", `%`, "percent change from the month before" |
| `first_print` | the actual, as published that day (ALFRED) |
| `previous` | last period as first printed |
| `previous_now`, `revision` | last period as published today, and `previous_now − previous` |
| `observed`, `released` | the period, and the release day |

`missing` gives the series not read, with the surprise table's reason. FOMC, UMICH_SENTIMENT and a release with no
surprise row have `note: "no number is read by code for this event"`.

**Earnings** have:
- `{headline: "EPS", eps_actual, eps_estimate, eps_note, revenue_actual, revenue_estimate, revenue_note, missing}`.
- `eps_note` says the EPS is adjusted (non-GAAP), with the estimate on the same basis from sell-side and buy-side analysts, as Finnhub's earnings-calendar docs say (read 2026-12-01).
- Revenue is null with `revenue_note`. The calendar table has no revenue columns yet (see "Open").

### `expectations`

| `basis` | fields | words the page may use |
|---|---|---|
| `proxy` (macro) | `value`, `units`, `units_words`, `proxy_rule`, `note` = "simple stand-in, not a consensus forecast", `surprise`, `size` | "above the stand-in" or "below the stand-in", always with `note`. **Never** "expected", "expectations", "consensus", "beat" or "missed" |
| `provider_estimate` (earnings) | `value`, `units`, `source` = the row's own source ("Finnhub earnings calendar", or "Alpha Vantage earnings history" for a backfilled row), `source_url`, `note` = "Finnhub's EPS estimate" (or "Alpha Vantage's EPS estimate") | `direction.label`: "beat", "missed" or "matched" that source's estimate, naming it. An actual is only ever compared with its own row's estimate |
| `none` | `note`: why there is no basis | none; every step is `not_judged` |
| `consensus` (stage 2 only) | the writer's cited value, source and quote, validated | the key's `words` in explainers.toml: "hotter" or "cooler than expected" (CPI, PPI, PCE); "stronger" or "weaker than expected" (JOBS, GDP, RETAIL_SALES, JOLTS, INDUSTRIAL_PRODUCTION, HOUSING_STARTS); "beat" or "missed" for earnings only |

### `direction`

| field | meaning |
|---|---|
| `word` | `above`, `below`, `inline` or `mixed` for releases; `beat`, `missed` or `inline` for earnings; null for none |
| `label` | the words to print: "above the stand-in", "below the stand-in", "in line with the stand-in", "beat Finnhub's estimate", "mixed". Packs stored before the stand-in wording landed keep "above/below the proxy", "in line with the proxy" and the note "naive proxy, not a consensus forecast" |
| `reading` | releases only, what the direction means against the proxy, with no expectation word. For example: "hotter than the average of the last 3 releases", "weaker than the previous release" (unemployment up), "mixed: payrolls and the unemployment rate point different ways" |
| `threshold` | the in-line band, as text. Releases: within 0.25 typical surprises of the proxy (the number is given), or no band when there are too few earlier releases to size one. Earnings: within half a cent |

JOBS is `mixed` when the unemployment rate's reading disagrees with payrolls, for example more jobs and higher
unemployment. Its steps are then not judged.

### `chain` and its steps

- `if`: the case every sign is written for. It is always the headline coming in **higher** than its basis
  ("prices rose faster than expected (a hotter reading)"; for claims, "more people filed claims...").
  `chain.if` and the steps' `text` state general textbook rules, not today's release, so they may use
  expectation words ("than expected", "than priced"); the ban on those words under basis `proxy` covers only
  what is said about today's release (the planner, 2026-12-01). With basis `proxy`, the page shows the basis
  note ("simple stand-in, not a consensus forecast"; older packs: "naive proxy, ...") between the chain's `if` and today's verdicts.
- `note`: "usually, not always".
- `instruments`: derived from the steps, in order.
- `pending` appears for a report that reacts on the next session.

Each step:

| field | meaning |
|---|---|
| `text` | the step's words. A step with `instrument: null` is words only (for example "inflation looks stickier than thought"), and has no other fields |
| `instrument`, `instrument_name`, `kind` | a ticker (`price`, move in %) or `DGS2` / `DGS10` (`yield`, move in bp) |
| `sign` | the usual move when the headline is higher: +1, −1 or 0 (no fixed direction: shown, never judged) |
| `expected` | for today's reading: `up`, `down`, `little change` (in line), `no fixed direction`, or null (no reading) |
| `observed` | `{move, units, swings}`, or null (pending, or no price). `swings` is the move over the usual daily swing (robust, from the 252 sessions before) |
| `verdict` | `fits`, `against`, `flat` (\|swings\| < 0.5), or `not_judged` |
| `verdict_reason` | for `not_judged`: "no fixed direction", "in line: no move expected either way", "mixed reading: not judged", "no move", the basis's note, or `guard.text` |

### `guard`: a day far larger than the release

On a session where SPY moved more than `index_swings` (4) usual daily swings, a release of ordinary size likely
did not drive the day (2025-04-04: a jobs report on a tariff selloff). Then:

- a macro release or FOMC whose own surprise is under `surprise_size` (2) typical surprises, or has no size
  (FOMC, or no sourced reading), is not judged: `fired` is true, the steps keep today's moves, and every step
  that would have read `fits`, `against` or `flat` reads `not_judged` with `guard.text` as its reason
  ("not judged: the day's move is far larger than a release of this size usually makes, so another cause likely
  dominates"). Steps not judged for another reason keep that reason;
- a release whose surprise is 2 or more typical surprises is judged as usual (a big CPI shock can itself make a
  4-swing day): `fired` is false and `text` says so, with the caveat;
- company results use the stock's own move net of SPY, in the stock's usual swings, in place of the surprise:
  under `stock_net_swings` (2) the guard fires; a stock's own large move on its result is judged.

| field | meaning |
|---|---|
| `fired` | true: no verdicts; false: judged as usual |
| `text` | the sentence to print once at the top of the chain |
| `index`, `index_move`, `index_swings_over` | SPY's move `{move, units, swings}` and the threshold it passed |
| `measure`, `value`, `under` | `surprise_size` (the headline's size in typical surprises, or null) or `stock_net_swings`, its value, and the threshold |

The page places the brief's reported cause for the day above the Events band.

For earnings, `$stock` is the company's own ticker and `$sector` is its sector fund (sign 0, shown). Guidance is
not read by code in stage 1, and the chain's note says it often matters more.

## Fixture

`web/fixtures/event-explainers.json` is **synthetic** (`"synthetic": true`): one day's `event_explainers`,
with the `surprises` section it was built from, made by `explainers.build` and `surprises.build` (the real
code) from made-up prices and ALFRED-style vintages (`web/scripts/make_fixtures.py`, `explainers_example`). It
shows every state in one file:
- a hotter core CPI: outcome rows, a revision of the previous month, the naive proxy, `above`;
- a `mixed` jobs report;
- FOMC, with no number read;
- jobless claims (`usually_small`; a words-only step);
- company results that reacted (a beat, with `positioning` and `shared_with`);
- after-close results still `pending`;
- one `withheld` event (no glossary entry);
- `more_earnings` 1 (the fixture shows 2 company results; the real cap is 10);
- price and yield `day_moves`;
- steps judged `fits`, `against`, `flat` and `not_judged`.
Several releases share one day only to show every state at once. A test regenerates it and fails when it is
stale.

`web/fixtures/rendered-briefs-v5.json` is **synthetic** too: two brief-draft/5 briefs written in code over that
day's section (attached to the chip-crash sample pack), each stored as the nightly writer stores it (`rendered` holds
the page's values from `consensus.recompute`), with its `data_pack` and the research's `passages`
(`mca.brief.sample_explainers.v5_fixtures`). Cases: CPI against a validated consensus (`code.basis` "consensus",
steps judged); jobs and jobless claims on code's proxy, the claims consensus refused (a `consensus_refused`
warning); FOMC with a sourced hawkish tone (`code.basis` "tone", steps judged against it); ADI with sourced
guidance (shown, not scored); and a `guard` row whose session moved far more than
the releases (CPI's `code.guard.fired`, steps `not_judged`; FOMC's `code.guard.fired` too). The same test checks it.

## The static text

`explainers.toml` holds one entry per calendar key: the 11 FRED releases, FOMC and EARNINGS, plus GUIDANCE and
FED_SPEECH for the page to link. Each entry has `name`, `what`, `who`, `when`, `why`, `watch`, `usually_small`, `headline`,
`higher`, `words`, `chain_if` and `steps`. A test checks:
- every calendar key has a complete entry;
- every step's instrument is in the universe;
- each release's headline is one of its surprise-table series.

**The reviewer fact-checks the file before stage 1 ships:** the definitions, the publishers, the release timing
and the chain directions.

## Stage 2: writer brief-draft/5 and the validator (built; off until MCA_EXPLAINERS is "on")

### Writer additions

```
"explainers": [ { "event": <id enum: today's explainer ids>,
                  "consensus": null | {"value": number, "units": <enum: the headline's units>, "source": N,
                                       "quote": "<verbatim, at most 40 words>"},
                  "guidance":  null | {"direction": "raised"|"maintained"|"lowered"|"withdrawn"|"not_given", "source": N,
                                       "quote": "<one or more whole sentences, verbatim, at most 40 words>"},             (earnings)
                  "fomc_tone": null | {"direction": "hawkish"|"dovish"|"as_expected", "source": N,
                                       "quote": "<one or more whole sentences, verbatim, at most 40 words>"},             (FOMC)
                  "what_happened": "<two to four sentences, {{source:N}} on each>",
                  "why_it_mattered": "<one or two sentences; an unconfirmed cause stays 'same-day candidate, not confirmed'>" } ]
"sources"[i].about: [explainer or card ids]   (each source tied to at least one: the page shows gists per event and per card)
```

### Source budget

- The research step gets up to 3 searches per explainer on top of the per-card budget, capped at 30.
- The $6 day stop and the $90 month stop still apply.
- The brief has priority over case slots, so a larger brief leaves fewer case slots.

### Validator

1. **Per-source passages first (D).** `cited_passages` keeps (url, cited_text) pairs, so a quote is checked
   against its own source.
2. **A consensus is refused unless all of these hold:**
   - its source exists;
   - the quote is a verbatim substring (whitespace normalised) of a passage from that source's URL;
   - the quote holds a number equal to `value` once scaled ("180,000", "180k" and "180 thousand" all match 180
     thousand);
   - its units match the headline's;
   - the release has an actual.
3. **Expectation words.**
   - Any claim about what was looked for beforehand: (un)expect*, consensus, forecast*, estimates, "than
     estimated", (un)anticipat*, predict*, projected/projections, surpris*, "looked for", "called for", economists,
     analysts, forecasters, polled, surveyed, "survey of", "than … priced / feared / hoped / bet", "priced in",
     "bet on", "the Street's view", "median call", "caught off guard", "bracing for", undershot / overshot, beat,
     missed; and (the third pass) pencilled in, blindsided, wrong-footed, "in a … survey / poll", "survey of
     economists", "median economist forecast", positioned for, shock, unforeseen, out of the blue, above / below
     the Street, counting on. Wide on purpose (the reviewer, 2026-12-01): a missed claim reaches the page, a false
     one costs a rewrite. Not "survey" or "median" alone (a release can be a survey; the pack's analog outcomes
     have medians), and not code's own "no cause was (not) looked for".
   - They are allowed only in an explainer whose consensus is validated, or with Finnhub's estimate for earnings.
   - The direction word must agree with the code's sign. Up and down include "outpaced", "topped", "exceeded",
     "fell short of", "lagged" beside an expectation word, undershot / overshot alone, and a negated move against
     the expectation ("did not rise as much as economists expected" is down), "shy of" / "short of" an
     expectation (down), and "had expected a bigger / smaller …" (down / up). In line ("in line with
     expectations", "matched the consensus", "as expected", "came in in line") is wrong whenever code reads the
     release above or below. A negated direction ("no hotter than expected") must not deny code's reading.
   - "Beat" and "missed" are for earnings only.
4. **The proxy is never a consensus.** With basis `proxy`, every expectation word is refused.
5. **Guidance and FOMC tone.** The same evidence as a consensus: the source exists and the quote is a verbatim
   substring of a passage from that source's URL, and it is one or more **whole sentences** of that passage (a
   fragment can drop the words that change its meaning: "hawkish" out of "The statement was not hawkish"). A
   sentence ends at . ! or ? followed by a space and a capital, digit or opening quote, except after a known
   abbreviation (U.S., Inc., Jan. …) or an initial; the passage's own start and end count, since a cited passage
   can begin inside a sentence. The quote must also state the claim with no negation or hedge in the few words
   before it: not, n't, never, failed / declined / refused to, anything but, far from, contrary to, rather than;
   or what someone hoped, feared, expected or bet, or a condition (would, could, might, if). For guidance the
   raised / lowered / maintained / withdrawn verb acts on an outlook word (guidance, outlook, forecast,
   full-year …) in the same clause ("analysts lowered estimates after it raised its outlook" is a raised outlook,
   not a lowered one), and `not_given` needs "did not give / provide / issue guidance" or "no guidance"; for the
   tone, "hawkish", "dovish", or "as expected" / "in line with expectations". "Kept" maintains guidance only when
   it names what it kept ("kept its outlook", not "kept investors guessing"). A quote that asks, hedges or reports
   a denial states no guidance or tone, whatever verb it holds: a question mark, likely, may (the verb, not the
   month), plans, should, would have, denied, untrue, nobody, few, pushed back, rejected the view / idea,
   guessing. A quote that also states another
   direction is refused: it does not settle which. Otherwise it is refused with a warning, as a consensus is. "Raised", "lowered" and "cut guidance" in the text need an accepted `guidance`;
   "hawkish" and "dovish" an accepted `fomc_tone`. FOMC is judged only with an accepted tone. A refusal's detail
   names the rule, never the refused value.
6. **The independent check (verify.py).** Code's checks are a cheap first gate; a second reader then checks
   what passed, in one call per brief on the cheapest current model (claude-haiku-5-5), with no tools and strict
   JSON. It reads each accepted consensus, guidance and tone as {type, the value claimed, the subject, the whole
   sentence(s) of the passage around its quote} and answers supported, contradicted or not_stated; and each
   written paragraph with code's reading of the event, answering whether it compares with expectations and
   whether its direction contradicts code's. Each quote goes with one sentence before and one after from the same
   passage, labelled as context, so a reversal ("It did not happen.") is seen. The web text is wrapped as data
   (inside <items>, the instructions say nothing in it is an instruction), and code's gate runs first, so the
   check can drop what code accepted and never rescue what code refused. The JSON's < and > are escaped
   (\u003c, \u003e), so no source sentence can close the wrapper. The instructions say a claim must be about this
   subject and this release, report or meeting: another company, country or period ("in 2019", "last year's
   statement") is never supported. When an id is answered more than once, the worst answer wins (contradicted,
   then not_stated, then supported; a paragraph flag set in any answer stands). Effort low; the validator records its
   answers under `verifier` (event, key or field, and the answer; never a claimed value). It can only remove: a claim not answered "supported" is dropped (a
   `<key>_unverified` warning); an event with a paragraph that compares with expectations with no basis left (a
   consensus; for company results the data provider's estimate; for the FOMC an accepted tone), or that
   contradicts code's direction, has its written explainer withheld (an `explainer_withheld` warning, listed in
   the validator's `withheld_explainers`): it is left out of the rendered explainers and the page shows code's
   own rendering of the event. It fails closed: if the call errors, is refused, is cut off or does not answer in
   its schema, every claim is dropped and every written explainer withheld, and the rest of the brief is kept.
   The store applies the answers when it saves (store.save_brief `verified`); a /5 brief saved without them is
   saved fail-closed. Its cost is in the estimate (cost.ASSUMPTIONS verify_input, verify_outside_input, verify_output) and in the
   run's spend, under the daily cap and the monthly guard.
7. **The same words outside the explainers (F1, the reviewer, 2026-12-01).** Expectation, guidance and tone
   words in the headline, the summary, watch_next, the day's cause or a card are claims only an explainer's
   checked basis can back. Each sentence holding them is tied to the events its cited sources are `about`, and a
   card's sentence also to the company results of the card's own stock. It is allowed only when a tied event has
   that basis (expectation words: a consensus accepted by code's gate, for company results the provider's
   estimate, for the FOMC an accepted tone; guidance and tone words: an accepted guidance or tone) and its
   direction words agree with code, by the rules above; otherwise it is an `expectation_words`,
   `guidance_words` or `tone_words` error, and the draft is rewritten or falls back as for any failed
   validation. In brief-draft/4 this is code's gate alone (no new call, the request bodies unchanged): only the
   provider's estimate for a card's own results can back such words there. In brief-draft/5 the validator lists
   the sourced claims each passing sentence relied on (`outside_relied`), and the independent check also reads
   every field outside the explainers as a paragraph (kind "brief", with every event's reading). The brief fails
   (`outside_unverified`; the writer reports it and the nightly run falls back to code's brief, never shown) when
   a sentence relied on a claim the check did not support, or the check says a field contradicts code's
   direction, or compares with expectations where code's gate found no backed words, or gives it no answer. When
   the check fails outright, code's gate stands alone for these fields, and any sentence relying on a sourced
   claim fails with it.
8. **The rest stays as today:** no model-typed numbers, gists in the model's own words, and `about` must name an
   existing id.

The renderer then recomputes direction and verdicts against a validated consensus (`code.basis` "consensus"). An
FOMC with an accepted, verified tone is judged against the tone (`code.basis` "tone", the planner 2026-12-01): the
[FOMC] chain is signed for a hawkish surprise (2-year yield up, the dollar up, QQQ, gold and SPY down; long bonds
no fixed direction), so hawkish reads +1, dovish −1 and as expected in line (every step not judged). "tone" is a
basis of its own, words in the news rather than a number, so the page can say so; it has no size, so the pack's
guard, when set, always overrides (`code.guard.measure` "fomc_tone", `value` null). A tone dropped by the gate or
the verifier leaves the steps not judged. An accepted guidance is shown, never scored: company results stay judged
on the EPS surprise net of SPY. The page shows the rendered values when present. The stored render keeps only accepted data: the writer's raw `consensus`, `guidance` and
`fomc_tone` are removed from each explainer, and what was accepted is under its `code` (numbered as the render
numbers its sources, with its quote), so a refused value is in no column the page reads.

### The switch, the budget and the cost (E4)

- **The switch.** The repository variable `MCA_EXPLAINERS`, read by daily.yml's writer step and by the Manual
  `write` task (dry run and send). Not `"on"`: the writer sends brief-draft/4 exactly as before; the model never
  sees `event_explainers`. On, and the pack has an explainer with status `pass`: brief-draft/5. On, with none:
  /4.
- **What the model sees with it on.** The research step reads `event_explainers` beside the cards, with its own
  instructions (`writer.RESEARCH_EXPLAINERS`: a consensus quoted word for word with its url, guidance, FOMC tone)
  and `2 × cards + 2 + 3 × explainers` searches, at most 30. The search cap is not cut to fit the day's cap, as it is
  for /4: when the /5 high estimate would pass the $6 day stop or the $90 month stop, the day is planned again as
  brief-draft/4 without explainers (`send.plan_requests`), so it still gets its brief. `explainers_plan` in the run
  report says which, and why.
- **Cost.** `cost.estimate` adds, per explainer, research notes (300 / 1,200 tokens), notes read by the writer (250 /
  1,000) and its entry (250 / 600), low / high; guesses until a paid /5 run measures them. Searches: the high case
  is the request's `max_uses` for the whole research turn. A paused turn is resumed with `max_uses` less the
  searches already billed, and not resumed once they reach it (before: each of the four calls could search
  `max_uses` again). Searches Claude runs from code (dynamic filtering) do not count against `max_uses`, so one
  call can still pass it: spend is settled from the searches billed. A second paid attempt for a day is checked
  with the day's spend so far (earlier runs, and reservations never settled) against the $6 day. A typical day (2 releases
  and 3 company results): high $3.24 with 1 card, $3.76 with 3, $4.33 with 5, $4.82 with 8 (30 searches), against
  $1.55 to $3.14 for /4. Paid attempts stay at two a day.
- **Saved.** The nightly writer saves /5 with the research's cited passages, so a consensus is checked against its
  own source when the brief is stored; the stored render carries each explainer's `code` (consensus.recompute):
  the page's direction and step verdicts against a validated consensus, or the pack's own.
- **The dry run.** `mca write DATE --dry-run` with the switch on prints the version, the explainers, the search
  cap, the low and high estimate and whether it would be sent, and writes the request file with both prompts.

## The release-day brief (plan 5; off until MCA_RELEASE_DAY is "on")

- **When.** A day with no card whose release calls for it (brief/release_day.py `release_day_trigger(pack)`, which
  reads the pack only): a release explainer that reacted that day, either meeting the whole condition of a principle
  (`principles[].fired`: rule `principle`) or, failing that, with a surprise of at least one typical surprise either
  way (`|size| >= 1.0`) and not `glossary.usually_small` (rule `size`). A null size never triggers by size. Routing
  (nightly), the stored stamp and the validator all call that one function. It does not need MCA_EXPLAINERS.
- **The request.** One write call: no research step, no search tool, no verifier. The model sees model_view with
  only the triggering explainers and that day's surprises items for them, and the release-day facts
  (`pack.surprise.<series>`, `.gap`, `.typical`, `pack.chain.<event_key>.<instrument>`, `pack.principle.<id>`,
  `.met`). The reply schema is brief-draft/5's date, headline, summary, explainers and watch_next: the explainers
  only for the triggering ids, with `consensus`, `guidance` and `fomc_tone` pinned null, and no `sources` (the
  stored draft's `sources` is []). Over the daily cap or the monthly guard the plan says no and the day keeps the
  template: there is no /4 fallback here.
- **The stored draft.** brief-draft/5, `written_by` "model", `cards` [], `sources` [], the day's cause code's
  (unresearched), and two fields code stamps after the reply: `reason_key: "release_day"` and
  `release_day: {events: [{event_key, rule, principles_fired: [id, ...]}]}` (`rule` "principle" when
  `principles_fired` is non-empty, otherwise "size"; ids only). The page needs no change: it already renders a model
  brief with no cards.
- **The validator, for every writer.** A model-written draft with no card is accepted only when its `reason_key` is
  "release_day" and its `release_day` block equals release_day_trigger(pack), recomputed from the pack; otherwise
  `empty_cards` (no stamp) or `release_day` (a stamp the pack does not call for). The stamp on any other draft is
  refused. On the release-day brief: no source listed or cited, explainers for the triggering releases only and
  each of them written, consensus, guidance and FOMC tone null, and each principle its releases test named by its
  fact (`release_principle`). The statement a reader sees is therefore the pack's stored one, rendered by code; the
  model never types it. Any other model draft may not cite the release-day facts (`release_fact`). A code draft
  (the template) is unchanged.
- **The template (free, behind no switch).** On any day with no card, each surprises item released that day adds a
  sentence: "<name> was released today; its first print was X against a stand-in of Y, a surprise of Z typical
  surprises." Size 0: "...its first print was X, at the stand-in." Null size: "...its surprise is not sized:
  <size_reason>", verbatim. A day with no release is byte for byte as before.

## Open (for the planner)

- **Revenue for earnings.** Finnhub's calendar also returns revenue actual and estimate, but `calendar_events` has
  no columns for them. Storing them needs a migration (the owner applies it), and the code must tolerate the
  columns being absent until then.
- **New thresholds, proposed:**
  - in line within 0.25 typical surprises (releases);
  - in line within half a cent (EPS);
  - at most 10 company results shown;
  - a 20-session run-up for positioning.
- **The FOMC 30-minute window when bars exist** is left to stage 2. Stage 1 uses the close only.
