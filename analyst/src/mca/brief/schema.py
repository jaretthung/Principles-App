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

`cause_type` names the kind of cause (CAUSE_TYPES), so causes can be counted
across days and joined to what followed; `channel` is one sentence on how the
cause reached the card, shown with the reading unless `channel_sourced`; `via`
lists the market paths it took (VIA), as data only.
"""

from __future__ import annotations

import copy
from typing import Any

VERSION = "brief-draft/3"   # 2: a card's cause in reported and reading; 3: cause_type, channel, via, day_cause
VERSION_GIST = "brief-draft/4"   # 4: each source's gist (behind the MCA_CASES switch until the page reads it)
VERSION_EXPLAINERS = "brief-draft/5"   # 5: /4 plus explainers[] for the day's events and each source's `about`
GIST_MAX = 200
GIST_RULE = ("One sentence, at most 200 characters, in your own words: what the source reports. Never a quote "
             "and no figures.")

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
# What kind of cause a card has, so causes can be counted and compared across days. The first five are
# about the company itself or a peer, the next seven about the market; none_found is the unexplained card.
# Events (the first nine) happen at a time a source can give; the next three are conditions with no single time.
CAUSE_TYPES = {
    "own_results": "the company's own results or guidance",
    "own_news": "other news about the company itself (a product, a recall, management, a lawsuit, a filing)",
    "deal": "a merger, acquisition, stake, spin-off or financing involving the company",
    "analyst_rating": "an analyst's rating or price-target change",
    "peer_read_through": "a peer's or supplier's or customer's results or news, read across to this company",
    "economic_data": "an economic release (jobs, inflation, activity)",
    "central_bank": "a central bank decision, minutes or speaker",
    "government_policy": "a government or regulator's policy: tariffs, taxes, rules, spending",
    "geopolitical": "a war, conflict, election or diplomatic event",
    "rates_or_dollar": "a move in yields or the dollar with no origin found or sourced",
    "commodity": "a move in oil, metals or farm goods with no origin found or sourced",
    "flows": "positioning or flows: rotation, rebalancing, options expiry, index changes, margin calls",
    "none_found": "no cause found (basis unexplained)",
}
EVENT_TYPES = tuple(list(CAUSE_TYPES)[:9])          # an event: a reported card needs its cause_time
CONDITION_TYPES = ("rates_or_dollar", "commodity", "flows")
# How the cause reached the card, as data; checked only against this list, never rendered as a fact.
VIA = ("rates", "dollar", "oil", "credit", "volatility", "peer", "index")
TIE_BREAK = ("When a data release, a central bank, a policy or a geopolitical event moved yields, the dollar or "
             "a commodity, and that move hit the card, the type is the origin (economic_data, central_bank, "
             "government_policy or geopolitical) and the path goes in `via`; rates_or_dollar and commodity "
             "only when no origin was found or sourced.")
# The day's cause is about the whole market: only the market types.
DAY_CAUSE_TYPES = ("economic_data", "central_bank", "government_policy", "geopolitical", "rates_or_dollar",
                   "commodity", "flows", "none_found")
# How a card's move relates to the day's cause, stored for counting.
RELATIONS = {
    "with_day": "moved the way the day's cause pushed the market",
    "against_day": "moved against the day's cause",
    "unrelated": "moved for a reason unrelated to the day's cause",
    "no_day_driver": "the day has no cause found (day_cause is none_found)",
}
DAY_LABEL = "What drove the day"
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

def _cause_props(types, channel_example: str) -> dict[str, Any]:
    return {
        "basis": {"enum": list(BASIS), "description": "; ".join(f"{k}: {v}" for k, v in BASIS.items())},
        "cause_type": {"enum": list(types),
                       "description": "The kind of cause: " + "; ".join(f"{k}: {v}" for k, v in CAUSE_TYPES.items()
                                                                        if k in types)
                                      + ". none_found if and only if basis is 'unexplained'. " + TIE_BREAK
                                      + " One type only: the main cause."},
        "channel": {"type": "string", "maxLength": 300,
                    "description": f"One sentence: how the cause reached it ({channel_example}). Shown with "
                                   "`reading` unless channel_sourced, when it cites the source that states it. "
                                   "Empty only for none_found. " + TEXT_RULES},
        "channel_sourced": {"type": "boolean",
                            "description": "True only when a cited source states the channel; the channel then "
                                           "cites it with {{source:N}}."},
        "via": {"type": "array", "items": {"enum": list(VIA)},
                "description": "Optional: the market paths the cause travelled by, zero or more of "
                               + ", ".join(VIA) + ". Empty for none_found."},
        "cause_time": copy.deepcopy(CAUSE_TIME),
    }


REASON_RELEASE_DAY = "release_day"   # reason_key on a model brief with no card (plan 5, brief.release_day)
DRAFT_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": VERSION,
    "title": "Draft brief for one trading day",
    "type": "object",
    "additionalProperties": False,
    "required": ["date", "headline", "summary", "day_cause", "cards", "watch_next", "sources"],
    "properties": {
        "date": {"type": "string", "description": "The data pack's date, copied exactly."},
        "headline": {**_TEXT, "maxLength": 240, "description": "One or two short sentences on the day. " + TEXT_RULES},
        "summary": {**_TEXT, "maxLength": 1500,
                    "description": "Two to four sentences. On a quiet day, say it was quiet. " + TEXT_RULES},
        "day_cause": {
            "type": "object",
            "additionalProperties": False,
            "description": f"Before the cards: what drove the market as a whole today, shown under \"{DAY_LABEL}\". "
                           "Same fields as a card's cause; only the market cause types; its text uses the pack's "
                           "facts only, never a card's.",
            "required": ["reported", "reading", "basis", "cause_type", "channel", "channel_sourced"],
            "properties": {
                "reported": {"type": "string", "maxLength": 1500,
                             "description": "What the sources and the pack's facts say drove the day. Every "
                                            "sentence cites a source or is a fact sentence. " + TEXT_RULES},
                "reading": {"type": "string", "maxLength": 1200,
                            "description": f"Your own reading of the day's cause, shown under \"{READING_LABEL}\"; "
                                           "never empty when basis is 'inferred' or 'unexplained'. " + TEXT_RULES},
                **_cause_props(DAY_CAUSE_TYPES, "\"The tariffs raised the odds of a slowdown, which hit every "
                                                "stock tied to growth.\""),
            },
        },
        "cards": {
            "type": "array",
            "description": "One entry per card in the data pack.",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "title", "what_happened", "reported", "reading", "basis", "cause_type", "channel",
                             "channel_sourced", "relation_to_day"],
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
                    **_cause_props(CAUSE_TYPES, "\"Higher yields cut the value of distant profits, which "
                                                "weighs most on software stocks.\""),
                    "relation_to_day": {"enum": list(RELATIONS),
                                        "description": "How this card's move relates to day_cause: "
                                                       + "; ".join(f"{k}: {v}" for k, v in RELATIONS.items())
                                                       + "."},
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
        # Set by code on a stored release-day brief (plan 5), never by the writer: draft_schema leaves them out of
        # the schema a writer is given.
        "reason_key": {"enum": [REASON_RELEASE_DAY],
                       "description": "Why a brief with no card was written by the model: release_day (plan 5). "
                                      "Absent on every other brief."},
        "release_day": {
            "type": "object", "additionalProperties": False, "required": ["events"],
            "description": "The releases that called for the release-day brief, exactly as code computes them from "
                           "the pack (release_day_trigger): rule principle (the release met the whole condition of "
                           "each principle in principles_fired) or size (no principle's condition met, and a surprise "
                           "of at least one typical surprise).",
            "properties": {"events": {"type": "array", "minItems": 1, "items": {
                "type": "object", "additionalProperties": False,
                "required": ["event_key", "rule", "principles_fired"],
                "properties": {"event_key": {"type": "string"},
                               "rule": {"enum": ["principle", "size"]},
                               "principles_fired": {"type": "array", "items": {"type": "string"},
                                                    "description": "Principle ids only, as the pack stores them."}}}}}},
    },
}
CODE_ONLY = ("reason_key", "release_day")   # in DRAFT_SCHEMA for the stored draft; never in a writer's schema


QUOTE_WORDS = 40   # the planner, 2026-12-01: whole sentences in filings and wire copy run long
QUOTE_CHARS = 400
GUIDANCE = ("raised", "maintained", "lowered", "withdrawn", "not_given")
FOMC_TONE = ("hawkish", "dovish", "as_expected")
EXPLAINER_RULE = ("Sentences of your own about this event, each citing a source with {{source:N}}. No {{fact:...}} "
                  "and no typed numbers: code shows the release's numbers beside your words. ")


def explainer_ids(pack: dict) -> list[str]:
    """The ids of the day's explainers the writer may write about: those code built (status pass)."""
    return [i["id"] for i in ((pack.get("event_explainers") or {}).get("items") or []) if i.get("status") == "pass"]


