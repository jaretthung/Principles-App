# Principles and market views: migration 20261129000500 in plain words

For the front end. The migration is frozen and not yet applied; the owner applies it.

Tested on a local Postgres only.

Rule it enforces: the owner writes words and specs, never scores. What the owner writes is fixed once written; a change is a new row. Scores come from the daily job, which connects as the table owner and so is not subject to the policies. Triggers also stop the daily job from rewriting fixed columns or deleting rows, so a code bug cannot change history.

Statement by statement
1. app_owner (new): one row, the owner's user id.
   - No grants to anon or authenticated, RLS on with no policies.
   - owner_uid() (security definer, search_path '') returns it; only authenticated may execute it.
   - While it is empty, nobody can insert principles or market views. The owner sets it once in the SQL editor (analyst/schema/README.md, "Who the owner is"):
     - select id, email, created_at from auth.users where not is_anonymous;   (or Authentication > Users, UID)
     - insert into public.app_owner (user_id) values ('<your user id>');
2. alter table principles. The existing table is kept, so its rows and the links from principle_tests and predictions stay. It adds:
   - supersedes_id: the principle this one revises. unique (a principle is revised once, the chain stays linear); on delete restrict; not self.
   - in_sample (jsonb): the history score, computed once by the daily job as of the last close at or before created_at.
   - origin_key (text, date|check_type|subject): which anomaly the claim came from. Survives a re-save of that day (anomaly ids change on every re-save). Filled from origin_anomaly_id on insert; filled for existing rows by the migration. After migration 20261130000600 (a one-line follow-up, applied after 0500) the browser cannot send it at all: the database always fills it.
