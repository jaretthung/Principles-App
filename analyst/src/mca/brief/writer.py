"""Phase 2 writer, up to but not including the model call.

The writer makes two calls per day:

1. research: the day's data pack plus the server-side web-search tool. It
   returns plain notes, one section per card, listing each source found and
   when it became public.
2. write: the same pack plus step 1's notes. It returns the draft as JSON,
   constrained by the day's pinned draft schema through structured outputs
   (`output_config.format`). The candidate models reject a forced tool
   choice, so the schema is not sent as a forced tool.

`build_requests(pack)` returns both request bodies exactly as they would be
sent, and `dry_run(...)` writes them to a file for inspection. Nothing here
sends a request; this module has no client, no key and no network code.
send.py sends these same bodies (`mca write --send`, behind the manual
workflow's off-by-default `send` input).

Levers on cost (each a constant here, so they can be read and changed):
- research reads only what explains the cards (`research_pack`): the cards,
  the session and the day's and prior day's events with their reactions;
- the search cap is min(2 x cards + 2, MAX_SEARCHES); at most MAX_CARDS cards;
- a day with no cards needs no model: `template_draft` writes it from facts;
- the stable prefix (instructions, pack, facts, notes) carries cache_control,
  so a second write attempt reads it from the cache;
- `count_tokens=True` adds, beside each call, the count_tokens request that
  would measure it: the one switch from estimated to counted tokens.

The structured-outputs schema subset leaves out string lengths, numeric
bounds and array sizes, and takes `anyOf` where the draft schema says `oneOf`.
`api_schema` strips those, and `client_checks` lists what it stripped, so code
checks them after the reply (`check_stripped`), as the renderer and
validator check the rest.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

from . import facts as facts_mod
from .render import pack_hash
from .schema import (
    BASIS,
    CAUSE_TYPES,
    DAY_CAUSE_TYPES,
    DAY_LABEL,
    GIST_RULE,
    QUOTE_WORDS,
    RELATIONS,
    TEXT_RULES,
    TIE_BREAK,
    VERSION,
    VERSION_EXPLAINERS,
    VERSION_GIST,
    VIA,
    draft_schema,
    explainer_ids,
    release_day_explainers_schema,
)

CANDIDATE_MODELS = ("claude-opus-5-5", "claude-sonnet-5-5")
MODEL = CANDIDATE_MODELS[0]               # the one setting to change for the other candidate
MAX_CARDS = 8                             # also the pipeline's cap (config.max_cards), checked again here
MAX_SEARCHES = 20                         # the research step's hard cap on web searches
SEARCHES_PER_EXPLAINER = 3                # brief-draft/5: the planner, 2026-12-01
MAX_SEARCHES_EXPLAINERS = 30              # the cap with explainers
CACHE = {"type": "ephemeral"}             # 5 minutes: a rewrite follows the first attempt within minutes
# What the research step reads: what explains the cards, not the whole pack.
# Card keys for the page only (model_view). spans, spans_reason, spans_caveat: a fear_gauge card's VIX change over more
# than one session, for the page; the model reads its marker (vix_change_covers) and the facts' "over N sessions".
NOT_FOR_MODEL = ("chart", "past_cases", "spans", "spans_reason", "spans_caveat")
NOT_FOR_MODEL_TOP = ("conditions", "surprises", "event_explainers", "display")   # pack sections for the page only, not yet in the writer's facts
# Keys on a data_quality row the model is never shown: reason_keys is for the page (the planner, 2026-12-05);
# return is a held-back name's move, which the brief never states (the planner, 2026-12-16). The model keeps
# ticker and reason, which says why the name is held (a threshold, never the day's own return).
NOT_FOR_MODEL_DATA_QUALITY = ("reason_keys", "return")
# completeness keys the model is never shown: the nightly re-fetch's record (completeness.basis, mca.refetch), whose
# holds carry a held name's returns in their reasons (the planner and the reviewer, 2026-12-23, U-B1c).
NOT_FOR_MODEL_COMPLETENESS = ("basis",)
RESEARCH_KEYS = ("date", "session", "cards", "events_today", "events_prior", "reactions", "news")
EXPLAINER_KEY = "event_explainers"        # shown to the model only for brief-draft/5
WEB_SEARCH_TOOL = "web_search_20260209"   # the current version, with dynamic filtering of results
RESEARCH_NOTES = "<<RESEARCH_NOTES>>"     # step 2's placeholder for step 1's text
FALLBACK_BETA = "server-side-fallback-2026-07-01"

# Keywords the structured-outputs schema subset does not take; code checks them after the reply.
STRIPPED = ("minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
            "multipleOf", "minItems", "maxItems")
DROPPED_META = ("$schema", "$id")

RESEARCH_SYSTEM = """\
You research the causes of unusual market moves for a daily brief written after the US close.