def headline_units(pack: dict) -> list[str]:
    """The units of the day's macro headlines (the units a consensus may be given in)."""
    out = []
    for i in (pack.get("event_explainers") or {}).get("items") or []:
        u = (i.get("expectations") or {}).get("units")
        if i.get("kind") != "earnings" and u and u not in out:
            out.append(u)
    return out


def _explainers_schema(ids: list[str], units: list[str]) -> dict[str, Any]:
    src = {"type": "integer", "minimum": 1, "description": "N of the cited source in `sources`"}
    return {
        "type": "array", "maxItems": len(ids),
        "description": "One entry per event explainer you have something sourced to say about (at most one each). "
                       "An expectation word (expected, consensus, forecast, beat, missed, hotter or cooler than "
                       "expected) needs a validated `consensus` for that event (or, for company results, code's "
                       "provider estimate). Code never treats its simple stand-in as a consensus.",
        "items": {
            "type": "object", "additionalProperties": False,
            "required": ["event", "consensus", "guidance", "fomc_tone", "what_happened", "why_it_mattered"],
            "properties": {
                "event": {"enum": ids, "description": "The explainer's id from the pack's event_explainers."},
                "consensus": {"description": "Macro releases only: the forecasters' consensus for the headline "
                                             "as a cited source states it, or null. The quote is copied word for "
                                             "word from that source and holds the number.",
                              "oneOf": [{"type": "null"}, {
                                  "type": "object", "additionalProperties": False,
                                  "required": ["value", "units", "source", "quote"],
                                  "properties": {"value": {"type": "number"},
                                                 "units": {"enum": units} if units else {"type": "string"},
                                                 "source": src,
                                                 "quote": {"type": "string", "maxLength": QUOTE_CHARS,
                                                           "description": f"Verbatim, at most {QUOTE_WORDS} words."}}}]},
                "guidance": {"description": "Company results only: what the company did with its outlook, as a "
                                            "cited source states it, or null. The quote is copied word for word "
                                            "from that source and says it (raised, lowered, maintained, withdrawn, "
                                            "or no guidance given).",
                             "oneOf": [{"type": "null"}, {
                                 "type": "object", "additionalProperties": False,
                                 "required": ["direction", "source", "quote"],
                                 "properties": {"direction": {"enum": list(GUIDANCE)}, "source": src,
                                                "quote": {"type": "string", "maxLength": QUOTE_CHARS,
                                                          "description": f"One or more whole sentences, verbatim, at "
                                                                         f"most {QUOTE_WORDS} words."}}}]},
                "fomc_tone": {"description": "FOMC only: the statement against what markets expected, as a cited "
                                             "source states it, or null. The quote is copied word for word from "
                                             "that source and holds the tone (hawkish, dovish, as expected).",
                              "oneOf": [{"type": "null"}, {
                                  "type": "object", "additionalProperties": False,
                                  "required": ["direction", "source", "quote"],
                                  "properties": {"direction": {"enum": list(FOMC_TONE)}, "source": src,
                                                 "quote": {"type": "string", "maxLength": QUOTE_CHARS,
                                                           "description": f"One or more whole sentences, verbatim, "
                                                                          f"at most {QUOTE_WORDS} words."}}}]},
                "what_happened": {"type": "string", "maxLength": 900,
                                  "description": "Two to four sentences. " + EXPLAINER_RULE + TEXT_RULES},
                "why_it_mattered": {"type": "string", "maxLength": 500,
                                    "description": "One or two sentences. A cause no source confirms is a "
                                                   "same-day candidate, not confirmed. " + EXPLAINER_RULE + TEXT_RULES},
            },
        },
    }