3. principles_on_insert (BEFORE INSERT): test_spec must be a JSON object; fills origin_key.
   - A trigger, not a NOT VALID check: Postgres re-checks those on every update, so an older row with another spec could never be updated again (not even by a re-save's on delete set null). The spec never changes after insert, so an insert check is complete.
4. principles_keep_fixed (BEFORE UPDATE):
   - refuses any change to user_id, statement, mechanism, conditions, prediction, test_spec, confidence, type, origin_date, origin_key, supersedes_id or created_at;
   - origin_anomaly_id may only go to null (re-saving a day deletes its anomalies, on delete set null);
   - in_sample is set once, then frozen;
   - a signed-in user may set status only to draft, testing or retired. supported and revised are verdicts, set by code;
   - sets updated_at.
5. market_views (new; renamed from views).
   - Owner columns:
     - instrument, and benchmark (needed exactly when direction is over or under, and different from the instrument);
     - direction: up, down, over or under;
     - horizon: 1–252 sessions;
     - reason (not blank);
     - cause_type (optional): the brief's 12 cause kinds, none_found excluded;
     - principle_id (optional).
   - Code columns: start_date, closes_at, move, hit, outcome (jsonb), scored_at.
   - user_id defaults to auth.uid() and created_at to now(); the browser cannot send either.
   - Starts at the first NYSE close strictly after created_at (13:00 on half days; weekends and holidays roll forward); closes_at = horizon sessions later. clock.first_close_after / clock.sessions_after; rule in analyst/schema/README.md.
6. Indexes: market_views (user_id, created_at); market_views (principle_id); market_views (closes_at) where scored_at is null.
7. market_views_keep_fixed (BEFORE UPDATE): owner columns never change; start_date and closes_at set once; score columns frozen once scored_at is set.
8. refuse_delete (BEFORE DELETE on principles and market_views): raises for every role, the daily job included.
9. principle_link_same_owner (BEFORE INSERT on principles and market_views): a revision may supersede, and a view may cite, only a principle of the same owner.
10. RLS:
   - old "for all" policies on principles, principle_versions, principle_tests, predictions dropped;
   - select own rows on all five tables;
   - insert own rows on principles and market_views only if user_id = owner_uid() and the sign-in is not anonymous;
   - update own rows on principles (the grant limits it to status);
   - no delete policy.
11. Grants: revoke all on the five tables from anon and authenticated; select to authenticated; insert on principles (statement, mechanism, conditions, prediction, test_spec, confidence, type, origin_date, origin_anomaly_id, origin_key, supersedes_id; 0600 removes origin_key); update (status) on principles; insert on market_views (instrument, benchmark, direction, horizon, reason, cause_type, principle_id).

Decisions taken (planner, 10:26 and reviewer)
a. One principles table (existing rows kept). b. in_sample written by the daily job. c. start_date/closes_at by the daily job, rule as above. d. principle_tests, predictions, principle_versions read-only for the owner; predictions.followed waits for its own insert path. e/B2. owner status limited to draft, testing, retired. f. table named market_views. g. db-init refuses a database holding instruments unless --force --database <name>.
B1. re-saving a day a principle cites no longer aborts; origin_key keeps the link. B3. app_owner. B4. no deletes. L1. usage entries carry finished_at; the late-label rule uses it (older entries: at + 2 h).
B6 (front end): web/ on claude/intelligent-goodall-0544a9 (8771b3a) reads only briefs; nothing writes principles, principle_versions, principle_tests or predictions.

What the front end needs
Screen 1: a principle form (no model).
- Claim (statement), required. Mechanism (optional, one line).
- Test spec from controls, never typed JSON: 1–3 condition rows (series picker: prices, macro, brief labels with "strong only" / "strong or weak"; op; number), target, benchmark for over/under, horizon 1–252 (default 5), expect up/down/over/under. Writes {conditions, target, benchmark, horizon, expect}.
- Confidence (optional, 0–1). Optional origin: origin_anomaly_id when started from a flag (origin_key fills itself; do not send it).
- Insert into principles with only the granted columns. Only the owner's account can insert; anyone else gets a permission error.
- Revise: same form prefilled, inserts a new row with supersedes_id = old id. Show "revised" on any row another row supersedes (derived).
- Read back: in_sample (empty: "scored after tonight's run"), forward record from predictions, side by side, never blended; show label_note when present.
- Status control: draft, testing, retired only. Show "supported" when code has set it.
- No delete button anywhere.
Screen 2: a market view form (under a minute).
- instrument; direction (four buttons); benchmark only for over/under (default SPY); horizon chips 1, 5, 20, 60; reason (one line, required); cause_type (optional chips, collapsed); principle (optional picker of the owner's principles).
- Insert into market_views with only those seven columns.
- After saving: "starts at the close of <date>" from the rule above until start_date and closes_at arrive; no edit or delete; a correction is a new view.
- List: open views by closes_at, then scored views with hit and move. Running record: n, hit rate, average move on hits and misses, by horizon.

What the daily job will add (code, after the owner applies 0500; not built)
- market_views: set start_date and closes_at, then score due views; owner's rows only (user_id = app_owner.user_id).
- principles: set in_sample once (history_test as of the last close at or before created_at, labels = counted brief labels); owner's rows only.
- predictions: append triggers after created_at, score them at due_date.

## For the forms (pinned 2026-11-30)

### (1) `principles.test_spec`

Checked by `stats/history_test.validate` (the daily job refuses anything else and records the error in
`in_sample`):

```json
{"conditions": [{"series": "z:SOXX", "op": "<=", "value": -2}],
 "target": "SOXX", "benchmark": "SPY", "horizon": 5, "expect": "under",
 "start": "2005-01-01", "min_gap": 5}
```

- Keys: only `conditions`, `target`, `benchmark`, `horizon`, `expect`, `start`, `min_gap`.
- `conditions`: a non-empty list of `{series, op, value}`. All must hold on a day. `op` is one of `>` `>=` `<`
  `<=`, and `value` is a number.
- `target` is a stored ticker. `benchmark` is optional, but required for `over`/`under`.
- `horizon` is an integer from 1 to 252 sessions after the trigger day's close.
- `expect` is `up`, `down`, `over` or `under`.
- `start` (ISO date) and `min_gap` (sessions between cases; defaults to `horizon`) are optional.

Series, with the units `value` is in:

| series | value units |
|---|---|
| `return:<TICKER>` | one-day return as a fraction (-0.02 is -2%) |
| `return_<N>d:<TICKER>` (N up to 999) | N-day return, fraction |
| `z:<TICKER>` | one-day return in usual daily swings (robust z) |
| `macro:<SERIES>` | level: DGS3MO, DGS2, DGS10, DGS30, T10Y2Y (% points), VIXCLS, BAMLH0A0HYM2, BAMLC0A0CM (% points), DTWEXBGS, DCOILWTICO, T10YIE |
| `macro_chg_bp:<SERIES>` | one-day change in basis points |
| `feature:<NAME>` | spy_ret_1d, spy_ret_5d, spy_ret_20d, spy_dist_200d, spy_rvol_20d, vix_level, vix_chg_1d, y10_chg_1d_bp, y10_chg_20d_bp, curve_2s10s, curve_chg_20d_bp, hy_oas, hy_oas_chg_20d_bp, dollar_ret_20d, oil_ret_20d, gold_ret_20d, breadth_1d, breadth_10d, rsp_spy_20d, iwm_spy_20d, stock_bond_corr_60d (units as named: `_bp` basis points, `_ret_` fractions) |
| `cause:<cause_type>` | brief label, see below |
| `via:<path>` | brief label |
| `card_cause:<TICKER>:<cause_type>` | brief label |
| `relation:<TICKER>:<relation>` | brief label |

Brief labels are counted only from briefs the model wrote before the next session opened. A label series is:
- **2** on a day with a strong label (a reported cause whose timing fits, or no cause found);
- **1** with a weak label;
- **0** on a day with a counted brief but no such label;
- empty (no case, never "no") on a day with no counted brief.

So `{"op": ">=", "value": 2}` means strong only, and `>= 1` includes weak.
- cause_type: own_results, own_news, deal, analyst_rating, peer_read_through, economic_data, central_bank,
  government_policy, geopolitical, rates_or_dollar, commodity, flows, none_found
- via: rates, dollar, oil, credit, volatility, peer, index
- relation: with_day, against_day, unrelated, no_day_driver
- `surprise:<EVENT>` is refused until the surprise table exists.

### (2) `principles.type`

`market` (the default) or `personal`.

### (3) Which anomaly a card came from

A pack card carries its `check` and `subject`, and the pack its `date`. Together these are the anomaly's
unique key, `anomalies (date, check_type, subject)`. The card `id` is a slug of the same two, for prose; it is
not the anomaly id.

Anomaly ids are **not** stable: re-saving a day deletes and re-inserts its anomalies. Then
`principles.origin_anomaly_id` goes to null, while `origin_key` keeps the link. So the browser:

1. reads the id at the moment of saving: `select id from anomalies where date = <pack.date> and check_type =
   <card.check> and subject = <card.subject>` (signed-in users can read anomalies);
2. inserts the principle with `origin_anomaly_id` = that id and `origin_date` = the pack's date.

The insert trigger fills `origin_key` = `date|check|subject` from the id. The browser cannot send
`origin_key` (migration 0600). If the lookup finds no row (the day is being re-saved), wait and retry; never
send a guessed id.

### (4) Market view horizons

The form offers **1, 5, 20, 60** sessions; the table accepts 1 to 252. Fields:
- `direction`: `up`, `down`, `over`, `under`. `over`/`under` need a `benchmark`, and the others must not have one.
- `instrument` and `benchmark` must be stored tickers. Anything else is voided by the daily job: "no price
  history for X: views are scored on traded instruments".

A view starts at the first close strictly after it is written. The pack's `session.next_date` and
`session.next_close` (a time with its zone, 13:00 on half days) say which close that is for a view written
after the pack's own close. Once `next_close` has passed, the browser should say "starts at the next close"
rather than a date. The daily job sets the real `start_date` and `closes_at` (`clock.first_close_after`,
`clock.sessions_after`).

### (f) Units of `market_views.move` and `outcome`

`move` is in **percentage points**: 1.84 means +1.84%. This is not a fraction, unlike the pack's returns.
- For `up`/`down` it is the instrument's % return from the close of `start_date` to the close of `closes_at`.
- For `over`/`under` it is the instrument's % return minus the benchmark's, in percentage points.

`outcome.units` says which: `"%"`, or `"percentage points (target minus benchmark)"`. Never basis points.
`outcome` also holds each leg's start and end close and `return_pct`. A voided view has `move` null and
`outcome.void` or `outcome.missing` instead.

### (g) Cards whose subject is not a ticker

| card check (subject) | instrument a view should use |
|---|---|
| `size`, `volume`, `own_way`, `streak` (`PEP:200d` -> PEP) | `card.ticker` |
| `broken_pair` (`A|B`) | instrument A, benchmark B, direction over/under |
| `fear_gauge` (`VIX`) | VIX: scored on the index level, which cannot be traded; offer it labelled so, or SPY |
| `under_surface` (`market:breadth`, `market:equal_weight_gap`) | RSP, benchmark SPY (equal weight against cap weight) |
| `under_surface` (`market:sector_spread`) | none: no single instrument; no form, or let the owner pick one |
| `news_spike` (`topic:<name>`) | none: a topic has no price; no form, or let the owner pick one |
| `data_surprise` (`event:<KEY>`) | none by default; SPY or TLT if the owner picks |