You are given the part of one trading day's data pack that bears on its cards: the cards (the flags the \
brief will explain, ranked by rarity), each card's timing (how much of the move came overnight and when it was \
reached), the session times, and the scheduled events for that day and the day before, with how the \
market moved after them.

Start with the day itself, in a section headed "day": what moved the whole market today and why. Look at \
what the index, Treasury yields, the dollar and oil did and what news, data or policy drove them; spend a \
search or two on it before the cards. If nothing explains the day, say so.

Then, for each card, search for reporting that explains the flagged move. Prefer primary sources (company \
releases, filings, agency statements) and established news organisations. Look for what became public \
before or during the move; a story published after the close cannot be its cause, but say so if it is \
all you find.

Write plain notes, one section per card, headed by the card's id. For each source give:
- url, title, publisher, exactly as the page gives them;
- when it became public, as the page states it: a time with its zone, or only a date. Never use a \
search result's page age as the publication time; if the page gives no time, say so;
- in one or two sentences, what it says about the cause, without copying figures you would need to \
verify.
If you find nothing that explains a card, write "no cause found" for it. Do not guess. A card can be a \
real flag with no reason anyone has reported; that is a valid finding.

When a card is a sector, an index, a fund or a cross-asset move (a sector beating the market, a bond fund, \
the dollar, a commodity), stories that only say "X is up today as the sector rallies" restate the move. \
Spend searches on what could drive it instead: a rates or Treasury yield move, the dollar, oil or another \
commodity, a policy or regulatory headline, a central bank speaker, positioning or flows (rotation, \
rebalancing, options expiry). Say which drivers you checked and found nothing for.

A card's move may simply be the day's cause reaching it (a fund falling with the market on the day's news); \
say so when the sources show it, and still look for anything specific to the card.

Each card carries cause_candidates: events and moves that happened in the same window and touch the same \
company, industry or the whole market, listed by code because they coincide in time, not because anything \
shows they explain the move. Treat them as leads to search: check the first ones with a search where the \
budget allows, and report what a source says about them. A candidate no source connects to the move is not \
a cause; say "not confirmed" for it, or leave it out.

Never repeat a query: each search must differ from every earlier one in what it asks. Keep to the day and the \
cards in the pack, and stay within the search budget."""

WRITER_SYSTEM = """\
You write the daily market brief from one trading day's data pack and the research notes gathered for it.

Your reply is the draft brief as JSON, in the schema given. Code renders every number, so the rules on \
text matter more than style:

{text_rules}

For each card, choose its basis:
{basis}
Use "reported" only when a source in the research notes states the cause, and cite it. Use "inferred" \
when the data and sources are consistent with a cause that no source states. Use "unexplained" when \
nothing explains it, and say so plainly; that is a valid answer.

Each card's cause has two fields. `reported` is what the sources and the data say: every sentence in it \
cites a source with {{{{source:N}}}} or is a fact sentence, with no exceptions (a company's results, a \
scheduled event, another stock's move: each needs its source, or its fact). `reading` is yours: what the \
evidence is consistent with, why one explanation fits better than another, and what the research did not \
find ("No news about Texas Instruments itself turned up in the research."). It is shown under "Our \
reading, not confirmed by a source", needs no source, and holds only the card's own facts; pack facts go \
in `reported`.

Give each card a cause_type, the kind of its main cause, so causes can be compared across days:
{cause_types}
Use none_found when, and only when, the basis is "unexplained". {tie_break} Choose one type: the main cause.

`channel` is one sentence on how the cause reached this card: why tariffs on China hit a chip maker, why \
higher yields weigh on a utility. It is shown with your reading, so it needs no source; set channel_sourced \
only when a cited source states the channel itself, and then cite it in the sentence. Leave it empty for \
none_found. `via` lists, as data, the market paths the cause took (zero or more of {via}); leave it empty \
when none applies.

`day_cause` comes before the cards, shown under "{day_label}": what drove the market as a whole today, from \
the research notes' "day" section. It has the same fields as a card's cause (reported, reading, basis, \
cause_type, channel, channel_sourced, via, cause_time), takes only the market types ({day_types}), and its \
text uses only the pack's facts, never a card's. Then give each card its relation_to_day:
{relations}
A card's reading may refer to the day's cause in your own words ("it held up while the market fell on the \
day's cause"), never as a fact about the card. A card with nothing specific found stays none_found; with \
the day's cause stated above it, that is still informative.

When the basis is "reported", give cause_time: either a scheduled event from the pack (by its \
event_key), or the cited source's own publication time as the notes give it (precision "minute" with a \
time and its zone, or "day" with only a date). Never use a search result's page age.

A card's cause_candidates are leads the research step was asked to check, never findings: do not treat one \
as a cause, and never state one in `reported` unless a source in the research notes states it, cited.

List in `sources` only sources from the research notes, with their url, title and publisher exactly as \
given there, numbered by their order in the list; cite each one you list.

On a day the pack's verdict calls quiet, say it was quiet; do not use alarm words. Never call anything a \
record, a first or the biggest: a card's rarity fact says how extreme it was. Write one entry per card in the pack."""


RESEARCH_EXPLAINERS = """

The pack also holds event_explainers: the day's scheduled releases and company results as code read them. For \
each one with status "pass", spend up to three searches, in a section headed by its id:
- a macro release: the forecasters' consensus for its headline as published before the release (a survey such \
as Reuters', Bloomberg's or Dow Jones's), quoted word for word with its number, and what the release changed in \
how markets read the economy;
- company results: whether the company raised, maintained, lowered or withdrew its outlook, as the company or a \
report states it, quoted word for word as one or more whole sentences, and what drove the results;
- an FOMC decision: how the statement compared with what markets expected (hawkish, dovish or as expected), as a \
source states it in those words, quoted word for word as one or more whole sentences.
Quote a consensus, an outlook or a tone exactly, with its source's url, so it can be checked against the page. If no \
source gives one, write "no consensus found" (or no outlook, no tone): code then shows its own proxy, labelled as a \
proxy, and no outlook or tone."""

