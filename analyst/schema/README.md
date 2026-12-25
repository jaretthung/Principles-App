# Phase 2 brief: shapes

Two JSON shapes cross from the analyst to the reading view.

## 1. The draft (what the writer returns)

`brief-draft.schema.json` (JSON Schema 2020-12, generated from
`src/mca/brief/schema.py`). Every text field is prose with references where
numbers go; the writer never types a number or a date.

A typed number is rejected (rule `typed_number`, brief/numbers.py) whether in
digits or in words: with a unit ("three percent") or as a count ("three of the
eleven sectors", "a dozen stocks", "two days", "a three-day run"; "one",
fractions and "Magnificent Seven" are left alone). Index names, filing forms
and names in the pack keep their digits. A Treasury tenor or one of the
method's windows (`10-year`, `3-month`, `200-day`) is a name only directly
before its noun (yield, Treasury, note, bond, bill, rate, average, moving
average, correlation, window; "the 2-year and 10-year notes" too); "a 20-day
high", "a 5-year record" or a bare "the 10-year" is a typed number.

| reference | points at |
|---|---|
| `{{card:<id>.<path>}}` | a field of the card with that id, e.g. `{{card:size-acn.lead.detail.return}}` |
| `{{pack.<path>}}` | any field of the day's data pack; lists take `[field=value]` or `[N]`, e.g. `{{pack.glance[ticker=SPY].return}}` |
| `{{source:N}}` | entry N (from 1) of the draft's `sources` |

An optional `|format` picks how code writes the value: `pct` (+1.23%, with a
real minus sign), `pct1`, `share` (99.9%), `yield` (4.25%), `bp`, `abs_bp`,
`int`, `abs_int`, `about` (about 5: the default for expected counts, which are
estimates), `num1`, `num2`, `abs_num1`, `times` (3.2×), `one_in` (1 in 2,520),
`portion` (a part of a whole that can be negative: 62%, −20%),
`date` (June 26, 2026), `year`, `time` (2:05 p.m. ET, or "overnight"; the
value is a time with its zone), `text`, the direction words `dir`
(rose / fell), `updown`, `abovebelow`, and the combined formats that write a
signed percent with its direction word: `move` ("fell 2.15%"), `move1`,
`updown_pct` ("down 2.15%"), `higherlower_pct` ("2.15% lower"),
`abovebelow_pct` ("2.15% below"). `abs_pct` is only for a size that cannot be
negative (a typical day's move).

A field's kind (its default format) decides which formats it takes
(`refs.ACCEPTS`): a return takes `pct`, `pct1`, the direction words and the
combined formats, never `share`, `text` or `abs_pct`; a count never a percent.
A reference in a format its field does not take does not render. A field with
no default (a lead's `value`) takes any number format but `abs_pct`. A typed
direction word a few words before or after a change (or before any other
number), in the same clause, must match its sign.

A card's text references only its own card (`card:<its id>`; `pack.cards`
is refused in prose; rule `cross_card`).

**Whose number is it (fail closed).** Every value belongs to an instrument,
per field: a card's values to its instrument (a broken pair's to both
members), a pair's `return_a` to member a and `return_b` to member b, an
own-way card's `expected` to its driver; in the pack, a value under a record
with a `ticker` (`glance[ticker=SPY].return`, `sector_table[ticker=XLV].return`)
or under a key that is a ticker belongs to that ticker, and
`macro_glance.vix` to VIX. Other pack values (the flag count, a feature)
belong to no instrument. Text values (a time, a label) count like numbers. In
any sentence that carries an owned value:

1. every instrument named in the sentence must own a value in it (rule
   `unowned_name`), and every value's owner must be named *before* the value in
   that sentence (rule `unpaired_value`). A name is a name reference
   (`.display`, `.ticker`, a pair's `a`/`b`, a driver, a pack record's
   `.ticker`) or a ticker, fund, index or company name typed by hand, from the
   universe, the day's cards and pack and the stored instruments table ("SPY",
   "the S&P 500", "Health Care", "Apple"). A name after its value does not count.
2. no contrast or exclusion word anywhere in it (rule `contrast`): unlike,
   except, other than, rather than, not (and words ending in n't), whereas,
   while, than, versus/vs, peer(s), rest, others, every other, itself.
   Comparisons go in separate sentences, one instrument's numbers each.

In a card's own text, a sentence that names no instrument speaks for that card
and may carry only the card's own values (not its driver's `expected`, not a
member's return). Sentences end at `.`, `!` or `?` (and any closing quote or
bracket) followed by a space and a non-lower-case character; "the U.S. Every
fund" therefore splits, a false rejection accepted.

Known limits, which code cannot close: a company or instrument outside those
lists, or an implied subject ("the fund", "chipmakers"), is not recognised as
a name. The validator lists the capitalised words, other than a sentence's
first word and a few fixed ones (ET, U.S., Fed, Treasury ...), in sentences
with an owned value as `unverified_names` (not an error), and the writer's
evaluation harness counts them per brief for a person to read. Tickers of one
letter (V, F, C) are not matched when typed, so the writer names those by
reference (`{{card:<id>.display}}`) only.

A card is named in prose by `{{card:<id>.display}}` ("SPY and TLT", "PEP",
"market breadth"). Its raw `subject` ("SPY|TLT", "PEP:200d") is an id: a
reference to it, to `lead.subject` or to `members`, or to any value with a
`|` in it, does not render.

Each source may carry `"synthetic": true`, in test fixtures only; a live
brief never sets it. Titles and publishers do not say "(synthetic)".

**Cause time.** A card may carry `cause_time`, when its cause became public, as
data: `{"event": "<event_key>"}` (an event in the pack's `events_today` or
`events_prior`; the schema for a day lists the keys), or
`{"source": N, "at": "2024-10-23T16:05:00-04:00", "precision": "minute"}`
(`"precision": "day"` with a date when the source gives only a date). Give it
whenever `basis` is `reported`. Code compares it with the card's `timing` and
the pack's `session` (`src/mca/brief/cause.py`; cut-offs in
`stats/timing.py` RULES) and puts the verdict on the rendered card.

## 2. The rendered brief (what the reading view shows)

Sample data: `../fixtures/rendered-briefs.json`, built from the synthetic
market for the five days `web/fixtures/briefs.json` uses (hand-written drafts,
no model). Across the five: a cited cause, an inferred one, unexplained ones,
and a watch-next line with a value in it. Beside it,
`../fixtures/rendered-briefs-invalid.json` holds three briefs that must be
withheld (`withheld_because`: `render_problems`, a non-empty `problems` list;
`validator_errors`, rendered cleanly but `validator.ok` false;
`cause_after_close`, a reported cause timed after the close). The fixture
packs carry synthetic 5-minute timing, so cards show each timing status (ok,
small_move, unavailable, not applicable). Regenerate both
with
`python -c "from mca.brief import sample; sample.write_fixtures('fixtures/rendered-briefs.json')"`
from `analyst/`; tests fail if either goes stale (floats are compared within
1e-9, all text exactly).

The reasons the page says in its own words are in `../fixtures/reason-words.json`: every key a `data_quality` row can
have (`reason_keys`), the phrase its sentence begins with and each sentence the code writes for it, and the reasons of
a morning edition written by code. A change to one of them makes it stale and a test fails; regenerate it with
`python -c "from mca import reason_words; reason_words.write()"` from `analyst/`, then read the page's words for what
changed.

What each instrument is called and what kind it is are in `../../web/data/instruments.json`: every universe
instrument and every S&P 500 member, with its name, sector and sub-industry as public lists gave them on the day in
`read` (a stored day can be older than that) and the list each row came from. `listed` is the list's own spelling, which
is how a pack names a member outside the universe; `name` is the same name as a reader would write it. The names are
in `src/mca/listed_names.py`; the checks, the brief and the `instruments` table don't read them. Regenerate the file
with `python -c "from mca import names_file; names_file.write()"` from `analyst/`; a test fails if it goes stale.

**Pack hash.** `pack_hash` is `sha256:` plus the hex SHA-256 of the pack's
canonical JSON (sorted keys, no spaces, UTF-8). The analyst computes it once,
when it saves the pack (`briefs.pack_hash`, migration 20261129000400), and
copies the stored value into `rendered.pack_hash`; it is never recomputed to
compare, since a recomputed pack can differ in a float's last digit. Show a
brief only if `rendered.pack_hash` equals the stored hash of the pack you are
displaying with it.

