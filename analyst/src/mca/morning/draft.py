"""morning-draft/1: what the write call returns, the checks every sentence must pass, and the removals.

The model writes sentences only. Each sentence is one item of a list, so a check can remove it alone; inline
{{source:N}} markers cite the draft's own sources by their n. Code writes everything else: markets, the agenda,
labels, each source's title, time and precision (fresh.py), and the order and numbers of the stored sources.

  opener          1-2 sentences, citing; no digits at all (years included), and only sources a story cites: it
                  restates the stories, it adds no fact (the planner's Q5)
  stories[1..5]   tag, headline (at most 90 characters, no digits, cites nothing: the independent check reads it
                  against the pages what_happened cites), what_happened (1-3 sentences, each citing, every cited
                  source fresh), why_state reported | unexplained, why (1-3 citing sentences when
                  reported, none when unexplained), reading (0-2 sentences, our reading: never cites, no figures),
                  cause_type, via, channel (one sentence, never cites, no figures), moved (MOVED_RULE),
                  principle_ids (0-2, from the library), watch ("" or an agenda item's key)
  quick_hits      0-6 sentences, each citing exactly one source that is not before the cut
  sources         n, url, publisher, gist (brief.schema.GIST_RULE; null once it is not to be printed)

A source is a page the run read (read.py): what a sentence says must have a passage in the prose of a page it cites, a
figure must stand there beside the sentence's own subject (passages.states_figure), and a quotation word for word. A
page nobody read supports nothing, whatever the research notes say of it.

`validate` returns every problem with the path of the sentence it removes (`at`). A first draft with problems
gets one rewrite with them listed; a second draft's problems are removed (`remove`): a sentence alone, or the
whole story when its headline or its vocabulary fails, or when its what_happened empties.

A gist is a caption under a source's link, and no sentence rests on it. One that breaks its rule (a figure, copied
words, no text, too long) is a problem of a first draft like any other; in the last draft it is not printed
(`hide_gists`), and the source and the sentences that cite it stay. Alone it is not worth a paid rewrite (run.py).
"""

from __future__ import annotations

import copy
import re
from typing import Any

from ..brief.attribution import SENT_END
from ..brief.schema import GIST_MAX, GIST_RULE, QUOTE_WORDS
from ..brief.validate import ALARM, gist_errors, match_searched
from . import contract as C
from . import fresh
from . import numbers as N
from . import passages as P

VERSION = "morning-draft/1"
SENTENCE_MAX = 400
HEADLINE_MAX = 90
PUBLISHER_MAX = 80
# What `moved` means, in the instructions (request.WRITE_SYSTEM) and in the schema: the key's own name could read as
# a claim that the market moved, and no price after the close is in the pack.
MOVED_RULE = ("the ids of the markets rows this news bears on, whether or not they have moved; you are not given any "
              "price after the close")
_REF = re.compile(r"\{\{\s*([^}]*?)\s*\}\}")
_SOURCE_REF = re.compile(r"^source\s*:\s*(\d+)$")
# The writer's own reading, which a sentence citing a source may not carry (the planner's (3); the nightly has no
# list of its own, so this is the morning's, named here).
READING_WORDS = re.compile(
    r"\b(?:likely|unlikely|probably|perhaps|presumably|arguably|seems?|seemed|appears? to|appeared to|suggests?|"
    r"suggesting|suggested|signals?|signalling|signaling|implies|implying|points? to|pointing to|consistent with|"
    r"we think|we believe|we expect|in our view|our reading|our view|read as|reads as|a sign that|a sign of)\b",
    re.IGNORECASE)
# A record or extreme, allowed only inside a checked verbatim quote (the plan's V4).
SUPERLATIVE = re.compile(
    r"\b(?:record|records|all-time|highest|lowest|biggest|largest|smallest|worst|best|steepest|sharpest|"
    r"strongest|weakest|(?:highest|lowest|biggest|largest|most|least) since|first time since|unprecedented)\b",
    re.IGNORECASE)
_QUOTE = re.compile(r"[\"“]([^\"”]{1,600})[\"”]")