WRITER_EXPLAINERS = f"""

`explainers` holds your words on the day's event explainers (the pack's event_explainers with status "pass"), at \
most one entry each, and only where the research notes give you something sourced. Code shows each release's own \
numbers, its direction against code's proxy (or against your consensus once code has checked it) and how markets \
moved; you add what happened and why it mattered, in sentences that cite sources. Set `consensus` only for a macro \
release, from a source in the notes that states it: the quote copied word for word ({QUOTE_WORDS} words at most), \
its number in `value`. Code checks the quote against that source's text and refuses a consensus it cannot find \
there. Any claim about what was looked for beforehand (expected or unexpected, forecast, estimates, consensus, \
projected, predicted, anticipated, looked or called for, economists, analysts, a survey or poll, a surprise, beat, \
missed, hotter or cooler than expected, priced in, bet on, more than feared, the Street's view, a median call, \
caught off guard, bracing for) goes only beside a consensus you give, or, for company results, beside code's \
provider estimate. Set `guidance` only for company results and `fomc_tone` only for an FOMC decision, each from a \
cited source with a quote of one or more whole sentences copied word for word ({QUOTE_WORDS} words at most) that \
says it plainly, not negated or hedged: the outlook raised, lowered, maintained, withdrawn or not given; the tone \
word itself (hawkish, dovish) or "as expected". Code refuses one its quote does not state, and then refuses the \
words that rely on it; otherwise null. A second, independent reader then checks each consensus, outlook and tone \
against its source's sentences, and each paragraph you write: a claim it cannot confirm is removed, and an \
explainer that compares with expectations with no basis for them, or states a direction against code's reading, is \
not shown (code's own rendering of the event is). Outside the explainers (the headline, summary, what to watch, the \
day's cause and the cards), a sentence that compares a result with expectations (beat or missed estimates, hotter or \
weaker than expected, unexpectedly, a surprise drop), or gives the outlook of company results or the tone of an FOMC \
decision, cites a source whose `about` names that explainer (a card's own results count for the card) and agrees \
with what code accepted there; otherwise leave the claim to the explainer. Each source in `sources` lists in \
`about` the explainer and card ids it bears on."""


def use_explainers(pack: dict, explainers: bool) -> bool:
    """brief-draft/5 only when asked for and the pack has an explainer code built (status pass)."""
    return bool(explainers) and bool(explainer_ids(pack))


def model_view(pack: dict, explainers: bool = False) -> dict:
    """The pack as the model sees it: each card without NOT_FOR_MODEL (the chart and the past cases' windows
    are for the page; about 20 KB a card the model has no use for, and past outcomes invite "history says").
    `explainers` (brief-draft/5): event_explainers is shown too."""
    hide = tuple(k for k in NOT_FOR_MODEL_TOP if not (explainers and k == EXPLAINER_KEY))
    top = {k: v for k, v in pack.items() if k not in hide}
    if isinstance(top.get("data_quality"), list):   # see NOT_FOR_MODEL_DATA_QUALITY; the pack is not changed
        top["data_quality"] = [{k: v for k, v in r.items() if k not in NOT_FOR_MODEL_DATA_QUALITY}
                               if isinstance(r, dict) else r for r in top["data_quality"]]
    if isinstance(top.get("completeness"), dict) and any(k in top["completeness"] for k in NOT_FOR_MODEL_COMPLETENESS):
        top["completeness"] = {k: v for k, v in top["completeness"].items() if k not in NOT_FOR_MODEL_COMPLETENESS}
    return {**top, "cards": [{k: v for k, v in c.items() if k not in NOT_FOR_MODEL}
                             for c in pack.get("cards") or []]} if "cards" in pack else top