RELEASE_EXPLAINER_RULE = ("Sentences of your own about this release, in words only. There are no sources today: "
                          "cite none. No {{fact:...}} and no typed numbers: code shows the release's numbers beside "
                          "your words. ")


def release_day_explainers_schema(ids: list[str]) -> dict[str, Any]:
    """The release-day brief's explainers (plan 5): brief-draft/5's entry for the triggering releases only (`ids`),
    with no consensus, guidance or FOMC tone (each pinned null: there is no research step, so nothing is sourced)."""
    s = _explainers_schema(ids, [])
    s["description"] = ("One entry for each release listed: what it is and what it measures, and why markets "
                        "follow it. There is no consensus here and code never treats its simple stand-in as one, so "
                        "do not write expected, consensus, forecast, beat, missed, or hotter or cooler than expected.")
    s["minItems"] = len(ids)
    props = s["items"]["properties"]
    for k in ("consensus", "guidance", "fomc_tone"):
        props[k] = {"type": "null", "description": "Always null on the release-day brief: there are no sources."}
    props["what_happened"]["description"] = "Two to four sentences. " + RELEASE_EXPLAINER_RULE + TEXT_RULES
    props["why_it_mattered"]["description"] = ("One or two sentences. Do not say the release caused any move. "
                                               + RELEASE_EXPLAINER_RULE + TEXT_RULES)
    return s