def schema(mp: dict) -> dict:
    """The pinned JSON schema for the morning pack `mp` (row ids, agenda keys and principle ids as enums)."""
    sentence = {"type": "string", "minLength": 1, "maxLength": SENTENCE_MAX}
    rows = [r["id"] for r in mp["markets"]["rows"]]
    keys = [i["key"] for i in mp["agenda"]["items"]]
    ids = [p["id"] for p in mp["principles"]]
    story = {
        "type": "object", "additionalProperties": False,
        "required": ["tag", "headline", "what_happened", "why_state", "why", "reading", "cause_type", "via",
                     "channel", "moved", "principle_ids", "watch"],
        "properties": {
            "tag": {"type": "string", "enum": list(C.TAGS)},
            "headline": {"type": "string", "minLength": 1, "maxLength": HEADLINE_MAX},
            "what_happened": {"type": "array", "minItems": 1, "maxItems": 3, "items": sentence},
            "why_state": {"type": "string", "enum": list(C.WHY_STATES)},
            "why": {"type": "array", "maxItems": 3, "items": sentence},
            "reading": {"type": "array", "maxItems": 2, "items": sentence},
            "cause_type": {"type": "string", "enum": list(C.CAUSE_LABELS)},
            "via": {"type": "array", "items": {"type": "string", "enum": list(C.VIA_LABELS)}},
            "channel": sentence,
            "moved": {"type": "array", "description": MOVED_RULE,
                      **({"items": {"type": "string", "enum": rows}} if rows
                         else {"maxItems": 0, "items": {"type": "string"}})},
            "principle_ids": {"type": "array", "maxItems": 2, "items": {"type": "string", "enum": ids}},
            "watch": {"type": "string", "enum": ["", *keys]},
        },
    }
    source = {
        "type": "object", "additionalProperties": False, "required": ["n", "url", "publisher", "gist"],
        "properties": {"n": {"type": "integer", "minimum": 1}, "url": {"type": "string"},
                       "publisher": {"type": "string", "minLength": 1, "maxLength": PUBLISHER_MAX},
                       "gist": {"type": "string", "minLength": 1, "maxLength": GIST_MAX,
                                "description": GIST_RULE}},
    }
    return {"type": "object", "additionalProperties": False,
            "required": ["opener", "stories", "quick_hits", "sources"],
            "properties": {"opener": {"type": "array", "minItems": 1, "maxItems": 2, "items": sentence},
                           "stories": {"type": "array", "minItems": 1, "maxItems": C.MAX_STORIES, "items": story},
                           "quick_hits": {"type": "array", "maxItems": C.MAX_QUICK_HITS, "items": sentence},
                           "sources": {"type": "array", "items": source}}}


# --------------------------------------------------------------------------------------------- the checks

def cites(text: str) -> list[int]:
    """The source numbers a sentence cites, in order, each once."""
    out: list[int] = []
    for m in _REF.finditer(text or ""):
        s = _SOURCE_REF.match(m.group(1))
        if s and int(s.group(1)) not in out:
            out.append(int(s.group(1)))
    return out


def plain(text: str) -> str:
    """A sentence without its markers."""
    return " ".join(_REF.sub(" ", text or "").split())


def _quotes(text: str) -> list[str]:
    return [m.group(1) for m in _QUOTE.finditer(plain(text))]


def _outside_quotes(text: str) -> str:
    return _QUOTE.sub(" ", plain(text))


def _norm(t: str) -> str:
    return " ".join(re.findall(r"[a-z0-9%$.,'-]+", (t or "").lower().replace("’", "'")))


def when(url: str, ctx: dict) -> dict:
    """fresh.classify's answer for a page, held to the copy that was read: one from before the cut (or whose time
    cannot be read) cannot show what happened after it, so its page is background whatever date the search gives,
    and its own time is then not known."""
    r = ctx["results"].get(url) or {}
    sig = fresh.derive(url, r.get("page_ages") or [], ctx["started"], ctx.get("leads"), ctx["written_at"])
    cl = fresh.classify(sig, ctx["cut"], ctx.get("gap", fresh.DAY_ONLY_MIN_GAP))
    copy_ = ctx["pages"].get(url)
    if copy_ is not None and not copy_.current and cl["status"] != "before":
        return {"status": "before", "published_at": None, "precision": None,
                "why": "the copy of it that was read is from before the cut, or its time cannot be read"}
    return cl