def research_pack(pack: dict, explainers: bool = False) -> dict:
    """The research step's input: the cards and what can explain them (RESEARCH_KEYS), nothing else; with
    `explainers`, the day's event explainers too."""
    view = model_view(pack, explainers)
    keys = (*RESEARCH_KEYS, EXPLAINER_KEY) if explainers else RESEARCH_KEYS
    return {k: view[k] for k in keys if k in view}


def search_cap(n_cards: int, n_explainers: int = 0) -> int:
    """Two searches a card (one on the card, one on what could drive it) and two on the day's cause; with
    explainers, SEARCHES_PER_EXPLAINER more for each, up to MAX_SEARCHES_EXPLAINERS in all."""
    if n_explainers:
        return min(2 * n_cards + 2 + SEARCHES_PER_EXPLAINER * n_explainers, MAX_SEARCHES_EXPLAINERS)
    return min(2 * n_cards + 2, MAX_SEARCHES)


def _cards(pack: dict) -> list[dict]:
    cards = pack.get("cards") or []
    if len(cards) > MAX_CARDS:
        raise ValueError(f"{len(cards)} cards: the writer takes at most {MAX_CARDS} (the pipeline's cap)")
    return cards


def research_request(pack: dict, *, model: str = MODEL, effort: str = "medium",
                     max_searches: int | None = None, max_tokens: int = 16000, fallbacks: bool = True,
                     explainers: bool = False) -> dict:
    """Step 1's request body: the cards' part of the pack, the research instructions and the web-search tool.
    `explainers` (brief-draft/5): the event explainers too, with their own searches."""
    cards = _cards(pack)
    n = len(cards)
    eids = explainer_ids(pack) if explainers else []
    top = MAX_SEARCHES_EXPLAINERS if eids else MAX_SEARCHES
    uses = min(max_searches, top) if max_searches is not None else search_cap(n, len(eids))
    ask = (f"Research the cause of each of the {n} cards in this pack ({', '.join(c['id'] for c in cards)})"
           + (f", and the {len(eids)} event explainers ({', '.join(eids)})" if eids else "")
           + f", with at most {uses} searches. Write your notes as described.")
    body: dict[str, Any] = {
        "model": model,
        "max_tokens": max_tokens,
        "stream": True,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": effort},
        "system": [{"type": "text", "text": RESEARCH_SYSTEM + (RESEARCH_EXPLAINERS if eids else "")}],
        "tools": [{"type": WEB_SEARCH_TOOL, "name": "web_search", "max_uses": uses}],
        "messages": [{"role": "user", "content": [
            # The turn resumes after each search with all of this before it: cached, it is re-read cheaply.
            {"type": "text", "text": _pack_text(research_pack(pack, bool(eids)), bool(eids)),
             "cache_control": CACHE},
            {"type": "text", "text": ask},
        ]}],
    }
    return _with_fallbacks(body, fallbacks)


GIST_SYSTEM = ("\n\nGive every source in `sources` a gist. " + GIST_RULE + " It is shown under the source's "
               "title and beside the causes that cite it.")


def write_request(pack: dict, *, model: str = MODEL, effort: str = "high",
                  max_tokens: int = 32000, fallbacks: bool = True, gist: bool = False,
                  explainers: bool = False) -> dict:
    """Step 2's request body: the pack, step 1's notes (a placeholder here) and the pinned draft schema.
    `gist`: brief-draft/4, each source with a gist. `explainers`: brief-draft/5 (implies the gist), when the
    pack has an explainer (use_explainers)."""
    _cards(pack)
    explainers = use_explainers(pack, explainers)
    gist = gist or explainers
    version = VERSION_EXPLAINERS if explainers else VERSION_GIST if gist else VERSION
    body: dict[str, Any] = {
        "model": model,
        "max_tokens": max_tokens,
        "stream": True,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": effort,
                          "format": {"type": "json_schema",
                                     "schema": api_schema(draft_schema(pack, gist, explainers))}},
        "system": [{"type": "text", "text": WRITER_SYSTEM.format(
            text_rules=TEXT_RULES, basis="\n".join(f"- {k}: {v}" for k, v in BASIS.items()),
            cause_types="\n".join(f"- {k}: {v}" for k, v in CAUSE_TYPES.items()), tie_break=TIE_BREAK,
            via=", ".join(VIA), day_label=DAY_LABEL, day_types=", ".join(DAY_CAUSE_TYPES),
            relations="\n".join(f"- {k}: {v}" for k, v in RELATIONS.items())) + (GIST_SYSTEM if gist else "")
            + (WRITER_EXPLAINERS if explainers else "")}],
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": _pack_text(pack, explainers)},
            {"type": "text", "text": facts_text(pack)},
            # The end of what a second attempt shares with the first: the validator's errors come after it.
            {"type": "text", "text": "Research notes for this day:\n\n" + RESEARCH_NOTES, "cache_control": CACHE},
            {"type": "text", "text": f"Write the draft brief ({version}) for {pack['date']}."},
        ]}],
    }
    return _with_fallbacks(body, fallbacks)


