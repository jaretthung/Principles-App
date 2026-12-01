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
    RELATIONS,
    TEXT_RULES,
    TIE_BREAK,
    VERSION,
    VERSION_GIST,
    VIA,
    draft_schema,
)

CANDIDATE_MODELS = ("claude-opus-5-5", "claude-sonnet-5-5")
MODEL = CANDIDATE_MODELS[0]               # the one setting to change for the other candidate
MAX_CARDS = 8                             # also the pipeline's cap (config.max_cards), checked again here
MAX_SEARCHES = 20                         # the research step's hard cap on web searches
CACHE = {"type": "ephemeral"}             # 5 minutes: a rewrite follows the first attempt within minutes
# What the research step reads: what explains the cards, not the whole pack.
NOT_FOR_MODEL = ("chart", "past_cases")   # card keys for the page only (model_view)
NOT_FOR_MODEL_TOP = ("conditions", "surprises", "event_explainers")   # pack sections for the page only, not yet in the writer's facts
RESEARCH_KEYS = ("date", "session", "cards", "events_today", "events_prior", "reactions", "news")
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


def model_view(pack: dict) -> dict:
    """The pack as the model sees it: each card without NOT_FOR_MODEL (the chart and the past cases' windows
    are for the page; about 20 KB a card the model has no use for, and past outcomes invite "history says")."""
    top = {k: v for k, v in pack.items() if k not in NOT_FOR_MODEL_TOP}
    return {**top, "cards": [{k: v for k, v in c.items() if k not in NOT_FOR_MODEL}
                             for c in pack.get("cards") or []]} if "cards" in pack else top


def research_pack(pack: dict) -> dict:
    """The research step's input: the cards and what can explain them (RESEARCH_KEYS), nothing else."""
    view = model_view(pack)
    return {k: view[k] for k in RESEARCH_KEYS if k in view}


def search_cap(n_cards: int) -> int:
    """Two searches a card (one on the card, one on what could drive it) and two on the day's cause."""
    return min(2 * n_cards + 2, MAX_SEARCHES)


def _cards(pack: dict) -> list[dict]:
    cards = pack.get("cards") or []
    if len(cards) > MAX_CARDS:
        raise ValueError(f"{len(cards)} cards: the writer takes at most {MAX_CARDS} (the pipeline's cap)")
    return cards


def research_request(pack: dict, *, model: str = MODEL, effort: str = "medium",
                     max_searches: int | None = None, max_tokens: int = 16000, fallbacks: bool = True) -> dict:
    """Step 1's request body: the cards' part of the pack, the research instructions and the web-search tool."""
    cards = _cards(pack)
    n = len(cards)
    uses = min(max_searches, MAX_SEARCHES) if max_searches is not None else search_cap(n)
    body: dict[str, Any] = {
        "model": model,
        "max_tokens": max_tokens,
        "stream": True,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": effort},
        "system": [{"type": "text", "text": RESEARCH_SYSTEM}],
        "tools": [{"type": WEB_SEARCH_TOOL, "name": "web_search", "max_uses": uses}],
        "messages": [{"role": "user", "content": [
            # The turn resumes after each search with all of this before it: cached, it is re-read cheaply.
            {"type": "text", "text": _pack_text(research_pack(pack)), "cache_control": CACHE},
            {"type": "text", "text": f"Research the cause of each of the {n} cards in this pack "
                                      f"({', '.join(c['id'] for c in cards)}), with at most {uses} searches. "
                                      "Write your notes as described."},
        ]}],
    }
    return _with_fallbacks(body, fallbacks)


GIST_SYSTEM = ("\n\nGive every source in `sources` a gist. " + GIST_RULE + " It is shown under the source's "
               "title and beside the causes that cite it.")