def sources_info(draft: dict, ctx: dict) -> dict[int, dict]:
    """n -> {url (the searched URL, or None), title, page (passages.Page with prose, or None), status, published_at,
    precision, why}."""
    out: dict[int, dict] = {}
    results = ctx["results"]          # searched url -> {"title", "page_ages"}
    for s in draft.get("sources") or []:
        if not isinstance(s, dict) or type(s.get("n")) is not int:
            continue
        hit = match_searched(s.get("url"), set(results)) if isinstance(s.get("url"), str) else None
        copy_ = ctx["pages"].get(hit)
        out[s["n"]] = {"url": hit, "title": (results.get(hit) or {}).get("title"),
                       "page": copy_.page if copy_ is not None and copy_.page.has_prose else None,
                       **when(hit or str(s.get("url") or ""), ctx)}
    return out


def _slots(draft: dict):
    """(path, field, text) for every sentence, and each story's headline and channel."""
    for i, t in enumerate(draft.get("opener") or []):
        yield f"opener[{i}]", "opener", t
    for k, s in enumerate(draft.get("stories") or []):
        if not isinstance(s, dict):
            continue
        yield f"stories[{k}].headline", "headline", s.get("headline")
        for f in ("what_happened", "why", "reading"):
            for i, t in enumerate(s.get(f) or []):
                yield f"stories[{k}].{f}[{i}]", f, t
        yield f"stories[{k}].channel", "channel", s.get("channel")
    for j, t in enumerate(draft.get("quick_hits") or []):
        yield f"quick_hits[{j}]", "quick_hit", t


def gist_problems(draft: dict, ctx: dict) -> dict[int, str]:
    """Place in `sources` -> what is wrong with that source's gist, as far as code can tell."""
    out = {}
    for i, s in enumerate(draft.get("sources") or []):
        if isinstance(s, dict) and (bad := gist_errors([{"gist": s.get("gist")}], ctx["shown"])):
            out[i] = bad[0]["detail"]
    return out


def hide_gists(draft: dict, ns: set[int]) -> dict:
    """The draft with the gists of the sources `ns` null: not printed. Nothing else changes."""
    d = copy.deepcopy(draft)
    for s in d.get("sources") or []:
        if isinstance(s, dict) and s.get("n") in ns:
            s["gist"] = None
    return d