def count_tokens_request(body: dict) -> dict:
    """The count_tokens request that would measure `body` (same model, system, messages, tools, thinking).
    It needs the key, so it is only built here; sending it is the one switch to counted tokens."""
    keep = ("model", "system", "messages", "tools", "thinking")
    return {"endpoint": "POST /v1/messages/count_tokens", "body": {k: body[k] for k in keep if k in body}}


UNRESEARCHED = "This brief was written by code, so the day's cause was not looked for."


# The release-day brief (plan 5) is the model's, but nothing was researched for it: its day's cause says so, code's.
UNRESEARCHED_RELEASE_DAY = ("No research step ran for this brief, which was written from the data alone, so the day's "
                            "cause was not looked for.")


def unresearched_day_cause(reading: str = UNRESEARCHED) -> dict:
    """The day's cause in a brief code writes: none found, because nothing was looked for. `reading`:
    UNRESEARCHED_RELEASE_DAY on the release-day brief, which the model writes without a research step."""
    return {"reported": "", "reading": reading, "basis": "unexplained", "cause_type": "none_found",
            "channel": "", "channel_sourced": False, "via": []}


def template_draft(pack: dict) -> dict:
    """The draft for a day with no cards, written by code from the pack's facts: no model, no search, and
    nothing a model could get wrong. It renders and validates like any draft, and says code wrote it (written_by
    "code", no fallback_reason: code is the writer such a day is meant to have, the planner, 2026-12-03)."""
    if pack.get("cards"):
        raise ValueError("template_draft is for a day with no cards")
    have = {f.name for f in facts_mod.available(pack)}
    spy = "{{fact:pack.glance.SPY.move}}. " if "pack.glance.SPY.move" in have else ""
    # A release that day is named, with its first print against the stand-in and its size, or why it has no size (the
    # planner, 2026-12-07): code's words, free, behind no switch. A day with no release reads as before.
    released = "".join(f" {{{{fact:pack.surprise.{it['series']}}}}}." for _, it in facts_mod.released_today(pack)
                       if f"pack.surprise.{it['series']}" in have)
    return {"version": VERSION, "date": pack["date"],
            "headline": "{{fact:pack.verdict}}.",
            "summary": spy + "No check flagged anything beyond what chance alone would produce." + released,
            "day_cause": unresearched_day_cause(),
            "watch_next": ("{{fact:pack.next}}." if "pack.next" in have
                           else "Nothing scheduled stands out for the next session."),
            "cards": [], "sources": [], "written_by": "code"}


RELEASE_DAY_SYSTEM = """\
You write the daily market brief for a trading day with no card: no check flagged anything beyond what chance \
alone would produce. The day's news is a scheduled release.

Your reply is JSON in the schema given: the headline, the summary, one explainer for each release listed and what \
to watch next. Code renders every number, so the rules on text matter more than style:

{text_rules}

There is no card today. The day's news is the release below. Say what was released, its first print against the \
simple stand-in and the size in typical surprises, and how the instruments on its usual chain moved, using only the \
figures given, each as a {{{{fact:...}}}} reference. Name each principle the release tests by its statement, word for \
word, and say whether today's release met its condition, as one sentence of two facts: \
{{{{fact:pack.principle.<id>}}}}: {{{{fact:pack.principle.<id>.met}}}}. The first is the principle and its statement, \
word for word; the second says whether today met it. Do not say the release caused, drove, sent or pushed any move; \
say what moved and by how much. State once that the moves happened on the same day and that this alone does not show \
the release caused them. If the release met no principle's condition, say so in one sentence; do not speculate about \
why. Write "principle", never "claim".

The explainer for each release says, in words only, what the release is, what it measures and why markets follow \
it: no {{{{fact:...}}}} and no number there, since code shows the release's numbers beside it.

The release is compared with a simple stand-in, never with a consensus: do not write expected, expectations, \
consensus, forecast, beat, missed, or hotter or cooler than expected. There are no sources: cite none. On a day the \
pack's verdict calls quiet, do not use alarm words."""

