"""What the Phase 2 writer returns: a draft brief, as JSON Schema.

The writer is given one day's data pack and returns a draft through a tool
whose input schema is `draft_schema(pack)`. Every text field is prose with
facts (see facts.py) where numbers go; code writes them. The schema for
a given day lists that day's card ids, so a draft cannot name a card that
does not exist. `DRAFT_SCHEMA` is the same schema without the day's values,
for the reading view and for documentation.

A draft covers every card, in any order (the renderer uses the pack's order).
A card's cause is in two fields: `reported`, where every sentence cites a
source or is a fact sentence, and `reading`, the writer's own inference and
negative findings, shown under READING_LABEL. `basis` says how the cause is
known, so the reader can tell a cause a source reports from one the writer
inferred, and "unexplained" is a valid answer: a flag can be real and still
have no reason anyone has found.
"""

from __future__ import annotations

import copy
from typing import Any

VERSION = "brief-draft/2"   # 2: a card's explanation is split into reported and reading

TEXT_RULES = (
    "Prose. Never type a number, percentage, price, count, date or time, in digits or in words (\"three of the "
    "eleven sectors\", \"a dozen stocks\", \"two days\" are typed counts). Never state a size or rank in words "
    "of a market move (an ordinal, a multiple, a fraction or a period: second, twice, doubled, half, a tenth, a "
    "quarter, a decade) or claim a record or superlative (record, ever, unprecedented, never before, all-time, the most, the least, "
    "biggest, largest, smallest, highest, lowest, in N years): a fact's rarity clause says how extreme a move was. "
    "Never write a sentence beside a fact that leans on it: none that starts with so, and, nor, neither, same, "
    "likewise, ditto, as did, as was, or ends with too, as well, also, likewise, or has no verb (\"So did gold "
    "miners.\", \"Same for Broadcom.\", \"And gold miners.\", \"Gold miners too!\"); say it in full or not at "
    "all. Size and record words (an ordinal, a multiple, a fraction, a superlative) are allowed only in a "
    "sentence that cites the source making the claim, or for a period (the third quarter, the first half). "
    "Never undercut or move a fact in the next sentence (\"Not true.\", \"Earlier in the week.\", \"That did "
    "not happen.\"): your own sentences add context, never contradict, deny or re-date a fact. Numbers come only from facts: write "
    "{{fact:<name>}} and code writes the whole clause, its numbers and direction words included, exactly as the "
    "list of facts available for the day shows it. Use only names from that list; a fact takes no format. A sentence "
    "with a fact holds only facts, joined by a comma, semicolon or colon or the words and, as, while, but, and "
    "{{source:N}}: no other word before, between or after them (\"{{fact:...}}.\", \"{{fact:...}}, and "
    "{{fact:...}}.\"; not \"Today, {{fact:...}}.\", \"Chips led: {{fact:...}}.\"). Put your own words in a "
    "sentence of their own, with no fact in it. Two facts are joined by a semicolon, a colon, or and, as, while, "
    "but; a bare comma only inside a list that ends in and (\"{{fact:a}}, {{fact:b}} and {{fact:c}}\"), never "
    "alone between two facts (\"{{fact:a}}, {{fact:b}}.\" is a comma splice). Code shortens a fact's second "
    "mention of its instrument itself (\"its usual daily swing\"); write each fact by name all the same. "
    "One sentence holds one "
    "card's facts, or the pack's facts only, and names no instrument its facts are not about. A card's what_happened "
    "states its lead fact (marked lead in the list); a card's text uses only its own facts and the pack's. Name an "
    "instrument by hand or with a name reference ({{card:<id>.display}}, {{card:<id>.lead.detail.driver}}, "
    "{{pack.<path>.ticker}}); every other {{card:...}} or {{pack...}} reference, and any format, is an error. Name an "
    "instrument whose ticker is one letter by its reference, never typed by hand. A tenor or window (10-year, 3-month, "
    "200-day) is a name only directly before its noun (yield, note, bill, average, correlation): never \"a 20-day "
    "high\". Cite sources as {{source:N}}, N counting from 1 in `sources`; a source's date is "
    "{{source:N.published}}. A figure that is not in the data pack (from a news story) is described without the "
    "number; the cited source carries it."
)

BASIS = {
    "reported": "a cited source states this cause",
    "inferred": "consistent with the data and sources, but no source states it",
    "unexplained": "no cause found; say so plainly",
}
# The heading code puts over a card's `reading`.
READING_LABEL = "Our reading, not confirmed by a source"
# What a reader sees beside each card's cause.
BASIS_LABEL = {
    "reported": "Cause reported by a cited source",
    "inferred": "Cause inferred, not confirmed by a source",
    "unexplained": "No cause found",
}

_TEXT = {"type": "string", "minLength": 1, "description": TEXT_RULES}