def validate(draft: Any, ctx: dict) -> list[dict]:
    """Every problem as {at, rule, detail}: `at` is the sentence's path (or a story's, or a source's)."""
    errs: list[dict] = []

    def err(at: str, rule: str, detail: str) -> None:
        errs.append({"at": at, "rule": rule, "detail": detail})

    if not isinstance(draft, dict):
        return [{"at": "$", "rule": "reply", "detail": "the draft is not an object"}]
    info = sources_info(draft, ctx)
    ns = [s.get("n") for s in draft.get("sources") or [] if isinstance(s, dict)]
    if len(ns) != len(set(ns)):
        err("sources", "source_n", "each source's n is unique")
    bad_sources: dict[int, str] = {}
    for i, s in enumerate(draft.get("sources") or []):
        if not isinstance(s, dict) or type(s.get("n")) is not int:
            err(f"sources[{i}]", "source", "a source is {n, url, publisher, gist}")
            continue
        n, url = s["n"], s.get("url")
        if not isinstance(url, str) or not re.match(r"^https?://", url.strip(), re.IGNORECASE):
            bad_sources[n] = "its url is not http(s)"
        elif info[n]["url"] is None:
            bad_sources[n] = "its url is not among the pages the searches returned"
        elif info[n]["page"] is None:
            bad_sources[n] = "its page was not read, or holds no running text, so nothing can be told from it"
        elif not isinstance(s.get("publisher"), str) or not s["publisher"].strip():
            bad_sources[n] = "it has no publisher"
    for i, why in gist_problems(draft, ctx).items():
        err(f"sources[{i}].gist", "gist", why)
    if not ctx["shown"]:      # gist_errors passes a gist it has nothing to compare with
        for n in info:
            bad_sources.setdefault(n, "its gist is not checked for copied words: no page text was shown")
    for n, why in bad_sources.items():
        err(f"source {n}", "source", why)

    story_cited: set[int] = set()
    for s in draft.get("stories") or []:
        if isinstance(s, dict):
            for f in ("what_happened", "why"):
                for t in s.get(f) or []:
                    story_cited.update(cites(t))

    def loaded(at: str, words: str) -> None:
        if SUPERLATIVE.search(words):
            err(at, "superlative", f"{SUPERLATIVE.search(words).group(0)!r} only inside a checked verbatim quote")
        if ALARM.search(words):
            err(at, "alarm", f"{ALARM.search(words).group(0)!r}: an alarm word")

    for at, field, text in _slots(draft):
        if not isinstance(text, str) or not text.strip():
            err(at, "text", "empty")
            continue
        p = plain(text)
        if "[?]" in text:
            err(at, "text", "a sentence never holds [?]")
        others = [m.group(0) for m in _REF.finditer(text) if not _SOURCE_REF.match(m.group(1))]
        if others:
            err(at, "reference", f"only {{{{source:N}}}} markers: {others[0]}")
        c = cites(text)
        missing = [n for n in c if n not in info]
        if missing:
            err(at, "unknown_source", f"cites source {missing[0]}, which is not in sources")
        c = [n for n in c if n in info]
        refused = [n for n in c if n in bad_sources]
        if refused:
            err(at, "refused_source", f"cites source {refused[0]}, which was refused: {bad_sources[refused[0]]}")
        if field in ("headline", "opener") and re.search(r"\d", p):
            err(at, "digits", f"the {field} has no digits at all, years included")
        if field == "headline":
            if c:
                err(at, "headline", "a headline cites nothing")
            if READING_WORDS.search(p):
                err(at, "reading_words", f"{READING_WORDS.search(p).group(0)!r}: a headline says what happened; our "
                                         "reading goes in `reading`")
            loaded(at, p)       # quotation marks included: a headline has no source to check a quote in
            continue
        if len([x for x in SENT_END.split(p) if x.strip()]) > 1:
            err(at, "one_sentence", "one sentence per item")
        if field in ("reading", "channel"):
            if c:
                err(at, "cites", f"{field} is our reading or the path, and never cites")
            if N.tokens(p):
                err(at, "figures", f"{field} gives no figures")
        elif not c:
            err(at, "cites", "every sentence here cites a source")
        if N.clock_times(p):
            err(at, "clock_time", f"{N.clock_times(p)[0]!r}: code writes times, never the model")
        st = {n: info[n]["status"] for n in c}
        if field == "what_happened":
            stale = [n for n in c if st[n] != "fresh"]
            if stale:
                err(at, "fresh", f"cites source {stale[0]}, which is not fresh ({info[stale[0]]['why']}): what "
                                 "happened is told only from pages published after the cut")
        if field == "quick_hit":
            if len(c) != 1:
                err(at, "quick_hit", "a quick hit cites exactly one source")
            if any(st[n] == "before" for n in c):
                err(at, "fresh", "a quick hit never cites a page from before the cut")
        if field == "opener":
            extra = [n for n in c if n not in story_cited]
            if extra:
                err(at, "opener", f"cites source {extra[0]}, which no story cites: the opener adds no fact")
            if any(st[n] == "before" for n in c):
                err(at, "fresh", "the opener never cites a page from before the cut")
        if field in ("what_happened", "why", "quick_hit", "opener"):
            if c and READING_WORDS.search(_outside_quotes(text)):
                err(at, "reading_words", f"{READING_WORDS.search(_outside_quotes(text)).group(0)!r}: a sentence "
                                         "that cites a source reports it; our reading goes in `reading`")
            read = {n: info[n]["page"] for n in c if info[n]["page"] is not None}
            if read and not P.for_sentence(p, list(read.values())):
                err(at, "no_passage", "no passage from its page: the page's text shares no name or figure with the "
                                      "sentence, nor two of its words")
            for tok in N.tokens(p):
                pool = [x for n, x in read.items() if tok[0] == "date" or st[n] == "fresh"]
                if not any(x.states_figure(p, tok) for x in pool):
                    err(at, "number", f"{N.show(tok)} is not in the text of a "
                                      f"{'cited' if tok[0] == 'date' else 'fresh cited'} page, exactly and beside what "
                                      "the sentence is about")
            for q in _quotes(text):
                if len(q.split()) > QUOTE_WORDS:
                    err(at, "quote", f"a quote is at most {QUOTE_WORDS} words")
                elif not any(_norm(q) in _norm(x) for pg in read.values() for x in pg.prose_text()):
                    err(at, "quote", f"\"{q[:60]}\" is not word for word in a cited page's text")
        loaded(at, _outside_quotes(text))

    keys = {i["key"] for i in ctx["agenda"]["items"]}
    rows = {r["id"] for r in ctx["rows"]}
    ids = {p["id"] for p in ctx["principles"]}
    for k, s in enumerate(draft.get("stories") or []):
        at = f"stories[{k}]"
        if not isinstance(s, dict):
            err(at, "story", "a story is an object")
            continue
        if s.get("tag") not in C.TAGS:
            err(at, "vocabulary", f"tag {s.get('tag')!r}")
        if s.get("cause_type") not in C.CAUSE_LABELS:
            err(at, "vocabulary", f"cause_type {s.get('cause_type')!r}")
        if not all(v in C.VIA_LABELS for v in s.get("via") or []):
            err(at, "vocabulary", "via")
        if not all(m in rows for m in s.get("moved") or []):
            err(at, "vocabulary", "moved names a markets row id only")
        if not all(i in ids for i in s.get("principle_ids") or []) or len(s.get("principle_ids") or []) > 2:
            err(at, "vocabulary", "principle_ids: at most two of the library's ids")
        if (s.get("watch") or "") not in {"", *keys}:
            err(at, "vocabulary", "watch is \"\" or the key of an item on the agenda")
        state, why = s.get("why_state"), s.get("why") or []
        if state not in C.WHY_STATES or (state == "reported") != bool(why):
            err(f"{at}.why_state", "why_state", "reported with 1-3 why sentences, or unexplained with none")
        if not s.get("what_happened"):
            err(at, "what_happened", "a story says what happened")
        reads = [_norm(plain(t)) for t in s.get("reading") or []]
        told = [_norm(plain(t)) for f in ("what_happened", "why") for t in s.get(f) or []]
        for i, r in enumerate(reads):
            if r and any(r == t or (len(r) > 30 and r in t) for t in told):
                err(f"{at}.reading[{i}]", "separation", "a reading sentence never repeats what a source reported")
    return errs