RELEASE_DAY_FIELDS = ("date", "headline", "summary", "explainers", "watch_next")   # the model's; code sets the rest


def release_explainer_ids(pack: dict, events: list[dict]) -> list[str]:
    """The explainer ids of the triggering releases (release_day.release_day_trigger's events), in pack order."""
    keys = {e["event_key"] for e in events}
    return [x["id"] for _, x in facts_mod.release_items(pack) if x["event_key"] in keys]


def release_day_schema(pack: dict, ids: list[str]) -> dict:
    """The release-day reply (plan 5): the date, headline, summary and watch_next as brief-draft/5 has them, and the
    /5 explainers for the triggering releases (`ids`) only, with consensus, guidance and FOMC tone pinned null and
    no source. The rest of the stored draft is code's: the day's cause (unresearched_day_cause), no cards, no sources
    and the stamp (release_day.draft), so the model can set none of them. Forced on this path even with the
    explainers switch off."""
    full = draft_schema(pack, True, True)
    props = {k: full["properties"][k] for k in RELEASE_DAY_FIELDS if k != "explainers"}
    props["explainers"] = release_day_explainers_schema(ids)
    return {"$schema": full["$schema"], "$id": VERSION_EXPLAINERS, "title": "Release-day brief (no card)",
            "type": "object", "additionalProperties": False, "required": list(RELEASE_DAY_FIELDS),
            "properties": {k: props[k] for k in RELEASE_DAY_FIELDS}}


def release_day_view(pack: dict, ids: list[str]) -> dict:
    """The pack as the release-day writer sees it: model_view with only the triggering explainers (`ids`), and the
    surprises items of their releases released that day (typical and n_history among them); nothing else is added."""
    view = model_view(pack, explainers=True)
    ex = dict(view.get(EXPLAINER_KEY) or {})
    ex["items"] = [x for x in ex.get("items") or [] if x.get("id") in ids]
    keys = {x.get("event_key") for x in ex["items"]}
    view[EXPLAINER_KEY] = ex
    view["surprises"] = {"items": [it for _, it in facts_mod.released_today(pack) if it.get("event_key") in keys]}
    return view


def release_day_request(pack: dict, events: list[dict], *, model: str = MODEL, effort: str = "high",
                        max_tokens: int = 16000, fallbacks: bool = True) -> dict:
    """The release-day brief's one call (plan 5): no research step and no search tool; the pack's own values and the
    release-day facts only."""
    ids = release_explainer_ids(pack, events)
    body: dict[str, Any] = {
        "model": model,
        "max_tokens": max_tokens,
        "stream": True,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": effort,
                          "format": {"type": "json_schema", "schema": api_schema(release_day_schema(pack, ids))}},
        "system": [{"type": "text", "text": RELEASE_DAY_SYSTEM.format(text_rules=TEXT_RULES)}],
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": f"Data pack for {pack['date']}:\n"
                                     + json.dumps(release_day_view(pack, ids), separators=(",", ":"), ensure_ascii=False)},
            # The end of what a second attempt shares with the first: the validator's errors come after it.
            {"type": "text", "text": facts_text(pack, release_day=True), "cache_control": CACHE},
            {"type": "text", "text": f"Write the release-day brief ({VERSION_EXPLAINERS}) for {pack['date']}: "
                                     f"{', '.join(e['event_key'] for e in events)}."},
        ]}],
    }
    return _with_fallbacks(body, fallbacks)