```jsonc
{
  "synthetic": true,
  "version": "brief-draft/1",
  "briefs": [                      // newest first
    {
      "date": "2024-12-03",
      "pack_hash": "sha256:…",     // the stored hash of the pack (briefs.pack_hash)
      "draft": { ... },            // the draft as written (shape 1), kept so a brief can be re-rendered
      "rendered": {
        "version": "brief-draft/3",
        "date": "2024-12-03",
        "pack_hash": "sha256:…",   // the pack this was rendered from; must equal the stored one
        "headline":   [Segment],   // one sentence
        "summary":    [Segment],
        "watch_next": [Segment],   // may be []
        "written_by": "model",     // or "code" (the nightly writer's fallback); then fallback_reason says why
        "fallback_reason": null,
        "day_cause": {             // what drove the day, shown after the summary under its label
          "label": "What drove the day", "basis": "reported", "basis_text": "…",
          "cause_type": "government_policy", "channel_sourced": false, "via": ["rates"],
          "reported": [Segment], "channel": [Segment], "reading": [Segment],
          "reading_label": "Our reading, not confirmed by a source", "cause_fit": {…}
        },
        "cards": [                 // the data pack's order, one per pack card
          {
            "id": "volume-ktos",   // the pack card's id: join on it for the evidence panels
            "check": "volume", "label": "Volume", "subject": "KTOS",
            "display": "KTOS",     // the name prose uses ("SPY and TLT" for a pair)
            "ticker": "KTOS",      // null for a pair or the whole market (also null in the pack)
            "basis": "unexplained",           // reported | inferred | unexplained
            "basis_text": "No cause found",   // the label to show beside the cause
            "title":         [Segment],
            "what_happened": [Segment],
            "reported":      [Segment],   // may be []: every sentence cites a source or is a fact
            "channel":       [Segment],   // one sentence: how the cause reached the card; [] for none_found
            "channel_sourced": false,     // true: show it with `reported`; false: with the reading
            "reading":       [Segment],   // may be []: the writer's reading, shown under reading_label
            "reading_label": "Our reading, not confirmed by a source",
            "cause_type": "none_found",   // one of the 13 types below
            "relation_to_day": "no_day_driver",   // with_day | against_day | unrelated | no_day_driver
            "via": [],                    // data only, never shown as text: rates, dollar, oil, credit,
                                          // volatility, peer, index
            "cause_fit": {         // null unless basis is reported (or inferred with a cause_time)
              "verdict": "fits",   // fits | too_late | unclear | unchecked | stale | after_close
              "reason": "a cause before the open, and 65% of the move came overnight",
              "cause": {"from": "source", "source": 1, "label": "source 1", "precision": "minute",
                        "at": "2023-12-18T18:30:00-05:00"},   // or "date" for day precision
              "share_after": 1.0, "overnight": 0.65          // when the timing was checked
            }
          }
        ],
        "sources": [{"url": "...", "title": "...", "publisher": "...", "published": "2023-12-19",
                     "listed": 1,           // its number in the draft; the list is in first-cited order
                     "date": "2023-12-19", "date_status": "confirmed",   // live briefs only (shape change 8)
                     "synthetic": true}],   // synthetic: fixtures only
        "problems": []             // renderer problems; never publish a brief with any
      },
      "text_final": "...",         // the same brief as plain text, from the same render
      "validator": {"ok": true, "errors": [], "warnings": [], "unverified_names": [], "checked": {...}}
    }
  ]
}
```

A **Segment** is either plain text or a value code wrote:

```jsonc
{"text": " rose "}                                   // prose
{"text": "+2.70%",                                   // what to show
 "ref": "{{pack.glance[ticker=SPY].return}}",        // as the writer wrote it
 "path": "pack.glance[].return",                     // the field, list positions blanked
 "value": 0.02702,                                   // the raw value from the pack
 "format": "pct"}
{"text": "[1]", "ref": "{{source:1}}", "path": "source", "value": 1, "format": "source"}   // a citation: sources[value-1]
{"text": "[?]", "ref": "{{...}}", "error": "why it failed"}                                // only in a rejected brief
```

Joining every segment's `text` gives the plain sentence. A value segment can
be styled or given a tooltip from `path` and `value`; a `format: "source"`
segment links to `sources[value - 1]`.

**Cause-fit verdicts.** `too_late` and `after_close` on a `reported` card are
validator errors (the brief is withheld). `unclear`, `unchecked` (no
cause_time, or the move could not be timed) and `stale` (public before the
prior close) are warnings: show the brief, and say beside the cause that
the timing of the cause was not confirmed, with `reason`.