def draft_schema(pack: dict, gist: bool = False, explainers: bool = False) -> dict[str, Any]:
    """DRAFT_SCHEMA pinned to one day: its date, and exactly its card ids. `gist`: brief-draft/4, where every
    source carries a gist. `explainers`: brief-draft/5, which adds explainers[] for the day's events and each
    source's `about` (the explainer and card ids it bears on); it implies the gist."""
    s = copy.deepcopy(DRAFT_SCHEMA)
    for k in CODE_ONLY:
        s["properties"].pop(k)
    gist = gist or explainers
    if explainers:
        eids, cids = explainer_ids(pack), [c["id"] for c in pack.get("cards", [])]
        s["properties"]["explainers"] = _explainers_schema(eids, headline_units(pack))
        s["required"] = [*s["required"], "explainers"]
        src = s["properties"]["sources"]["items"]
        src["properties"]["about"] = {"type": "array", "minItems": 1, "items": {"enum": [*eids, *cids]},
                                      "description": "The explainer and card ids this source bears on (one or more)."}
        src["required"] = [*src["required"], "about"]
    if gist:
        src = s["properties"]["sources"]["items"]
        src["properties"]["gist"] = {"type": "string", "maxLength": GIST_MAX, "description": GIST_RULE}
        src["required"] = [*src["required"], "gist"]
        s["$id"] = VERSION_EXPLAINERS if explainers else VERSION_GIST
    ids = [c["id"] for c in pack.get("cards", [])]
    s["properties"]["date"]["const"] = pack["date"]
    cards = s["properties"]["cards"]
    cards["items"]["properties"]["id"]["enum"] = ids
    cards["minItems"] = cards["maxItems"] = len(ids)
    from .cause import event_keys

    keys = event_keys(pack)
    for ct in (cards["items"]["properties"]["cause_time"], s["properties"]["day_cause"]["properties"]["cause_time"]):
        if keys:
            ct["oneOf"][0]["properties"]["event"]["enum"] = keys
        else:
            ct["oneOf"] = ct["oneOf"][1:]  # no events in the pack: only a source's time
    from . import facts as facts_mod

    wn = watch_next_description({f.name for f in facts_mod.available(pack)})
    if wn is not None:
        s["properties"]["watch_next"]["description"] = wn
    return s


def watch_next_description(have: set[str]) -> str | None:
    """watch_next's description for a day whose facts are `have` (facts.available's names, the list the validator
    and the facts text read): None keeps DRAFT_SCHEMA's, which names {{fact:pack.next}}, on a day that has it. On a
    day without it the description names no fact the day lacks (unit 4, 2026-12-10): nothing scheduled, or, when
    pack.next cannot be built but single events can (an event with no name or date beside others), at most one of
    those, as next_split already allows."""
    if "pack.next" in have:
        return None
    singles = sorted(n for n in have if n.startswith("pack.next_event."))
    if not singles:
        return "Leave empty: the data pack lists nothing scheduled next. " + TEXT_RULES
    named = " or ".join(f"{{{{fact:{n}}}}}" for n in singles)
    return (f"What is scheduled next: at most one of {named}; the grouped next-events fact does not exist today, "
            "and two next-event facts are refused. " + TEXT_RULES)