def build_requests(pack: dict, count_tokens: bool = False, **kw) -> dict:
    """Both calls, as they would be sent, with what code checks itself after the reply. A day with no
    cards makes no call: `template` holds its draft. `explainers`: brief-draft/5 when the pack has an
    explainer; it is not fitted to the daily cap by cutting searches (send.run falls back to /4 instead).
    `release_day` (release_day.events, on a day with no cards): the release-day brief's one call (plan 5)."""
    m = {k: kw[k] for k in ("model", "fallbacks") if k in kw}
    explainers = use_explainers(pack, bool(kw.get("explainers")))
    gist = bool(kw.get("gist")) or explainers
    pinned = draft_schema(pack, gist, explainers)
    # A dry run's own hash of the pack it was given, for reading only: the stored hash is the one in force.
    head = {"dry_run": True, "sent": False, "date": pack["date"], "pack_hash_recomputed": pack_hash(pack),
            "version": VERSION_EXPLAINERS if explainers else VERSION_GIST if gist else VERSION,
            "explainers": explainer_ids(pack) if explainers else []}
    if not _cards(pack) and kw.get("release_day"):
        events = kw["release_day"]
        ids = release_explainer_ids(pack, events)
        pinned = release_day_schema(pack, ids)
        calls = [{"step": "write", "endpoint": "POST /v1/messages",
                  "body": release_day_request(pack, events, **m)}]
        req = {**head, "version": VERSION_EXPLAINERS, "explainers": ids, "release_day": events, "calls": calls,
               "schema_pinned": pinned, "client_checks": client_checks(pinned), "sizes": sizes(calls)}
        for c in calls:
            c["headers"] = _headers(c["body"])
            if count_tokens:
                c["count_tokens"] = count_tokens_request(c["body"])
        return req
    if not _cards(pack):
        return {**head, "calls": [], "template": template_draft(pack), "schema_pinned": pinned,
                "client_checks": [], "sizes": {}}
    calls = [
        {"step": "research", "endpoint": "POST /v1/messages",
         "body": research_request(pack, **m, explainers=explainers)},
        {"step": "write", "endpoint": "POST /v1/messages",
         "body": write_request(pack, **m, gist=gist, explainers=explainers),
         "placeholders": {RESEARCH_NOTES: "replaced by the joined text of step 1's text blocks, as plain text (their citations are not carried into a user message)"}},
    ]
    req = {**head, "calls": calls, "schema_pinned": pinned, "client_checks": client_checks(pinned),
           "sizes": sizes(calls)}
    if "max_searches" not in kw and not explainers:
        _fit_searches(req, m.get("model", MODEL))
    elif explainers:
        uses = calls[0]["body"]["tools"][0]["max_uses"]
        req["search_cap"] = {"formula": uses, "used": uses, "why": None}
    for c in calls:
        c["headers"] = _headers(c["body"])
        if count_tokens:
            c["count_tokens"] = count_tokens_request(c["body"])
    return req


def _fit_searches(req: dict, model: str) -> None:
    """Lower the search cap, one search at a time, until the day's high cost estimate is within the owner's
    daily cap (cost.DAILY_CAP_USD), never below one search per card plus two. Recorded in `search_cap`."""
    from . import cost

    tool = req["calls"][0]["body"]["tools"][0]
    n = len(_cards({"cards": req["schema_pinned"]["properties"]["cards"]["items"]["properties"]["id"]["enum"]}))
    asked = tool["max_uses"]
    floor = min(asked, n + 2)
    while tool["max_uses"] > floor and cost.estimate(req, model)["high"]["usd"]["total"] > cost.DAILY_CAP_USD:
        tool["max_uses"] -= 1
    req["search_cap"] = {"formula": asked, "used": tool["max_uses"],
                         "why": None if tool["max_uses"] == asked else
                         f"lowered from {asked} so the high estimate stays within the ${cost.DAILY_CAP_USD:.2f} "
                         "daily cap"}


def dry_run(pack: dict, out_dir: str | Path, **kw) -> tuple[Path, dict]:
    """Write the two requests to <out_dir>/writer-request-<date>.json. Sends nothing."""
    req = build_requests(pack, **kw)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"writer-request-{pack['date']}.json"
    path.write_text(json.dumps(req, indent=1, ensure_ascii=False) + "\n")
    return path, req


# --- the schema the API takes ------------------------------------------------------------------------------

def api_schema(schema: dict) -> dict:
    """The pinned draft schema in the structured-outputs subset (see the module docstring)."""
    def walk(x):
        if isinstance(x, dict):
            out = {}
            for k, v in x.items():
                if k in STRIPPED or k in DROPPED_META:
                    continue
                out["anyOf" if k == "oneOf" else k] = walk(v)
            return out
        if isinstance(x, list):
            return [walk(v) for v in x]
        return x
    return walk(copy.deepcopy(schema))


def client_checks(schema: dict) -> list[dict]:
    """Every stripped constraint, by where it sits in the schema."""
    found: list[dict] = []

    def walk(x, path):
        if isinstance(x, dict):
            for k, v in x.items():
                if k in STRIPPED:
                    found.append({"at": path or "$", "keyword": k, "value": v})
                elif k == "oneOf":
                    found.append({"at": path or "$", "keyword": "oneOf", "value": "sent as anyOf; exactly one must match"})
                if isinstance(v, (dict, list)):
                    walk(v, f"{path}.{k}" if path else k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, f"{path}[{i}]")
    walk(schema, "")
    return found


