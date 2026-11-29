# Phase 2 brief: shapes

Two JSON shapes cross from the analyst to the reading view.

## 1. The draft (what the writer returns)

`brief-draft.schema.json` (JSON Schema 2020-12, generated from
`src/mca/brief/schema.py`). Every text field is prose with references where
numbers go; the writer never types a number or a date.

| reference | points at |
|---|---|
| `{{card:<id>.<path>}}` | a field of the card with that id, e.g. `{{card:size-acn.lead.detail.return}}` |
| `{{pack.<path>}}` | any field of the day's data pack; lists take `[field=value]` or `[N]`, e.g. `{{pack.glance[ticker=SPY].return}}` |
| `{{source:N}}` | entry N (from 1) of the draft's `sources` |

An optional `|format` picks how code writes the value: `pct` (+1.23%, with a
real minus sign), `abs_pct`, `pct1`, `share` (99.9%), `yield` (4.25%), `bp`,
`int`, `abs_int`, `num1`, `num2`, `times` (3.2×), `one_in` (1 in 2,520),
`portion` (a part of a whole that can be negative: 62%, −20%),
`date` (June 26, 2026), `year`, `time` (2:05 p.m. ET, or "overnight"; the
value is a time with its zone), `text`, and the direction words `dir`
(rose / fell), `updown`, `abovebelow`, which are chosen from the value's sign.

## 2. The rendered brief (what the reading view shows)

Sample data: `../fixtures/rendered-briefs.json`, built from the synthetic
market for the five days `web/fixtures/briefs.json` uses (hand-written drafts,
no model). Regenerate it with
`python -c "from mca.brief import sample; sample.write_fixtures('fixtures/rendered-briefs.json')"`
from `analyst/`; a test fails if it goes stale.

```jsonc
{
  "synthetic": true,
  "version": "brief-draft/1",
  "briefs": [                      // newest first
    {
      "date": "2024-12-03",
      "draft": { ... },            // the draft as written (shape 1), kept so a brief can be re-rendered
      "rendered": {
        "version": "brief-draft/1",
        "date": "2024-12-03",
        "headline":   [Segment],   // one sentence
        "summary":    [Segment],
        "watch_next": [Segment],   // may be []
        "cards": [                 // the data pack's order, one per pack card
          {
            "id": "volume-ktos",   // the pack card's id: join on it for the evidence panels
            "check": "volume", "label": "Volume", "subject": "KTOS",
            "ticker": "KTOS",      // null for a pair or the whole market
            "basis": "unexplained",           // reported | inferred | unexplained
            "basis_text": "No cause found",   // the label to show beside the explanation
            "title":         [Segment],
            "what_happened": [Segment],
            "explanation":   [Segment]
          }
        ],
        "sources": [{"url": "...", "title": "...", "publisher": "...", "published": "2023-12-19"}],
        "problems": []             // renderer problems; never publish a brief with any
      },
      "text_final": "...",         // the same brief as plain text, from the same render
      "validator": {"ok": true, "errors": [], "warnings": [], "checked": {...}}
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