# --------------------------------------------------------------------------------------------- removals

def _story_of(at: str) -> int | None:
    m = re.match(r"^stories\[(\d+)\]", at)
    return int(m.group(1)) if m else None


def remove(draft: dict, errors: list[dict], why_prefix: str = "") -> tuple[dict, list[dict]]:
    """The draft with every erring sentence removed, and the record ({where, why}) of what went. A story goes
    whole when its headline, channel or vocabulary fails or its what_happened empties; a reported story whose
    why empties becomes unexplained. Source-level problems remove nothing themselves: each sentence citing a
    refused source carries its own error, and a gist's problem (sources[i].gist) removes nothing at all."""
    d = copy.deepcopy(draft)
    removed: list[dict] = []
    drop_story: set[int] = set()
    drop: dict[str, str] = {}
    for e in errors:
        at = e["at"]
        k = _story_of(at)
        if k is not None and (re.fullmatch(r"stories\[\d+\]", at) or at.endswith((".headline", ".channel",
                                                                                ".why_state"))):
            drop_story.add(k)
            drop.setdefault(f"stories[{k}]", f"{e['rule']}: {e['detail']}")
        elif re.search(r"\[\d+\]$", at) and not at.startswith("source"):
            drop.setdefault(at, f"{e['rule']}: {e['detail']}")

    def keep(prefix: str, items: list) -> list:
        out = []
        for i, t in enumerate(items or []):
            w = f"{prefix}[{i}]"
            if w in drop:
                removed.append({"where": w, "why": why_prefix + drop[w]})
            else:
                out.append(t)
        return out

    d["opener"] = keep("opener", d.get("opener"))
    d["quick_hits"] = keep("quick_hits", d.get("quick_hits"))
    stories = []
    for k, s in enumerate(d.get("stories") or []):
        w = f"stories[{k}]"
        if k in drop_story:
            removed.append({"where": w, "why": why_prefix + drop[w]})
            continue
        s["what_happened"] = keep(f"{w}.what_happened", s.get("what_happened"))
        s["why"] = keep(f"{w}.why", s.get("why"))
        s["reading"] = keep(f"{w}.reading", s.get("reading"))
        if not s["what_happened"]:
            removed.append({"where": w, "why": why_prefix + "nothing of what happened passed the checks"})
            continue
        if s.get("why_state") == "reported" and not s["why"]:
            s["why_state"] = "unexplained"
        stories.append(s)
    d["stories"] = stories
    # The opener restates the stories: a sentence citing a source no remaining story cites goes too.
    left = {n for s in stories for f in ("what_happened", "why") for t in s.get(f) or [] for n in cites(t)}
    op = []
    for i, t in enumerate(d["opener"]):
        if not set(cites(t)) <= left:
            removed.append({"where": f"opener[{i}]", "why": why_prefix + "it cites a source no remaining story cites"})
        else:
            op.append(t)
    d["opener"] = op
    return d, removed