def check_stripped(draft: Any, schema: dict, where: str = "$") -> list[str]:
    """Check a reply against the constraints api_schema stripped (lengths, bounds, sizes, oneOf)."""
    probs: list[str] = []
    if isinstance(draft, str):
        if "minLength" in schema and len(draft) < schema["minLength"]:
            probs.append(f"{where}: shorter than {schema['minLength']} characters")
        if "maxLength" in schema and len(draft) > schema["maxLength"]:
            probs.append(f"{where}: {len(draft)} characters, more than {schema['maxLength']}")
    if isinstance(draft, (int, float)) and not isinstance(draft, bool):
        if "minimum" in schema and draft < schema["minimum"]:
            probs.append(f"{where}: below {schema['minimum']}")
        if "maximum" in schema and draft > schema["maximum"]:
            probs.append(f"{where}: above {schema['maximum']}")
    if isinstance(draft, list):
        if "minItems" in schema and len(draft) < schema["minItems"]:
            probs.append(f"{where}: {len(draft)} items, fewer than {schema['minItems']}")
        if "maxItems" in schema and len(draft) > schema["maxItems"]:
            probs.append(f"{where}: {len(draft)} items, more than {schema['maxItems']}")
        for i, v in enumerate(draft):
            probs += check_stripped(v, schema.get("items") or {}, f"{where}[{i}]")
    if isinstance(draft, dict):
        props = schema.get("properties") or {}
        for k, v in draft.items():
            if k in props:
                probs += check_stripped(v, props[k], f"{where}.{k}")
        if "oneOf" in schema:
            n = sum(1 for alt in schema["oneOf"] if _matches_keys(draft, alt))
            if n != 1:
                probs.append(f"{where}: matches {n} of the {len(schema['oneOf'])} allowed shapes, not exactly one")
            for alt in schema["oneOf"]:
                if _matches_keys(draft, alt):
                    probs += check_stripped(draft, alt, where)
    return probs


def _matches_keys(obj: dict, alt: dict) -> bool:
    """Shape match on keys: all required present, none outside the properties."""
    props = set(alt.get("properties") or {})
    return set(alt.get("required") or ()) <= set(obj) and set(obj) <= props


# --- sizes, for the cost estimate --------------------------------------------------------------------------

def sizes(calls: list[dict]) -> dict:
    """Characters of each request's parts. Tokens are estimated from these (cost.py); nothing is counted
    by the API, since counting needs a key. `cached` is the prefix up to the last cache breakpoint."""
    out = {}
    for c in calls:
        b = c["body"]
        blocks = [blk for m in b["messages"] for blk in m["content"]]
        system = sum(len(blk["text"]) for blk in b["system"])
        tools = len(json.dumps(b.get("tools", []), separators=(",", ":")))
        last = max((i for i, blk in enumerate(blocks) if "cache_control" in blk), default=-1)
        parts = {
            "system": system,
            "messages": sum(len(blk["text"]) for blk in blocks),
            "pack": len(blocks[0]["text"]),
            "tools": tools,
            "schema": len(json.dumps((b["output_config"].get("format") or {}).get("schema", {}),
                                     separators=(",", ":"))),
            "cached": tools + system + sum(len(blk["text"]) for blk in blocks[:last + 1]),
        }
        parts["total"] = parts["system"] + parts["messages"] + parts["tools"] + parts["schema"]
        out[c["step"]] = parts
    return out


def facts_text(pack: dict, release_day: bool = False) -> str:
    """The facts that exist for this pack, each as code renders it, for the writer to place in its prose. The
    release-day facts (facts.RELEASE_FACTS) only with `release_day` (plan 5): a card day's list is as before."""
    leads = {facts_mod.lead_name(c, pack) for c in pack.get("cards") or []}
    lines = [f"Facts available for {pack['date']}. Write {{{{fact:<name>}}}}; code puts in exactly the text shown "
             "(capitalised at the start of a sentence). A fact not listed does not exist today."]
    card = object()
    for f in facts_mod.available(pack):
        if facts_mod.is_release_fact(f.name) and not release_day:
            continue
        if f.card_id != card:
            card = f.card_id
            lines.append(f"\nCard {f.card_id}:" if f.card_id else "\nThe pack:")
        lines.append(f"- {{{{fact:{f.name}}}}}{' (lead)' if f.name in leads else ''}: {f.text}")
    return "\n".join(lines)


def _pack_text(pack: dict, explainers: bool = False) -> str:
    return f"Data pack for {pack['date']}:\n" + json.dumps(model_view(pack, explainers), separators=(",", ":"),
                                                          ensure_ascii=False)


def _with_fallbacks(body: dict, on: bool) -> dict:
    """Refusal fallback on the server: on a decline the API re-runs the request on a fallback model it picks
    by the refusal's category. The reply's `model` then names the model that wrote; record it."""
    if on:
        body["fallbacks"] = "default"
    return body


def _headers(body: dict) -> dict:
    """The headers beside the body (the key is the client's; it is never written here)."""
    h = {"anthropic-version": "2026-10-21", "content-type": "application/json"}
    if "fallbacks" in body:
        h["anthropic-beta"] = FALLBACK_BETA
    return h