# When the cause was public, as data (not prose), so code can check it came before the move.
CAUSE_TIME: dict[str, Any] = {
    "description": "When the cause in `reported` (or `reading`) became public. Give it whenever basis is 'reported' "
                   "(and may for 'inferred'); omit it for 'unexplained'. Either a scheduled event in the data pack "
                   "(events_today or events_prior), or the cited source's own time: precision 'minute' with a time "
                   "and its zone, or 'day' if the source gives only a date. Never a search result's page age.",
    "oneOf": [
        {"type": "object", "additionalProperties": False, "required": ["event"],
         "properties": {"event": {"type": "string", "description": "event_key of an event in the data pack"}}},
        {"type": "object", "additionalProperties": False, "required": ["source", "at", "precision"],
         "properties": {
             "source": {"type": "integer", "minimum": 1, "description": "N of the cited source in `sources`"},
             "at": {"type": "string", "description": "ISO 8601: a time with its zone for precision 'minute' "
                                                     "(e.g. 2024-10-23T16:05:00-04:00), a date for 'day'"},
             "precision": {"enum": ["minute", "day"]}}},
    ],
}

DRAFT_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": VERSION,
    "title": "Draft brief for one trading day",
    "type": "object",
    "additionalProperties": False,
    "required": ["date", "headline", "summary", "cards", "watch_next", "sources"],
    "properties": {
        "date": {"type": "string", "description": "The data pack's date, copied exactly."},
        "headline": {**_TEXT, "maxLength": 240, "description": "One or two short sentences on the day. " + TEXT_RULES},
        "summary": {**_TEXT, "maxLength": 1500,
                    "description": "Two to four sentences. On a quiet day, say it was quiet. " + TEXT_RULES},
        "cards": {
            "type": "array",
            "description": "One entry per card in the data pack.",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "title", "what_happened", "reported", "reading", "basis"],
                "properties": {
                    "id": {"type": "string", "description": "The card's id from the data pack."},
                    "title": {**_TEXT, "maxLength": 160},
                    "what_happened": {**_TEXT, "maxLength": 1200,
                                      "description": "What the flag measured and how rare it was. " + TEXT_RULES},
                    "reported": {"type": "string", "maxLength": 1500,
                                 "description": "What the sources and the data say about the cause. Every "
                                                "sentence cites a source ({{source:N}}) or is a fact sentence; "
                                                "no exceptions. Put anything you cannot source in `reading`. "
                                                "Empty if no source bears on the card. Evidence whose relation "
                                                "is 'context' describes today's move, not the flagged measure. "
                                                + TEXT_RULES},
                    "reading": {"type": "string", "maxLength": 1200,
                                "description": f"Your own reading of the cause, shown under \"{READING_LABEL}\": "
                                               "what the evidence is consistent with, and what the research did "
                                               "not find (\"No news about Texas Instruments itself turned up in "
                                               "the research.\"). No source needed. Facts here are only this "
                                               "card's own; no pack facts and no other instrument's. Empty if "
                                               "`reported` says it all; never empty when basis is 'inferred' or "
                                               "'unexplained'. " + TEXT_RULES},
                    "basis": {"enum": list(BASIS), "description": "; ".join(f"{k}: {v}" for k, v in BASIS.items())},
                    "cause_time": CAUSE_TIME,
                },
            },
        },
        "watch_next": {"type": "string", "maxLength": 800,
                       "description": "What is scheduled next, from events_next; empty if nothing. For two or "
                                      "more events use {{fact:pack.next}}, which groups those at the same time "
                                      "in one clause; never two pack.next_event facts. " + TEXT_RULES},
        "sources": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["url", "title", "publisher"],
                "properties": {
                    "url": {"type": "string", "format": "uri"},
                    "title": {"type": "string"},
                    "publisher": {"type": "string"},
                    "published": {"type": "string", "description": "ISO date, if the page gives one."},
                    "synthetic": {"type": "boolean",
                                  "description": "Test fixtures only: a made-up source. A live brief never sets it."},
                },
            },
        },
    },
}


def draft_schema(pack: dict) -> dict[str, Any]:
    """DRAFT_SCHEMA pinned to one day: its date, and exactly its card ids."""
    s = copy.deepcopy(DRAFT_SCHEMA)
    ids = [c["id"] for c in pack.get("cards", [])]
    s["properties"]["date"]["const"] = pack["date"]
    cards = s["properties"]["cards"]
    cards["items"]["properties"]["id"]["enum"] = ids
    cards["minItems"] = cards["maxItems"] = len(ids)
    from .cause import event_keys

    ct = cards["items"]["properties"]["cause_time"]
    keys = event_keys(pack)
    if keys:
        ct["oneOf"][0]["properties"]["event"]["enum"] = keys
    else:
        ct["oneOf"] = ct["oneOf"][1:]  # no events in the pack: only a source's time
    return s