**Pack sections used here.** `session` {open, close, half_day, zone,
prior_date, prior_close} (Eastern times with the zone); `events_prior` (the
prior trading day's calendar events, e.g. earnings after that close); `news`
{topics, with_data_today, missing_today, note} says which news-coverage topics
had no data for the day, so a quiet news-spike check is not read as "nothing
spiked" when a topic was never fetched.

## Shape changes since 66bb00c

A running list for the reading view, newest last. Regenerate `web/fixtures`
from `../fixtures/` after reading it.

1. **d6cf0df: cause fit.** Draft cards take `cause_time` (above). Rendered
   cards gain `cause_fit` {verdict, reason, cause, share_after, overnight},
   null unless the basis is reported (or inferred with a cause_time). The pack
   gains `session` {open, close, half_day, zone, prior_date, prior_close} and
   `events_prior` (the prior trading day's events). The fixture packs now carry
   card `timing` in every status: ok, small_move, unavailable, and not
   applicable. The invalid fixtures gain a third brief, `withheld_because`:
   `cause_after_close`.
2. **92f8697: held-back tickers.** A `data_quality` row can now come from a
   failed history re-fetch after a split or dividend. Its `reason` says so,
   and its `return` may be null. Held-back names are left out of the checks,
   as before. Since 2026-12-05 that reason is the fixed "history not
   re-fetched after a split or dividend; adjusted closes are on the old
   basis" (before, the exception sat in brackets after "dividend"), and every
   row has `reason_keys`: one key per reason the row joins, in order, from
   `suspect_move_size` ("move beyond N% for a …"), `suspect_split_ratio`
   ("price ratio matches a common split"), `suspect_stale_volume` ("stale
   price with zero volume"), `no_close` ("no close today …"),
   `refetch_failed`, `held_back_by_saving_run` ("held back by the run that
   saved the day"), and since U-B1b `payout_not_applied` ("payout not
   applied: …") and `payout_not_confirmed` ("payout not confirmed: …", entry
   13), and since U-B2b `close_not_confirmed` ("close not confirmed: …",
   entry 13, `price_corrections`); `other` only for words not listed
   (unused today). Group
   by the keys, never by splitting `reason` on "; ": the no-close, re-fetch
   and payout reasons contain "; " themselves. Additive and optional: absent on
   packs saved before; the reason words the page matched before are kept
   byte-for-byte. The model never sees `reason_keys` (writer.model_view).
3. **324ae6d: screen = ranked set.** `data_quality` can list S&P 500 members
   outside the universe. `index_drivers`, `movers_by_rarity` and `edges` never
   list a held-back name.
4. **news check status.** `news` gains `check`: "ran",
   "partial" or "did_not_run". Key the display on it, not on the note's
   wording. On "did_not_run", the note reads "The news-spike check did not
   run today: … No news flag today does not mean news was quiet." Show it
   wherever the checks are listed, so that the absence of a news flag is
   never read as quiet news.
5. **completeness (G).** The pack gains `completeness` {complete, reasons}.
   `complete` is true only when every fetch for the day succeeded and nothing
   was held back. It is false with one reason per failure (a FRED series, the
   split and dividend list, an intraday request ...), and null with a note on
   a pack not made by the daily run. Show `reasons` with the data-quality
   notes. A later schedule entry recomputes an incomplete day, so it can turn
   complete the same evening. The news-coverage gap is not counted here: it
   is in `news.check`.
   G2 adds: a non-US symbol (VIX, the FX pairs, bitcoin, which trade every
   NYSE day) with no row for the run day; US names with no close today in the
   bulk file (named, and held back from the checks); an FOMC page fetched
   with no meeting parsed. A source that refuses for good (a 4xx other than
   429) is named as possibly discontinued, delisted or renamed. An optional
   source with no key is not a failure: `completeness.not_configured` lists
   it (today only Finnhub earnings, when FINNHUB_API_KEY is unset), and the
   day can still be complete.
   Plain words (2026-12-05): every reason is one sentence for a reader, never
   an exception class, a URL, a status line or upstream body text; the detail
   is in the run log. A failed fetch reads "<what> not fetched tonight"; a
   refusal is worded by its HTTP status: "<what> not fetched: " then, for
   404/410, "the source no longer has it; it may be discontinued, delisted or
   renamed", 401/403 "the source refused access", 429 "the source limited
   requests tonight", any other "the source refused the request". Each starts
   with what was not fetched, as before.
   Two different failures of one source now read the same, so the last entry
   of a night names it as recurring. A pack saved before 2026-12-05 keeps the
   words it was saved with, which may quote the exception.

   Known gap: if the split and dividend list fails on all three entries, the
   saved day says so, and a name that went ex-dividend that day carries the
   dividend in its return (nothing else in the day's data shows which names
   went ex-dividend).
6. **held back everywhere (H).** A held-back name (from the screen or found
   before scoring) now reaches no part of the day: not the cards or their
   splits, `glance`, `sector_table`, `index_drivers`, `movers_by_rarity`,
   `comovement`, `features` (breadth), `reactions`, `benchmark`, `edges`, nor
   the relationship rows. Its row in those lists may be missing or carry a
   null return; show "held back" from `data_quality`. The pack gains
   `held_back` {ticker: reason}, the names held back for a reason found before
   scoring (the screen's suspects are found again from the prices), so a
   re-analysis of the stored day holds the same names back.
7. **facts.** Draft prose states values only through `{{fact:<name>}}`. A
   rendered fact segment is {text, ref, facts: [{path, value, format}]}:
   `text` is the whole clause, written by code, and `facts` lists every pack
   path it read (a derived value such as a member count lists its source
   path with format `count`). Value refs `{{card:…}}`/`{{pack.…}}` and formats
   no longer appear in model prose; name-only refs (display, ticker, label,
   driver, a, b, sector, sector_fund, name) and `{{source:N}}` do. Card
   `lead.detail` gains `avg_days` (volume), `corr_days` (broken_pair) and
   `ma_days` (the 200-day streak) so windows are stated from the pack.

   Wording: the size check's `typical` is a robust standard deviation
   (1.4826 × the median absolute deviation), not a typical day's move: the
   median day moves about 0.68 of it. Any label that calls it "typical move"
   must become **usual daily swing**, defined once in the view as a robust
   standard deviation: about two days in three stay within it. The size
   card's multiple is the flag's own |z|, counted from the median day
   ("8.2 usual daily swings from its median day"), so it matches the number
   the card shows.

8. **cause split, wording, source order (brief-draft/2).** A draft card's
   `explanation` is replaced by two fields. `reported`: every sentence cites a
   source or is a fact sentence (validator rule unsourced_report). `reading`:
   the writer's own inference and negative findings, holding only the card's
   own facts (reading_facts), shown under the fixed label
   "Our reading, not confirmed by a source" (`reading_label` on each rendered
   card; the plain text prints it before the reading). Either may be empty,
   not both; basis "reported" needs a source in `reported`, and "inferred"
   or "unexplained" needs a `reading`. Rendered cards carry `reported` and
   `reading` segments in place of `explanation`.

   Code shortens a fact's second mention of its instrument in a paragraph, when
   that instrument is the last one named ("its usual daily swing", "a move this
   large came on only ...", "the gap" for the long own-way phrase). The segment
   then carries `full_text` with the long form; `text` is what is shown.

   Sources are numbered in the order the reader first meets them (headline,
   summary, each card's title, what_happened, reported, reading, then watch
   next); a never-cited source comes last. `sources` is in that order, each
   with `listed` (its number in the draft). A citation segment's `value` is
   the rendered number. On a live brief each source has `date` (ISO, when the
   search result gave a date) and `date_status` ("confirmed" or "not
   confirmed": the search gave only a relative age, so no date is shown).
   Titles are shown as given, in quotation marks after the publisher.

   New fact `pack.next`: every scheduled next event, those at the same time in
   one clause. Two or more `pack.next_event.*` facts in one field are an error
   (next_split). The split fact says "points" once; two facts joined by a bare
   comma are an error unless the facts form a list ending in "and"
   (comma_splice).

9. **cause type, channel, via (brief-draft/3).** Each draft card adds
   `cause_type`, `channel` and `channel_sourced` (required) and `via`
   (optional), and each rendered card carries them, so causes can be counted
   across days and joined in the app to what followed.

   `cause_type`, one per card, the main cause:
   - about the company: `own_results`, `own_news`, `deal`, `analyst_rating`,
     `peer_read_through`;
   - about the market: `economic_data`, `central_bank`, `government_policy`,
     `geopolitical`, `rates_or_dollar`, `commodity`, `flows`;
   - `none_found`.

   Rules (validator rule cause_type): `none_found` if and only if basis is
   `unexplained`. The first nine are events: a reported one gives `cause_time`.
   `rates_or_dollar`, `commodity` and `flows` are conditions with no single
   time; one with no source is `inferred`. Tie-break: when a data release, a
   central bank, a policy or a geopolitical event moved yields, the dollar or
   a commodity, and that move hit the card, the type is the origin (one of the
   four) and the path goes in `via`; `rates_or_dollar` and `commodity` only
   when no origin was found or sourced. There is no secondary type.

   `channel` (rule channel): one sentence on how the cause reached the card;
   empty if and only if `none_found`. With `channel_sourced` it cites the
   source that states it and is read after `reported`; without it, it cites
   nothing, takes only the card's own facts, and is shown with the reading
   under `reading_label`. The plain text prints it that way.

   `via` (rule via): zero or more of rates, dollar, oil, credit, volatility,
   peer, index, each once; empty for `none_found`. Checked only against the
   list; never rendered as text.

   Code also shortens a clause led by its instrument inside a sentence ("XLU
   fell 5.56% and it beat SPY by ..."); a sentence still starts with the name.

   **The day's cause.** A draft adds `day_cause` (required), before the
   cards: what drove the market as a whole, with the same fields and rules as
   a card's cause (reported, reading, basis, cause_type, channel,
   channel_sourced, via, cause_time), only the market types
   (`economic_data` to `flows`, or `none_found`), and the pack's facts only
   (rules day_cause, day_facts). The rendered brief carries `day_cause`
   (segments like a card's cause, plus `label`: "What drove the day", and its
   `cause_fit`, which can only say after_close, stale or unchecked: the day
   is timed against no single instrument), shown after the summary.

   Each card adds `relation_to_day` (required): `with_day`, `against_day`,
   `unrelated`, or `no_day_driver`, which goes with a day_cause of
   `none_found` and only with it (rule relation_to_day). Stored for counting.

   **Who wrote it.** The rendered brief carries `written_by` ("model", or
   "code" for a brief the nightly writer wrote without the model) and
   `fallback_reason` (null, or incomplete, guard, failed, unreachable). The
   reading view should label a code-written brief. A day with no cards
   (writer.template_draft) is written by code too: `written_by` "code" with
   `fallback_reason` null, since code is the writer such a day is meant to
   have, so the page shows no fallback notice for it. Briefs stored before
   2026-12-03 for such a day read `written_by` "model" (the render's default);
   the text is the same template. A brief code writes holds facts only: its
   headline, summary and watch_next cite no source and name no cause, apart
   from the one fixed summary sentence "This brief was written by code because
   <reason>." (tests/test_code_written_text.py, over every sample pack and
   reason). A model's cause sits only in sentences that hold no {{fact}}
   (attribution rule 1), so a page that hides a model's cause text hides whole
   fields. `web/fixtures/rendered-briefs-causes.json`
   (sample_explainers.causes_fixtures) carries model-written briefs with a
   cited cause in every such field (cases `causes`, /5, and
   `causes_no_display`, /4 over the frozen briefs-no-display.json day) and a
   no-cards day as code writes it (`code_no_cards`). The sample_draft rows in
   rendered-briefs.json and rendered-briefs-v5.json keep `written_by` "model"
   on purpose: they stand in for model-written briefs in the web tests.

   **The release-day brief (plan 5).** With MCA_RELEASE_DAY "on", a day with
   no card whose release calls for it is written by the model from the pack
   alone: brief-draft/5 with `written_by` "model", `cards` [] and `sources`
   [], plus two fields code stamps after the reply, `reason_key`
   ("release_day") and `release_day` (`{events: [{event_key, rule,
   principles_fired}]}`, rule "principle" or "size"). Both are in
   DRAFT_SCHEMA for the stored draft and never in a writer's schema
   (schema.CODE_ONLY). A model draft with no card and no such stamp is
   refused (`empty_cards`). See event_explainers.md, "The release-day brief".
   `web/fixtures/rendered-briefs-release-day.json`
   (sample_explainers.release_day_fixtures) carries one such brief (case
   `release_day`) and one the validator refuses (case `release_day_withheld`:
   an explainer cites a source, and there are none).

   **Source dates.** `date_status` takes a third value, "from the link": the
   search gave no date, and the date is the one in the link's path
   (/2025/04/04/ or /2025-04-04/); the plain text says "(date from the link)".
   A search result's relative page age is never used.

   **Validator rules added with the nightly writer.** `reading` cites no
   source (reading_source); an `unexplained` cause leaves `reported` empty;
   an inferred event cause gives `cause_time` when the pack holds an event of
   its kind (EARNINGS:<ticker> for own_results, FOMC for central_bank, any
   other non-earnings event for economic_data); with the research step's
   searched URLs given (send, nightly), every source is one of them
   (source_not_searched): the host exactly, with or without "www.", and the
   page, ignoring the scheme, a trailing slash, the case of the path and
   tracking parameters (utm_*, fbclid, gclid, ref). Code then stores the URL
   the search returned in place of the one the model typed (the rendered
   sources' shape is unchanged). A model reply may not set `written_by` or
   `fallback_reason` (model_fields).

   **Timing reasons a reader sees** name no field or status code: "no time
   was given for the cause, so its timing was not checked", "the move was
   too small to time: ...", "the move's timing is not available: ...", and
   for the day's cause "the day's cause is not timed against one
   instrument".

   **The nightly writer's daily cap.** After two paid nightly attempts for a
   day (usage entries with a cost), nothing more is sent: code writes the
   brief (reason "guard") and the run exits 1. A paid run whose usage entry
   the store did not take exits 1 with an error naming the amount, also in
   the job summary. A day capped this way and repaired later (a new pack)
   still has its two paid attempts: a model brief for it needs a by-hand
   `mca write DATE --nightly --force`.

   **Reserve before paying.** Before the first paid call the nightly run
   appends a usage entry of its own, `written_by: "reserved"`, with
   `reservation` (an id) and `cost_usd` at the plan's high estimate. If the
   store does not take it, nothing is sent (action "blocked", exit 1). The
   entry the run writes afterwards carries `settles` (the same id), and a
   settled reservation no longer counts. A reservation never settled (the
   run died mid-call) counts as spent at its amount, in the month-to-date
   guard and in the daily cap. A reader summing `usage` must do the same:
   skip a reservation whose id a later entry's `settles` names.

   **One writer at a time.** Do not run a by-hand `mca write DATE --send`
   (the manual workflow) while the nightly entries run, 18:00 to 20:30 New
   York on weekdays (the Daily close schedule). The manual run neither
   reserves nor reads the nightly reservation, so the two could each pay for
   the same day.

   **When a run finished.** Each usage entry from a run that called the
   model also has `finished_at`, when its last call returned; `at` is when
   the run started. `mca causes` counts a brief's labels only if every model
   run for the day finished before the next open. An entry stored before
   `finished_at` existed is taken to have finished at `at` plus two hours
   (the longest workflow timeout).

   **Why a draft was refused.** Each usage entry from a run that sent the
   model's calls also has `refused` ([] when no draft was refused; absent on
   entries stored before it and on runs that sent nothing): per refused
   write attempt, `{attempt, step: "write", errors: [{rule, where, detail}],
   more}`, the checks it failed as the checks wrote them: the schema's
   stripped constraints (rule "schema"), the validator's errors, or for a
   reply that was no draft (declined, not JSON) rule "reply"; then, when the
   independent check failed a brief the validator passed, one with
   `step: "verify"` and its errors. At most 20 checks per attempt (`more`
   counts the rest); each field on one line, with "##[" written "## ["
   (log commands), a detail at most 300 characters. Nothing of the draft
   beyond what a check's own detail quotes. The write step prints the same,
   one line per attempt and one per check.

10. **What a z measures; under-the-surface facts.** The pack gains fields;
   a stored pack without them has no fact that needs them.
   - Every card's `lead.detail` adds `median` (the centre its z is measured
     from) and `z_days` (how many prior values the z used: up to 252, 60
     for releases, 30 for news).
   - A breadth card (`market:breadth`) adds `n_stocks`, the stocks with a
     return today.
   - A data_surprise card adds `event_key` and `unit`, as the calendar row
     gives them. Its surprise and size facts are not built yet: the pack
     holds no source for the consensus, and a consensus clause needs one
     attached by code, so it still leads with its rarity.
   - An under_surface card has `calm` ("SPY rose 0.12%, 0.4 usual daily
     swings from its median day") and a lead `measure`:
     - breadth: "61% of the 487 stocks checked rose", with `expected` ("SPY's
       0.12% rise usually comes with about 52% of the stocks checked
       rising") and `gap` ("the share of stocks rising was 9 percentage points
       above what SPY's move usually implies"). Whole percents when the shown
       gap equals the shown share minus the shown expected share, else one
       decimal on all three;
     - equal-weight gap: "RSP beat SPY by 1.20 percentage points";
     - sector spread: "the best sector fund, XLE, finished 4.10 percentage
       points ahead of the worst, XLK", the funds read from
       `pack.sector_table`.
     A measure that shows as zero, a fund with no row in the pack, or a tie
     for the best or worst sector is no fact, and the card then leads with
     its rarity.

11. **gist (brief-draft/4), behind the MCA_CASES switch.** Off, every brief
   stays /3. On, the writer asks every source for `gist`: one sentence of at
   most 200 characters, in our own words, saying what the source reports.
   Validator rule gist: a /4 draft's sources each have one, with no figures,
   and (when the writer checks its own draft) no run of 8 words copied from
   the research step's cited passages. The rendered brief says
   `"version": "brief-draft/4"` and carries `gist` on each source; the page
   reads /3 and /4.
12. **Re-based names on a run for a past day (H0).** Two reason keys, each
   present only where it applies; the page prints the stored text and never
   matches on it. A card's `timing` can be status `unavailable` with
   `reason_key: "not_timed_rebased"` (its `reason` names the ticker, or
   "driver X" on an own_way card). A `reactions` row can carry `r_30m: null`
   with `r_30m_reason_key: "r_30m_rebased"` and `r_30m_reason`. Packs saved
   on a same-night run never carry either key. A re-analysis or recompute of
   a saved day (`mca analyse`, the evaluation packs) keeps the names the pack
   records under either key, and infers no others.
13. **Listed actions settled on the stored rows (U-B1b).** On a same-night
   run a name the night's split and dividend lists name keeps its stored
   rows. Its re-fetched history is read only to check the provider's factor
   and as a cross-check. A payout is applied to the stored rows by `mca
   dividend`'s own gates and arithmetic. Its amount comes from the night's
   list, or else from the name's own dividend list; with none, the name is
   held ("no amount listed") and tried again each night. A payout reads as
   already applied only when the stored factor steps by its size at the
   ex-date and, on the 5 sessions each side, either way by no more than
   rounding or by less than a quarter of that size, save a step in a
   payout's direction on a session with a payout listed, or a split's own
   step on its ex-date when the split reads as applied there (U-B1g, refused
   as "factor not flat near ex"); before
   refusing that, or a date dispute, the night reads the name's own dividend
   and split lists. Two or more payouts due for one name on one night are
   planned oldest first, each later one counted in the factor at R, and
   written in one write; if one is refused, all are held and nothing is
   written. A split is first read in the stored factor at its ex-date,
   against the listed step (1 over the listed ratio, with any payout of that
   date) in relative terms. Within the row's rounding, plus a quarter of the
   payout's step when a payout shares the date, the split is already applied
   and nothing is written; a payout whose own step is within rounding is then
   recorded under `within_rounding`, since the split alone reads the same.
   Neither that nor flat, or flat with the listed step on a session within 5
   of the ex-date (a late row inserted below a split already applied), the
   name is held ("split step not as listed", its reason naming the stored
   and the listed step), for a repair by hand with `mca rebase`; the hold
   ends the night the stored step is as listed. So a split is never applied
   twice, whether or not an earlier entry's record of the night was saved.
   A flat one is never written on the list alone. The ex-date's return the
   write would leave is read beside the raw one, in scales of the 252 stored
   one-day returns before it (as for a payout's extreme ex-date return):
   beyond 4 scales raw and within 4 after, the closes show the split and it
   is written; beyond 4 after and further out than the raw, they contradict
   it and it is held whatever the history says; otherwise it is written only
   when the provider's history carries the split's own step, else held. A
   name with fewer than 252 stored returns is held when the return after the
   write is larger than the raw one, and otherwise written only when the
   history carries the step (so a real 11-for-10 on a young name's +5% day is
   held: accepted). Such a hold is "split not shown in the closes", its
   reason naming the listed split, both returns and which of the two it was.
   Two limits are accepted: a false listing on a day the raw close itself
   moves more than 4 scales and lands within 4 of the listed size, and a
   false listing the history also carries when the closes cannot tell. A
   third: a provider whose history split-adjusts the raw closes before the
   ex-date too would leave a second settling with no record of the first
   held as contradicted (it errs to a hold); the observed shape is not that.
   Written: the history in
   full when its factor steps only at the split, it has every stored
   date before the ex-date, no close of it is over the bound and the night
   is no file fault (`price_corrections` below); else the kept rows take the
   split's factor and their volume from the history, their prices as
   stored, when it steps elsewhere too or one of those fails; and the kept
   rows take the factor alone when the history shows no step at the split. The provider's raw closes are not split-adjusted (XLE,
   XLK and XLY's 2-for-1 splits ex 2025-12-05: raw closes 92.22 to 45.92,
   291.07 to 146.60, 238.14 to 119.73, adjusted closes straight through; a
   prices run read after the split). That run read the histories after the
   split night; it cannot show what the bulk file sends on the split night
   itself (the tests take it to carry the post-split close). Every action of one ex-date (two payouts, or a split and a
   payout) is settled, held, waited for and carried together. An action that
   cannot be settled tonight waits (`pending`): no
   stored close on the ex-date yet, no close on the session before it (a
   payout waits one night, then is applied over the last stored close if the
   factor at R agrees), or a history that was not re-fetched (a carried
   action keeps the wait it had, so a payout waiting for its ex-date's row
   is still asked for). A late close
   stored for the session before (late_closes) goes in first, at its close
   times the factor of any action ex tonight that an earlier entry's saved
   record shows applied. Each night
   late_closes also asks for the ex-date row of each payout waiting for it,
   under the same cap, counted once the rows already stored are dropped; such
   a row, older than the session before, goes in at
   its raw close times the stored factor on the session before it, so it
   carries every action ex after its own date already stored. It is listed
   in `basis.late_rows`, not in `late_closes`, whose names are the previous
   session's held-back closes only. Actions are then settled oldest ex-date
   first.
   A refused payout holds the name with the reason "payout not applied:
   KIND; held since D, night N" (`reason_keys` `payout_not_applied`; KIND is
   one of date dispute, amount dispute, extreme ex-date return, factor at R
   not explained, planned rows check, factor not flat near ex, no amount
   listed, split step not as listed, split not shown in the closes). A payout from the list alone above 3% is held as "payout not
   confirmed: list only; held since D, night N" (`payout_not_confirmed`). A
   payout still waiting with its ex-date on or before the day holds the name
   too, as "payout not applied: waiting, WHY; since D, night N"
   (`payout_not_applied`), WHY being the wait above. Every such reason
   starts with one of those two prefixes. A pack name's reason has these
   fixed words only, for every kind: it reaches the model, so a split
   hold's `why` (its returns or steps) is kept in `basis.held` and the
   nightly log line, not in the reason. A hold adds no issue, so the day
   stays complete. Holds and pending actions are carried from the latest
   saved pack at most 5 sessions back, with N counted on the calendar; a
   hold ends when the stored factor carries every action of its ex-date
   (`mca dividend` by hand, or `mca rebase` for a split). A held split
   (either split kind) is judged again each night from the name's own split
   list, one call a night: still listed, it is settled again on the ratio the
   list gives now, so a corrected ratio, or a history that now carries it, is
   applied once; not listed, on two nights running from lists that were
   read (a failed read never counts), the hold ends with nothing written,
   recorded under `withdrawn`, only when the stored factor is flat at the
   ex-date with no split-sized step within 5 sessions, or steps as listed on
   the session the list now names; otherwise it stays held for a repair by
   hand. A payout of the same date then goes back as due and takes the
   payout path. A split the list now names on another date up to tonight, at
   any distance, that the stored factor does not carry, is judged at that
   date the same night, and the old hold does not end on that night, so the
   split has its own outcome (applied, held or waiting) first; a date on or
   before the first stored date is not judged (nothing to scale before it). The list is
   read from 70 calendar days before the name's oldest held ex-date; a split
   dated before that is not seen. From night 10 the
   nightly line adds "for a decision by hand". When the stored factor is not flat near the
   payout, the name's own dividend list is read first, so a real payout
   stored near it is that payout's own. A run for a past day holds a name
   whose history steps on a date no list names; with no amount listed, that
   hold ends on the first same-night run whose history agrees with the
   stored rows at every date no list names, holes excepted. A run for a past day settles no
   carried action: it records each as it stood, so the next night carries
   it. While one of a driver's funds (USO, UUP, HYG, IEF) is held, each
   industry board slope on that driver has `beta` null and a `reason` naming
   the hold, and the board's `missing` has one `{driver, reason}` entry for
   it.
   An industry fund that is on the board only is never held in the pack: its
   refusal, or its wait, is its re-fetch record's reason (`stale_funds`, in
   the words above, a split hold's `why` in brackets after KIND, as that
   record reaches no request), which a later failure of another kind does
   not replace.
   A stale fund is retried each night, whatever wrote its record (the code
   before U-B1b included), while its span from its first failed night to
   tonight is 10 sessions or fewer: the retry reads again the lists of the
   nights since it failed and settles what they name. A stale fund no list
   names an action for is ok again when the re-fetched history's factor
   agrees with the stored rows over that span (holes excepted); otherwise it
   stays stale with the reason "history differs, no listed action". Beyond
   10 sessions it is not retried and nothing is written, for a repair by
   hand. One check a night (one history call and the fund's own dividend
   and split lists) records it ok again once the history agrees with the
   stored rows over the span and the stored factor carries every action its
   lists name since its first failed night. So a fund repaired by hand is
   ok the next night, and one whose provider is late with a payout is not.
   A fund's split the closes do not show is settled again each night within
   the 10 sessions through the same test; once its nights' lists, read
   again, no longer name it, it takes the check above for a fund no list
   names (one such night is enough, and no `withdrawn` is kept). A list that
   cannot be read, or a failed history call, leaves it stale.
   The boards step prints one line each night naming each stale fund
   with its first failed night, its reason, and whether it is past the 10
   sessions.
   The pack's `completeness` can gain `basis`, written only when it has an
   entry; the model is never shown it (the writer drops it from what it
   sends). Its keys, each present only when non-empty:
   - `within_rounding`: payouts too small to tell from rounding, tonight
     only (`step`, `floor`); skipped, not held, never carried.
   - `applied`: payouts applied with a note (`provider_not_adjusted`,
     `no_scale`, `list_only`, `no_value_at_r`) or over an earlier close
     (`over`), and splits (`ratio`, `factor`, `how`; `how` is "already in
     the stored factor" when the night found the split there).
   - `history_differs`: where the history's factor departs from the stored
     one at a date no list names (`hole`, `moved step`, `factor differs`,
     `late row step`, `late payout`). A `late payout` (U-B2c) is a step
     that would be `factor differs`, but the name's own dividend list names
     a payout ex that session (a list date with no session counts for the
     next one), and the step is the size that payout gives over the stored
     close before it; it has the `amount`. Recorded, not repaired: nothing
     is written or held differently. The own list is read only for a name
     with such a step; a failed read leaves the step `factor differs`.
   - `held`: per name and ex-date `kind`, `since`, `nights`, `actions` (every
     action of the date, each `kind` and `amount`), and
     for a factor at R not explained, a split step not as listed or a split
     not shown in the closes, `why`; for a held split whose own list did not
     name it, `absent`, the nights running.
   - `pending`: per name and ex-date `why`, `since`, `nights`, `actions`.
   - `missing_rows`: history rows the store lacks; they are not inserted.
   - `withdrawn`: per name and ex-date, a held split whose listing is gone,
     tonight only (`actions`, `since`, `nights`, and `moved_to` when the list
     now names it where the stored step sits).
   - `late_rows`: per name, the dates of rows inserted tonight that a payout
     waited for (above).
   - `no_carry`: no saved pack in the 5 sessions before the day while an
     older one exists, so nothing was carried.
   - `price_corrections`: per name, each raw close the re-fetched history
     gives otherwise than the store, read on the rows as stored before
     tonight's writes (`date`, `stored`, `provider`, `change`, `within`).
     `within` is the bound: at most min(1e-3, 0.2 x the name's robust scale
     of its last 252 stored one-day returns, the scale the checks score
     with, from 60 returns on) of the stored close away, or one cent; a name
     with fewer than 60 returns, or no usable scale, has 1e-3. Two closes
     at most half a unit of the coarser one's last decimal apart (48.095
     or 48.105 against 48.10; a close is given to at least the cent, so
     48.10 against 48.14 is a difference) are no difference and are not
     listed; a cent either way on a close given to the cent is one. From
     the last listed split on the closes are compared as they are; before
     it, against the stretch's own ratio of the two sides' raw closes
     (1, or the split's where the provider's raw closes carry it), and a
     stretch of one or two dates between listed splits is not compared.
     What it writes (U-B2b): a close within the bound is written before
     the night's payouts and splits settle, as the history's close, its
     adjusted close at the stored factor; a close over the bound is never
     written. On a run for a past day the stored row of a close over the
     bound is kept (open, high, low, close and volume), its adjusted close
     the stored close times the history's factor, so the re-base lands. A
     close over the bound dated the session before the day, or the day,
     holds the name that night only, as "close not confirmed: price
     correction over the bound" (`reason_keys` `close_not_confirmed`, a
     driver's slope blanked as for a payout hold); a payout hold's or
     wait's words win. An industry fund on the board only gets a not-ok
     re-fetch record in the same words, that night only. The next night
     re-fetches such a name once for that reason alone: still over, it is
     held again; back to the stored close, clear; within the bound,
     corrected; a failed re-fetch holds it as any failed re-fetch does. A
     run for a past day does not re-fetch it for that reason: it holds it
     for that day from the last pack's entry (one the run re-bases anyway
     is judged by its own compare). A second entry on the same night judges
     a fault from its own compares only, and merges its record with the
     first entry's by name and date: a date the first wrote is kept; one
     the first did not write (over the bound, or within it on a fault
     night, where it is recorded `"written": false`) and the second no
     longer finds is kept with `"withdrawn": true`, which holds nothing and
     is not re-fetched the next night; a name the second does not compare
     keeps the first's entries; `payout_settled` is kept. A withdrawn entry
     with `payout_settled` needs no redo of its factor: the close it was
     settled on is no longer disputed. Each count in `price_counts`, and
     each `price_corrections_total`, is the larger of the two entries'. A
     third night does not fetch it for this reason, so the disputed close
     can stay stored, an end point of every longer window that spans it,
     for a person to settle. An older close over the bound is kept and
     printed for a person to settle; no command settles it yet. A payout
     settled on a disputed close of the session before carries that close's
     error into its factor, in proportion amount over close, until a person
     settles the close; its correction entry gains `payout_settled` (`ex`,
     `amount`). A file fault is more than 10 names over the bound, or 3 or
     more that are over half the names compared (a board-only fund
     counted); both numbers are judgement, not fitted. On a fault night no
     close is corrected and no history is written in full; payouts and
     splits settle on the stored rows; a split's kept rows still take their
     volume from the history; a `::warning::` names up to 20 of the names
     over, with the count; no issue is added and the day stays complete. On
     a run for a past day a fault writes none of a re-based name's rows:
     each listed action waits (history not re-fetched) and the name is held
     for the day as when its re-fetch fails, with an issue, so that day is
     incomplete. That differs from the nightly fault on purpose: a past
     day's pack is written once, so it is left incomplete and tried again
     rather than saved with names held. Volume is not bounded: a history
     write, or a split's kept rows, take the history's volume unchecked,
     and kept rows with no split in the history keep their stored volume,
     in old shares before it.
     A name keeps at most its 20 most recent entries here and in the run
     log, every one over the bound since the session before the day (not
     withdrawn), and
     every one with `payout_settled`; `price_corrections_total` then gives
     its number of closes that differ, and `price_counts` and the fault
     count every one (a provider that re-scaled a name's old closes is one
     name, not one entry a date).
   - `price_held`: per name held for a close over the bound, its
     corrections over the bound, each with the `bound`.
   - `price_counts`: with `price_corrections`, the night's names compared (a
     board-only fund included) and the names and rows within and over the
     bound, each the larger of the night's entries' (above); `fault` true
     when this entry judged a fault, and `fault_earlier` true when an
     earlier entry that night did. The run log prints this entry's own
     counts every night, none included.
   - `date_disputes`: per name, each `moved step` of `history_differs` as
     `stored_date` and `provider_date`, the date each side's own factor steps
     on (the other is the listed date nearest it), and `factor`.
   A second entry on the same night (it runs only when the first saved the
   day incomplete) keeps the first entry's record.

## Running a day by hand

If no entry saved a trading day, or it is still incomplete the next morning
(for example a 00:15 UTC entry that GitHub started after 22:00 ET, which the
gate skips), run the Daily close workflow by hand with that date as `date`.
It fetches and recomputes.

A day stored complete is never recomputed by a run (plan 2, the planner,
2026-12-05). "Complete" is one predicate, `store.day_status` (the stored
pack's `completeness.complete`), read by `--skip-if-saved`, by the run's entry
guard and by `save_day`:

- Daily close by hand (`mca run --date D`) of a day stored complete: before
  anything is fetched, it logs "D is stored complete; nothing fetched, nothing
  written. ..." and exits 1. Prices, macro, events, bars and the past-day
  re-base are untouched, since they are the inputs the stored pack was built
  from. A scheduled entry (`--skip-if-saved`) still exits 0 with "already
  saved complete".
- `mca analyse --date D` (CLI only) recomputes from the stored data. Before
  recomputing, it restores the night's panel from the pack's own record: a
  name held back with no close that night (`completeness.held_back.names`, a
  data_quality row keyed `no_close`; for a row stored before reason_keys, its
  reason text's prefix "no close today") has no row for the day in memory, even
  if a later night's late close stored one; a name the night re-based stays
  untimed (`recorded_rebased`). That is what lets a complete day's missing hash
  be filled without changing a number. A pack the
  same by value as the stored one is saved as before (stored bytes and hash
  kept; a missing hash is filled). A different pack is refused inside
  `save_day`, after the stored row is read and locked and before any of the
  day's rows is deleted or written: nothing is written, the differences are
  printed ("path: X stored, Y now", at most 12), and the command exits 1.
  A real difference also says which kinds of stored input it traces to, as
  far as the pack itself can tell ("As far as the pack can tell, the
  differences trace to: prices for <names>; the <check> card for <subject>;
  macro series (<fields>); the event calendar; ...; derived figures only
  (<sections>)"), so a refusal is never just "differs". A card's subject (a
  pair, a moving average, a market measure) is never called a price.
  When every difference is a number within a relative 1e-9 (`store.LAST_DIGIT`)
  the refusal says "last-digit differences only on N fields", and, if names
  of the day had their prices adjusted later (a split or dividend after the
  day), "after a later price adjustment on <names>": a re-analysis after such
  an adjustment recomputes statistics on re-based adjusted closes. Should a
  late close reach a re-analysis all the same, the refusal says so ("<name> had
  no close that night (held back); a later night inserted its close for the
  day (a late close)"). The refusal stands either way; no command overrides it.
- A day stored incomplete, or not stored, is recomputed and saved as before;
  only there can "pack changed by value; stored hash replaced" appear.
- The one by-hand exception is `mca write D --nightly --force` and
  `--template --force`. They replace the brief's words, never the pack or its
  hash, and log "D: brief replaced by hand with --force; pack and hash
  unchanged; previous brief written <when> by <the model | code>".

Two designed writers REPLACE stored inputs of days stored complete (the
reviewer and the planner, 2026-12-05). They never touch a pack or a hash, and
they are why a later `mca analyse --date D` can refuse:

| Writer | What it replaces | How far back | Touches pack or hash | Tests |
|---|---|---|---|---|
| the split and dividend settling in `update_day` (a same-night run; refetch.settle): for a listed payout, its stored `adj_close` before the ex-date multiplied by 1 - amount / close (`mca dividend`'s gates and write; nothing from the history); for a listed split, `upsert_prices` of the whole history when its factor steps only on the listed dates, otherwise the kept `adj_close` before the ex-date divided by the split's ratio, with `open`, `high`, `low`, `close` and `volume` from the history when the history shows the split | the payout: `adj_close` of every stored row before the ex-date; the split's full history: every stored row the history has, `adj_close` always (moved to the provider's present basis), `close`, `open`, `high`, `low`, `volume` where the source now reports another value; the split on the kept rows: those rows before the ex-date | the payout and the kept rows: every stored row before the ex-date; the full history: from 1 January of (the day's year - 30) for a universe name, (- 11) for any other name; an industry fund from its inception (`INDUSTRY_START`) | no | test_refetch.py |
| `_rebase_past_day`'s write (a run for a past day): the history of each name a split or dividend list names from the day to the run date, or whose written row has an adjusted close unlike its close, unless the history's factor steps over the stored rows on a date no list names (then none of its rows is written and it is held, U-B1) | as above, for the dates the re-fetched history has; a row it lacks is written from the run's own rows | the same depths; it also stores rows dated after the day, ahead of those days' own runs | no | test_rebase_past_day.py::test_a_dividend_after_the_day_is_re_based_and_the_days_return_is_true, ::test_a_same_night_day_re_analysed_after_a_later_dividend_keeps_its_30_minute_reactions |

A row's `close` and `adj_close` are always written from one read: an old
close beside a new adjusted close would make their ratio a number no source
published (the planner, 2026-12-05).

With that exception named, every other writer to a stored day only fills what is missing:

| Writer | What it inserts | On conflict | Touches pack or hash | Test (a second write changes no stored value) |
|---|---|---|---|---|
| `insert_macro_if_absent` | macro_series rows | `(series, date)` do nothing | no | test_store.py::test_cache_store_macro_insert_only, ::test_pg_store_macro_insert_only |
| `insert_events_if_absent` | calendar_events rows | `(event_key, date)` do nothing | no | test_store.py::test_cache_store_never_mixes_earnings_sources, ::test_pg_store_never_mixes_earnings_sources |
| late closes (night D+1) | prices_daily rows for D's held-back names | read first (only names with no stored row for D), then `insert_prices_if_absent`: `(ticker, date)` do nothing | no (recorded on D+1's pack; a re-analysis of D never reads it) | test_jobs.py::test_the_next_run_inserts_the_close_a_held_back_name_lacked, ::test_a_late_close_never_replaces_a_stored_row_even_past_the_read, ::test_a_late_close_for_a_held_back_name_never_changes_the_complete_days_pack; test_fill_only_writers.py::test_a_price_row_is_inserted_only_where_none_is_stored |
| `save_retime` (`mca retime`) | brief_retimes | `(date, card_id, pack_hash)` do nothing | no | test_migration_1300.py::test_a_retime_is_written_once_and_read_back; test_jobs.py::test_retime_times_the_waiting_cards_from_bars_served_later_and_changes_nothing_saved |
| `save_board` (boards step) | library_board, industry_board | `(date, pack_hash)` do nothing | no | test_fill_only_writers.py::test_a_board_is_written_once_per_pack |
| `save_first_prints` (boards step) | release_first_prints | `(series, release_date)` do nothing; a trigger refuses update and delete | no | test_fill_only_writers.py::test_first_prints_are_written_once; test_first_print_fill.py::test_the_history_fills_holes_insert_only_and_logs_three_lines_every_night |
| `save_fund_refetch` (boards step) | fund_refetches | `(ticker, day, ok)` do nothing | no | test_fill_only_writers.py::test_a_fund_refetch_is_written_once |
| `save_library_version` (`library-versions --write`) | library_versions; `superseded_by` set only where null | `(id, version)` do nothing | no | test_fill_only_writers.py::test_a_library_version_is_written_once |
| `save_case` (`mca cases`) | case_studies | none: a second insert raises | no | test_casestudies.py::test_the_postgres_store_keeps_cases_and_counts_their_cost_once, ::test_a_case_is_written_once |
| `learn` | predictions; scores where null | do nothing / `where ... is null`; migration 0500's triggers refuse a rewrite | no | test_learn.py::test_views_are_dated_then_scored_once_from_close_to_close, ::test_the_history_score_is_taken_once_as_of_the_last_close_before_writing, ::test_forward_triggers_start_after_writing_and_are_scored_when_due |
| `nightly.run` (Write the brief) | the brief for the stored pack, once | a kept brief: "kept", nothing written or sent | no | test_nightly.py::test_a_complete_day_is_written_by_the_model_once_and_kept |
| `record_usage` | one usage entry | appended; no entry replaced | no | test_fill_only_writers.py::test_usage_is_appended_and_no_entry_is_replaced |

For a day stored incomplete or not stored, the day's derived rows (anomalies, analogs,
relationships, the event reactions of the day's events) are replaced in one
transaction with the briefs row last; prices, macro and events are upserted
and never deleted. A 30-minute event reaction or a card timing that an
earlier save measured is kept when the recompute has no bars for it. The last
schedule entry (00:15 UTC) and a run by hand pass `--final`: an incomplete
day's last log line then says nothing retries, gives this command, and names
any reason the earlier entry also saved.

A run for a past day (the date before today in New York) reads the
provider's split and dividend lists for every trading day from that date to
today before it writes anything; if one fails, the run exits 1 having
written nothing, and is run again later. Each name with a split or dividend
in that span, or whose fetched row has an adjusted close unlike its close,
has its history re-fetched in full before its closes are written; the log
says "re-based N by corporate action ...; M more by adjusted close ...". If
that re-fetch fails, none of the name's rows is written and it is held back.
A re-based name is not timed and gets no 30-minute event reaction (shape
change 12). Run missed days oldest first.

A bulk-file row dated before the day (a name with no print that day: the file
carries its last close) is never written, on a same-night run or a run for a
past day (plan 4(e), the planner, 2026-12-05): it is that earlier day's row,
stored on its own night, and the name is held back as having no close. When
that row's price differs from the stored row (beyond relative 1e-9), the run
log says so, one line per name ("<ticker> <date>: the source sent a different
price for a day already stored; kept the stored row; raw close differs", or
"adjusted basis differs" and whether a split or dividend is listed for it),
and every night counts them ("lagging bulk rows that differ from the stored
row: N", 0 included). Nothing is stored about it.

Only a re-fetch of the name's history moves its stored rows to a new basis,
and only these start one: a split or dividend listed for the day (a same-night
run) or for any day from the day to the run date (a run for a past day); on a
run for a past day, a written row whose adjusted close differs from its close;
and, for an industry fund, an earlier re-fetch that failed.

A known gap: on a same-night run, a change of basis with no split or dividend
listed is caught by none of these. The name's stored adjusted closes stay on
the old basis, and its returns are measured on it, until one of those
triggers fires (a later listed action, or a run for a past day whose written
row shows the change). The log line "adjusted basis differs with no split or
dividend listed" is the only sign of it.

The 5-minute bars are raw prices, so a 30-minute event reaction is measured
from a base on the reacting session's own basis: the adjusted base close
times the reacting session's stored close / adjusted close (the same as its
raw close / (1 + its adjusted return)). That factor is exactly 1 the night a
session is saved, so a same-night value is unchanged; after a later split or
dividend, a re-analysis of the day measures the same reaction instead of one
across two bases. `r_close` and `r_next_day` are ratios of adjusted closes
and need no basis.

`mca retime` (bars served after the save) skips a waiting card whose ticker,
or own_way driver, has a split or dividend after the day: a split or
dividend list names it for a trading day after the day up to the run date,
or its stored row for the day has an adjusted close unlike its close. Such a
card gets no `brief_retimes` row; the log says "not retimed: a split or
dividend after the day (TICKER)", with "; the window ends" on the last
session. The lists are read before any bar is fetched, once per date; if one
fails, that day is not retimed that night (no fetch, no rows), with an issue
and one warning line, and the next run in the window tries again.

## After migration 20261129000400 is applied

The owner applies it, with a lock timeout and outside 18:00 to 19:00 ET.
Then re-save each day saved before it, once: 2026-11-24 and 2026-11-27. Run
the Daily close workflow by hand for each date. The re-save stores the pack
hash, and for 11-24 it also fills the 30-minute event reactions the first run
missed. It is idempotent. (Since plan 2, a day stored complete is re-saved
only by `mca analyse --date D`, which fills a missing hash when the recomputed
pack is the same by value and otherwise refuses and prints what differs.)

Until a day is re-saved, its row has no `pack_hash`, and `save_brief` refuses
it ("no stored pack_hash ... re-save the day first"), so no brief can be
stored against a pack it cannot name. Nothing is written and no row lock is
left behind.

The nightly writer checks both before it sends anything: with the columns
missing, or the day's `pack_hash` not stored, it sends nothing and exits 1
(action "blocked"), so no paid run goes unrecorded.

**Before a second reader signs in.** The existing select grant and read
policy on `briefs` cover the new columns, so a signed-in reader can read
`draft` (the model's reply as sent) and `usage` (each writer run's cost,
token counts and errors), not only the rendered brief. Today only the owner
signs in, so 20261129000400 stays as frozen. Before anyone else gets an
account, add a migration that revokes select on those two columns from the
signed-in role (a column-level revoke, keeping the row policy), and check the
reading view reads only `rendered`, `text_final`, `status` and `pack_hash`.

## Principles and market views (migration 20261129000500, applied 2026-11-30)

### Who the owner is

Only the account named in `app_owner` may write principles and market
views; the daily job scores only its rows. The table is empty after the
migration, so nobody can write either table until the owner sets it, once,
in the Supabase SQL editor (which runs as the table owner):

1. Find your user id (no key or password is involved):

   ```sql
   select id, email, created_at from auth.users where not is_anonymous;
   ```

   It is also the UID column under Authentication > Users.
2. Set it, pasting that id:

   ```sql
   insert into public.app_owner (user_id) values ('<your user id>');
   ```

The table holds at most one row. Changing the owner later is
`update public.app_owner set user_id = '<new id>';`, again in the SQL editor.

### When a market view starts and closes

The daily job fills `start_date` and `closes_at` on its first run after a
view is written (`clock.first_close_after` and `clock.sessions_after`):

- A view starts at the first NYSE close strictly after its `created_at`.
  Written before that day's close (16:00 New York, 13:00 on a half day such
  as the day after Thanksgiving or December 24), it starts at that close.
  Written at the close or later, or on a weekend or holiday, it starts at the
  next session's close. So a view never starts at a close its writer could
  already see.
- `closes_at` is the trading day `horizon` sessions after `start_date`.
- The move is measured from the close of `start_date` to the close of
  `closes_at`.

Until the job runs, the form shows the same rule as an estimate.

### What the daily job scores (`mca learn`)

A step of the Daily close workflow, after the brief. It does nothing, and
says why, until the migration is applied and `app_owner` is set; it reads
and writes only the owner's rows, and writes each value once.

- **Market views.** Dates as above, as soon as a view exists. Once the close
  of `closes_at` is stored: `move` is the % return from the close of
  `start_date` (for over and under, the instrument's return minus the
  benchmark's, in percentage points), `hit` whether it went the way the view
  said. A view on something with no stored prices is voided at its close; a
  view whose close is still missing five sessions later is voided with the
  reason in `outcome`.
- **Principles, history.** `in_sample` is `history_test` as of the last close
  at or before `created_at`, computed once. A spec the test refuses is
  recorded as `{"error": ...}`.
- **Principles, forward.** For each principle not retired and not revised, a
  `predictions` row (kind "market") for each day after that last close on
  which its conditions held, at least `min_gap` (default: the horizon)
  sessions apart, due `horizon` sessions later; scored like a view when due.

`mca learn --dry-run` computes everything and writes nothing.

## Past-case research, episodes and analogies (migration 20261130000700, applied 2026-11-30)

- `case_studies`: the cause of one past move, keyed by (ticker, day), researched once, later, with
  hindsight. Every row has `hindsight = true` (a check). Only the daily job writes it, and only by insert
  (migration 20261130000800, applied 2026-12-01, refuses any update but marking it superseded, migration 20261201001000); any real sign-in reads it. The cause counts never
  read it. Nothing writes it while MCA_CASES is off.
- `episodes`, `analogies`: written by a by-hand Manual task as drafts. A signed-in user reads an episode
  only once its `status` is `shown`, and an analogy only once it and its episode are both shown. Status
  moves draft, then reviewed, then shown; past draft an episode needs `coverage` (`names`, `gone`) and a
  `validator` result. Any change to what an episode or analogy says sends it back to draft.
  Any episode already stored becomes a draft when the migration applies.
- `principles.analogy_id`: the analogy a claim came from, fixed once written. The browser may send it on
  insert, and only for a shown analogy.

The owner shows a reviewed episode and its analogy in the Supabase SQL editor (table owner):

```sql
update public.episodes  set status = 'shown' where slug = '<slug>' and status = 'reviewed';
update public.analogies set status = 'shown' where slug = '<slug>' and status = 'reviewed';
```

No role deletes a case study, an episode or an analogy. Research spending is recorded per row in
`cost_usd`; the month-to-date guard adds it to the briefs' spending before any paid research runs.

## Revenue for company results (migration 20261130000900, applied 2026-12-01)

Two nullable columns on `calendar_events`: `revenue_actual` and `revenue_expected` (dollars), from Finnhub's
earnings calendar. Additive only; grants are table-wide, so a signed-in reader sees them as the rest of the
table. Until the owner applies it and the analyst writes them, `event_explainers` shows revenue as null with
`revenue_note` "not stored yet".

## Withdrawing a wrong case study (migration 20261201001000, applied 2026-12-01)

A case study that passed its checks but is wrong could not be corrected: 0800 refuses updates, 0700 deletes,
and the key (ticker, day) a second row. This adds `superseded_at` and `superseded_reason`, set together and
once, by the table owner only (signed-in users have select alone); every other column stays fixed. The page
shows a superseded case as "researched, then withdrawn as wrong" with the reason, never as a cause, and it is
not researched again. The store reads `superseded_at` only when the column exists. The delete refusal now says
"mark it superseded" instead of pointing at a retire column that did not exist. Tests:
`analyst/tests/test_migration_1000.py`.

## Demo access: the owner and invited viewers (migrations 20261201001100 and 001200, applied 2026-12-01)

The owner's decision: real data for a small invited group, not open sign-up (the providers' terms were put to the
owner). Signing in alone no longer gives reads:
- `app_viewers`: the invite list, one lower-cased email per row, read and written by the table owner only.
  Add a viewer: `insert into public.app_viewers (email, note) values (lower(btrim('Viewer@Example.com')), 'school group');`
  remove one with `delete from public.app_viewers where email = lower(btrim('Viewer@Example.com'));`.
- `my_access()` (security definer, execute for `authenticated` only): `'owner'`, `'reader'` or `'none'` for the
  caller, nothing about any other account. `'reader'` needs the account's own `auth.users.email` on the list and
  `email_confirmed_at` set; user-editable metadata and the token's email claim are never read. An anonymous
  sign-in is `'none'`. The page calls it to choose what to show.
- `can_read()` = `my_access() in ('owner', 'reader')`: the read policy of every shared market and analysis table
  (instruments, prices, macro, calendar, features, anomalies, hypotheses, analog sets, sources, briefs,
  relationships, event reactions, case studies, and shown episodes and analogies). An uninvited account reads none.
- Column grants: no browser reads `briefs.draft` or `briefs.usage`, or a case study's `model`, `usage`,
  `cost_usd` or full `validator`; `case_studies.validator_ok` (generated from `validator -> 'ok'`) is the one
  validator field the page reads (the front end selects `ok:validator_ok`).
- `journal` and `agent_messages`: reads per user as before; inserts, updates and deletes for the owner only.

Two steps, so the live page never breaks: 1100 is additive (`validator_ok`, and the keep-fixed trigger leaves it
out, since a generated column is null in NEW in a BEFORE trigger); 1200 is everything above, applied once the
front end's `ok:validator_ok` select is deployed.

The daily job (the table owner) is unaffected. Tests, with the owner, an invited viewer and an uninvited account
(plus an unconfirmed invite, a spoofed email claim and anonymous sign-ins) on a filled database:
`analyst/tests/test_demo_access.py`.
