# `cause_candidates` in the data pack (for the web page)

Code-only, no model: `analyst/src/mca/stats/candidates.py`. Each card in `data_pack.cards[]` carries
`cause_candidates`, and the pack carries one top-level `cause_candidates` with the label and the rule.
The pack is stored with the day, so the page reads it from the same row as the cards.

These are **coincidences in time and industry, not explanations.** Show `label` on every item you display,
word for word. Do not write "because", "caused", "driven by" or anything that says one thing produced another.

## Pack level

```json
"cause_candidates": {
  "label": "Same-day candidate, not confirmed",
  "rule": "Listed by coincidence in time and industry, not as explanations. Order: ...",
  "cap": 3
}
```

## Per card: `cards[i].cause_candidates`

| field | type | meaning |
|---|---|---|
| `items` | array, at most `cap` | in the fixed order below |
| `more` | int | how many more were found and not listed |
| `peers_by` | `"industry"`, `"sector"`, `"fund_industry"`, `"fund_sector"` or null | how peers were chosen; null: none (indexes, rates, currencies) |
| `peer_group` | string or null | the industry or sector name |
| `peers` | int | how many peers were considered |
| `peer_note` | string, funds only | says the peers stand in for the fund's holdings, which are not stored; show it with fund cards |

Order of `items` (`kind`):

1. `own_event`: an event on the card's own ticker or one of its members.
2. `peer_event`: an event on a peer, rarest peer move first.
3. `peer_move`: a peer among the day's 10 rarest S&P 500 movers (the pack's `movers_by_rarity`), with no event of its own in the window.
4. `release`: a scheduled release with no ticker (CPI, JOBS ...).

Fields of an item:

| field | kinds | meaning |
|---|---|---|
| `kind`, `label` | all | as above |
| `event_key`, `name` | events, releases | from `calendar_events` |
| `ticker` | all (null for releases) | |
| `date`, `time_et` | events, releases | `time_et`: `"HH:MM"`, `"bmo"`, `"amc"` or null |
| `when` | events, releases | ready to show: "08:30 New York time on 2026-11-24", "before the open on ...", "after the close on ...", "on ..., time not known" |
| `peer_by`, `group` | peer kinds | as the card's `peers_by`, `peer_group` |
| `return` | peer kinds | the peer's return that day, a fraction (-0.031 is -3.1%) |
| `z`, `percentile` | peer kinds | how rare the peer's move was against its own history |
| `n_as_extreme`, `n_history` | peer kinds | "as large as this N times in M days"; null when the move could not be scored |

Window: only events after the prior close and before today's close (the cause-timing rule,
`brief/cause.py`). Earnings after today's close and anything public before the prior close are never listed.

## Example

`cause_candidates.example.json` is **synthetic** (`"synthetic": true`): the generated test panel, with
invented events. It shows the shape only. Its prices and dates are not real.