def write_request(pack: dict, *, model: str = MODEL, effort: str = "high",
                  max_tokens: int = 32000, fallbacks: bool = True, gist: bool = False) -> dict:
    """Step 2's request body: the pack, step 1's notes (a placeholder here) and the pinned draft schema.
    `gist`: brief-draft/4, each source with a gist."""
    _cards(pack)
    version = VERSION_GIST if gist else VERSION
    body: dict[str, Any] = {
        "model": model,
        "max_tokens": max_tokens,
        "stream": True,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": effort,
                          "format": {"type": "json_schema", "schema": api_schema(draft_schema(pack, gist))}},
        "system": [{"type": "text", "text": WRITER_SYSTEM.format(
            text_rules=TEXT_RULES, basis="\n".join(f"- {k}: {v}" for k, v in BASIS.items()),
            cause_types="\n".join(f"- {k}: {v}" for k, v in CAUSE_TYPES.items()), tie_break=TIE_BREAK,
            via=", ".join(VIA), day_label=DAY_LABEL, day_types=", ".join(DAY_CAUSE_TYPES),
            relations="\n".join(f"- {k}: {v}" for k, v in RELATIONS.items())) + (GIST_SYSTEM if gist else "")}],
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": _pack_text(pack)},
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


def unresearched_day_cause() -> dict:
    """The day's cause in a brief code writes: none found, because nothing was looked for."""
    return {"reported": "", "reading": UNRESEARCHED, "basis": "unexplained", "cause_type": "none_found",
            "channel": "", "channel_sourced": False, "via": []}


def template_draft(pack: dict) -> dict:
    """The draft for a day with no cards, written by code from the pack's facts: no model, no search, and
    nothing a model could get wrong. It renders and validates like any draft."""
    if pack.get("cards"):
        raise ValueError("template_draft is for a day with no cards")
    have = {f.name for f in facts_mod.available(pack)}
    spy = "{{fact:pack.glance.SPY.move}}. " if "pack.glance.SPY.move" in have else ""
    return {"version": VERSION, "date": pack["date"],
            "headline": "{{fact:pack.verdict}}.",
            "summary": spy + "No check flagged anything beyond what chance alone would produce.",
            "day_cause": unresearched_day_cause(),
            "watch_next": ("{{fact:pack.next}}." if "pack.next" in have
                           else "Nothing scheduled stands out for the next session."),
            "cards": [], "sources": []}


def build_requests(pack: dict, count_tokens: bool = False, **kw) -> dict:
    """Both calls, as they would be sent, with what code checks itself after the reply. A day with no
    cards makes no call: `template` holds its draft."""
    m = {k: kw[k] for k in ("model", "fallbacks") if k in kw}
    gist = bool(kw.get("gist"))
    pinned = draft_schema(pack, gist)
    head = {"dry_run": True, "sent": False, "date": pack["date"], "pack_hash": pack_hash(pack),
            "version": VERSION_GIST if gist else VERSION}
    if not _cards(pack):
        return {**head, "calls": [], "template": template_draft(pack), "schema_pinned": pinned,
                "client_checks": [], "sizes": {}}
    calls = [
        {"step": "research", "endpoint": "POST /v1/messages", "body": research_request(pack, **m)},
        {"step": "write", "endpoint": "POST /v1/messages", "body": write_request(pack, **m, gist=gist),
         "placeholders": {RESEARCH_NOTES: "replaced by the joined text of step 1's text blocks, as plain text (their citations are not carried into a user message)"}},
    ]
    req = {**head, "calls": calls, "schema_pinned": pinned, "client_checks": client_checks(pinned),
           "sizes": sizes(calls)}
    if "max_searches" not in kw:
        _fit_searches(req, m.get("model", MODEL))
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


def facts_text(pack: dict) -> str:
    """The facts that exist for this pack, each as code renders it, for the writer to place in its prose."""
    leads = {facts_mod.lead_name(c, pack) for c in pack.get("cards") or []}
    lines = [f"Facts available for {pack['date']}. Write {{{{fact:<name>}}}}; code puts in exactly the text shown "
             "(capitalised at the start of a sentence). A fact not listed does not exist today."]
    card = object()
    for f in facts_mod.available(pack):
        if f.card_id != card:
            card = f.card_id
            lines.append(f"\nCard {f.card_id}:" if f.card_id else "\nThe pack:")
        lines.append(f"- {{{{fact:{f.name}}}}}{' (lead)' if f.name in leads else ''}: {f.text}")
    return "\n".join(lines)


def _pack_text(pack: dict) -> str:
    return f"Data pack for {pack['date']}:\n" + json.dumps(model_view(pack), separators=(",", ":"), ensure_ascii=False)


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
