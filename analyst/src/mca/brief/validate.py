"""Check a draft brief before anyone reads it.

Code writes every number, inside a fact (facts.py), so a number can only be
wrong if the writer typed it, chose the wrong fact, or framed a right fact so
it reads as something else. The validator looks for exactly those, on the
rendered brief:

Errors (the brief is rejected):
- anything the renderer could not do (unknown fact or a fact that does not
  exist today, unknown field, missing card, bad basis ...);
- a value reference ({{card:...}} or {{pack...}} that is not a name) or any
  format on a reference (rule bare_value): numbers come only from facts;
- a number typed in prose, as digits or as number words with a unit, outside
  a reference and outside names (numbers.py). Each rejected span carries a
  kind (pack_number, external_figure, date, time, magnitude, record, other),
  counted in `rejected_spans` for the evaluation harness. Size words
  (ordinals, multiples, fractions, periods: magnitude) and record or
  superlative words (record) are rejected in all prose, whatever the card,
  with three exceptions (R1): in a sentence citing a source they are the
  source's claim (warning sourced_claim); a record word in a sentence not
  about a move or a level (MOVE_WORDS, or a name) is a warning (record_claim);
  and a period name ("third quarter", "first half", "second reading") or "of
  record" is never one;
- a card's text using another card's facts or references, or any prose using
  `pack.cards` (rule cross_card);
- a card's what_happened without its kind's lead fact (lead_fact);
- how facts sit in sentences (attribution.py): a sentence with a fact holds
  only facts joined by , ; : and/as/while/but, and sources (fact_frame); a bare
  comma between two facts only in a list ending in "and" (comma_splice); one
  card's facts per sentence, or the pack's only (mixed_facts); no instrument
  named beside facts that are not about it (unowned_name);
- a card's cause: every sentence of `reported` cites a source or is a fact
  sentence (unsourced_report); `reading` holds only the card's own facts
  (reading_facts) and cites no source, which is what makes it our reading
  (reading_source); basis "reported" cites a source in `reported`, basis
  "inferred" or "unexplained" has a `reading`, and "unexplained" leaves
  `reported` empty (basis);
- a card's cause_type (rule cause_type): given; none_found if and only if
  basis is "unexplained"; an event (EVENT_TYPES) on a reported card has a
  cause_time, and so does an inferred one when the pack holds an event of its
  kind (EARNINGS:<the card's ticker> for own_results, FOMC for central_bank,
  any other non-earnings event for economic_data): code can then check its
  timing. A condition (rates_or_dollar, commodity, flows) needs no
  cause_time, and without a source it is "inferred": the basis rule above
  already asks a reported card for a source;
- a card's channel (rule channel): empty if and only if none_found, at most
  one sentence; with channel_sourced it cites a source, without it cites none
  and holds only the card's own facts (it is shown with the reading);
- `via` only from VIA, each once, and empty for none_found (rule via);
- the day's cause (day_cause): given (rule day_cause), checked by the same
  rules as a card's cause (only the market types), and holding the pack's
  facts only (day_facts, and reading_facts for its reading); each card's
  relation_to_day given, and no_day_driver if and only if the day's cause is
  none_found (rule relation_to_day);
- two or more pack.next_event facts in one field, where pack.next groups them
  (next_split);
- a reported cause whose cause_time comes after today's close, or after most
  of the move (cause_fit too_late or after_close; brief/cause.py);
- given `searched_urls` (the URLs the research step's searches returned: send
  and the nightly writer pass them), a source whose URL is not among them
  (source_not_searched): an invented or injected URL is not a source;
- given `model_draft` (a draft as the model returned it), the fields only code
  sets: written_by and fallback_reason (model_fields).

Warnings (shown to the owner, the brief can still publish):
- a card's text using its split when the split is context for the flag, not
  an explanation of it;
- alarm words on a day the verdict calls quiet;
- a source listed but never cited;
- a sentence beside a fact with no verb found and more than 6 words (shorter
  ones are refused as elliptical);
- a cause whose timing is unclear, unchecked or stale (and an inferred cause
  that is too late), so the reading view can say the timing was not confirmed.
"""

from __future__ import annotations

import json
import re
from typing import Any

from . import attribution, facts
from .cause import event_keys
from .numbers import pack_names, pack_values, typed_spans
from .refs import REF, RefError, parse
from .render import CARD_FIELDS, DAY_FIELDS, EXPLAINER_FIELDS, FIELDS, Rendered, render
from .schema import CAUSE_TYPES, EVENT_TYPES, RELATIONS, VIA

ALARM = re.compile(r"\b(unusual|extraordinary|historic|shock|crash|panic|turmoil|chaos)\b", re.I)
SPAN_KINDS = ("pack_number", "external_figure", "date", "time", "magnitude", "record", "other")
# The leaves a name reference may point at: a reference to anything else is a value, and values are facts.
NAME_LEAVES = {"display", "ticker", "label", "driver", "a", "b", "sector", "sector_fund", "name"}


_SOURCE = re.compile(r"\{\{\s*source\s*:")
CODE_FIELDS = ("written_by", "fallback_reason", "version")   # set by code on the stored draft, never by the model
# A gist is ours: no figures, and no run of COPY_RUN words from a cited passage (brief-draft/4, past cases).
FIGURE = re.compile(r"\d\s*%|%\s*\d|\$\s*\d|\d\s*(?:percent|per cent|bp|basis points)\b", re.IGNORECASE)
COPY_RUN = 8


def _words(t: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", (t or "").lower())


def passage_text(p) -> str:
    """A cited passage's text: send.cited_passages gives {url, text}; a bare string is its own text."""
    return p.get("text") or "" if isinstance(p, dict) else str(p or "")


def passages_for(passages: list, url) -> list[str]:
    """The cited texts from the page `url` names (norm_url, as a source is matched to a search result: the
    path's case kept when one passage URL matches so, else ignored if that names one page). A passage with no
    URL belongs to no source."""
    pairs = [p for p in passages or [] if isinstance(p, dict) and isinstance(p.get("url"), str)]
    hit = match_searched(url, {p["url"] for p in pairs})
    return [p["text"] for p in pairs if hit is not None and p["url"] == hit and p.get("text")]


def copies(text: str, passages: list, run: int = COPY_RUN) -> bool:
    """Whether `text` shares `run` words in a row with any passage (each a string or {url, text})."""
    g = _words(text)
    grams = {tuple(g[i:i + run]) for i in range(len(g) - run + 1)}
    return bool(grams) and any(tuple(w[i:i + run]) in grams for p in passages
                               for w in [_words(passage_text(p))] for i in range(len(w) - run + 1))


def gist_errors(sources: list, passages: list | None = None) -> list[dict]:
    """brief-draft/4: every source has a gist of at most GIST_MAX characters, with no figures and, given the
    research's cited passages, no copied run of words."""
    from .schema import GIST_MAX

    out = []
    for i, s in enumerate(sources or [], 1):
        g = s.get("gist") if isinstance(s, dict) else None
        if not isinstance(g, str) or not g.strip() or len(g) > GIST_MAX:
            out.append({"where": f"sources[{i}].gist", "rule": "gist",
                        "detail": f"each source needs a gist: one sentence of at most {GIST_MAX} characters"})
        elif FIGURE.search(g):
            out.append({"where": f"sources[{i}].gist", "rule": "gist", "detail": "a gist gives no figures"})
        elif passages and copies(g, passages):
            out.append({"where": f"sources[{i}].gist", "rule": "gist",
                        "detail": f"the gist copies {COPY_RUN}+ words from a cited passage: say it in our own words"})
    return out


_TRACKING = re.compile(r"^(?:utm_\w*|fbclid|gclid|ref)$", re.IGNORECASE)
_URL = re.compile(r"^(?:[A-Za-z][A-Za-z0-9+.-]*:)?//([^/?#]+)([^?#]*)(?:\?([^#]*))?", re.IGNORECASE)


_SENT_END = re.compile(r"(?<=[.!?])\s+")


def explainer_errors(draft: dict, pack: dict, r: Rendered, sourced: bool = True) -> list[dict]:
    """brief-draft/5's structure: an explainer's words cite a source in every sentence of what_happened and hold
    no {{fact:...}} (code shows the release's numbers beside them); each source says which explainer or card ids
    it bears on (`about`), and names only ids that exist. `sourced` False: the release-day brief (plan 5), which has
    no source, so no sentence cites one (release_day_errors refuses any citation)."""
    from .schema import explainer_ids

    errors: list[dict] = []
    for e in draft.get("explainers") or []:
        if not isinstance(e, dict):
            continue
        eid = e.get("event")
        for f in EXPLAINER_FIELDS:
            text = e.get(f) or ""
            if "{{fact:" in text.replace(" ", ""):
                errors.append({"where": f"explainers.{eid}.{f}", "rule": "explainer_fact",
                               "detail": "no {{fact:...}} in an explainer: code shows the release's numbers beside it"})
        for sent in (x for x in _SENT_END.split((e.get("what_happened") or "").strip()) if x.strip() and sourced):
            if not _SOURCE.search(sent):
                errors.append({"where": f"explainers.{eid}.what_happened", "rule": "explainer_unsourced",
                               "detail": f"“{sent[:120]}” cites no source: every sentence here cites one"})
    known = set(explainer_ids(pack)) | {c["id"] for c in pack.get("cards", [])}
    for i, src in enumerate(draft.get("sources") or [], 1):
        about = src.get("about") if isinstance(src, dict) else None
        if not isinstance(about, list) or not about:
            errors.append({"where": f"sources[{i}].about", "rule": "source_about",
                           "detail": "missing: the explainer or card ids this source bears on (one or more)"})
            continue
        bad = [a for a in about if a not in known]
        if bad:
            errors.append({"where": f"sources[{i}].about", "rule": "source_about",
                           "detail": f"{bad} name no explainer or card in the pack"})
    return errors


def norm_url(u, fold_case: bool = True) -> str:
    """A URL as compared with the searched ones: the host exactly, lower-cased, with or without a leading
    "www."; the scheme, the fragment, a trailing slash and tracking parameters (utm_*, fbclid, gclid, ref)
    ignored; other query parameters kept, in order of name. `fold_case`: the path's case ignored too."""
    u = str(u or "").strip()
    m = _URL.match(u)
    if not m:
        u = u.split("#", 1)[0].rstrip("/")
        return u.lower() if fold_case else u
    host = m.group(1).lower()
    host = host.removeprefix("www.")
    path = m.group(2).rstrip("/")
    keep = sorted(kv for kv in (m.group(3) or "").split("&") if kv and not _TRACKING.match(kv.split("=", 1)[0]))
    return host + (path.lower() if fold_case else path) + ("?" + "&".join(keep) if keep else "")


def match_searched(url, searched) -> str | None:
    """The searched URL a cited one names, or None. A match with the path's case kept wins; failing that,
    a match ignoring the path's case counts only if it names one page (two searched URLs that differ only in
    the path's case are different pages, and a cited URL matching neither exactly names neither)."""
    if not isinstance(url, str):
        return None
    exact = sorted(u for u in searched if norm_url(u, fold_case=False) == norm_url(url, fold_case=False))
    if exact:
        return exact[0]          # the same page: they differ only in scheme, www, tracking or a trailing slash
    folded = sorted(u for u in searched if norm_url(u) == norm_url(url))
    pages = {norm_url(u, fold_case=False) for u in folded}
    return folded[0] if len(pages) == 1 else None


def _known_events(ct: str | None, keys: list[str], ticker: str | None) -> list[str]:
    """The pack's events of the kind `ct` names: code can time a cause of that kind from one of them."""
    earnings = [k for k in keys if k.startswith("EARNINGS:") or k.endswith("_EARNINGS")]
    if ct == "own_results":
        return [k for k in earnings if ticker and k in (f"EARNINGS:{ticker}", f"{ticker}_EARNINGS")]
    if ct == "central_bank":
        return [k for k in keys if k == "FOMC"]
    if ct == "economic_data":
        return [k for k in keys if k not in earnings and k != "FOMC"]
    return []
# R1b. A sentence about a move or a level: one of these words, or a name of an instrument.
MOVE_WORDS = re.compile(
    r"\b(?:ros[ea]|rises?|rising|f[ae]ll(?:s|ing)?|gain(?:s|ed|ing)?|los[st](?:es|ing)?|climb(?:s|ed|ing)?|"
    r"drop(?:s|ped|ping)?|declin(?:e|es|ed|ing)|sl(?:id|ide|ides|iding)|jump(?:s|ed|ing)?|surg(?:e|es|ed|ing)|"
    r"tumbl(?:e|es|ed|ing)|rall(?:y|ies|ied|ying)|s[au]nk|sinks?|plung(?:e|es|ed|ing)|soar(?:s|ed|ing)?|"
    r"slump(?:s|ed|ing)?|advanc(?:e|es|ed|ing)|retreat(?:s|ed|ing)?|rebound(?:s|ed|ing)?|moves?|moved|"
    r"days?|sessions?|close[sd]?|highs?|lows?)\b", re.IGNORECASE)


def _sentence_at(raw: str, pos: int) -> str:
    """The sentence of `raw` around `pos` (attribution's sentence breaks)."""
    start, end = 0, len(raw)
    for m in attribution.SENT_END.finditer(raw):
        if m.end() <= pos:
            start = m.end()
        else:
            end = m.end()
            break
    return raw[start:end]


def _about_a_move(sent: str, known) -> bool:
    plain = REF.sub(lambda m: m.group(0) if ".display" in m.group(0) or "ticker" in m.group(0) else " ", sent)
    return bool(MOVE_WORDS.search(plain)) or bool(known.find(plain)) or "{{card:" in sent


def _card_of(seg: dict, pack_ids: list[str]) -> tuple[str | None, str] | None:
    """(card id, path) for a reference into a card; the id is None when a pack.cards selector does not say."""
    if "ref" not in seg or "error" in seg:
        return None
    try:
        ref = parse(seg["ref"])
    except RefError:
        return None
    if ref.scope == "fact":
        cid = ref.path.split(".", 1)[0]
        return (None if cid == "pack" else cid), ref.path
    if ref.scope == "card":
        return ref.card_id, ref.path
    if ref.scope == "pack" and re.match(r"cards(\[|\.|$)", ref.path):
        m = re.match(r"cards\[(?:id=([^\]]+)|(\d+))\]\.?(.*)", ref.path)
        if not m:
            return None, ref.path
        cid = m[1] if m[1] else (pack_ids[int(m[2])] if int(m[2]) < len(pack_ids) else None)
        return cid, m[3]
    return None


def _cross_card(segs: list[dict], own: str | None, pack_ids: list[str]) -> list[str]:
    """pack.cards in any prose; in a card's text, any other card."""
    out = []
    for s in segs:
        c = _card_of(s, pack_ids)
        if c is None:
            continue
        cid, _ = c
        if cid is None and s["ref"].replace(" ", "").startswith("{{fact:"):
            continue          # a pack fact
        if s["ref"].replace(" ", "").startswith("{{pack.cards"):
            out.append(f"{s['ref']}: reference a card as card:<id>" + (f", and only this card ({own})" if own else ""))
        elif own is not None and cid != own:
            out.append(f"{s['ref']} is card {cid}'s; a card's text speaks only about its own card ({own})")
    return out


def _bare_values(segs: list[dict]) -> list[str]:
    """References that put a value in prose: anything but a fact, a name or a source; and any format."""
    out = []
    for s in segs:
        if "ref" not in s or "error" in s or "facts" in s or s.get("format") == "source":
            continue
        try:
            ref = parse(s["ref"])
        except RefError:
            continue
        if ref.scope == "source":
            continue
        leaf = str(s.get("path", "")).rsplit(".", 1)[-1].replace("[]", "")
        if ref.fmt:
            out.append(f"{s['ref']}: a reference takes no format in prose; for a number use a fact")
        elif leaf not in NAME_LEAVES or not isinstance(s.get("value"), str):
            out.append(f"{s['ref']} ({s['text']}) puts a value in prose; use the fact that states it "
                       "(the facts available are listed with the pack)")
    return out


def _cause_problems(rc: dict, dc: dict, where: str, own: str, events: list[str] | None = None,
                    ticker: str | None = None) -> tuple[list[dict], list[dict]]:
    """Errors and warnings on a cause (a card's, or the day's): `where` is its prefix ("cards.<id>",
    "day_cause"), `own` the start of the facts its reading and an unsourced channel may hold, `events` the
    pack's event keys and `ticker` the card's."""
    ct, basis = rc.get("cause_type"), rc.get("basis")
    out: list[dict] = []
    warns: list[dict] = []

    def err(field, rule, detail):
        out.append({"where": f"{where}.{field}", "rule": rule, "detail": detail})

    for sent in attribution.split_sentences(rc["reported"], keep_sources=True):
        if not any(k in ("fact", "source") for k, _ in sent):
            plain = "".join(v if k == "text" else v.get("text", "") for k, v in sent).strip()
            err("reported", "unsourced_report",
                f"“{plain[:100]}” cites no source and is not a fact: every sentence in `reported` carries a "
                "{{source:N}} or is a fact sentence; put inference and what the research did not find in `reading`")
    for s in rc["reading"]:
        if "facts" in s and not s["ref"].replace(" ", "").startswith(own):
            err("reading", "reading_facts", f"{s['ref']} is not one of its own facts: `reading` takes only "
                                            f"facts starting {own}; put others in `reported`, as fact sentences")
    if any(s.get("format") == "source" for s in rc["reading"]):
        err("reading", "reading_source", "`reading` is our reading and cites no source: put what a source says "
                                         "in `reported`, with its {{source:N}}")
    if basis == "unexplained" and rc["reported"]:
        err("reported", "basis", "basis is 'unexplained': nothing was reported, so `reported` stays empty; say in "
                                 "`reading` what was looked for")
    if basis == "reported" and not any(s.get("format") == "source" for s in rc["reported"]):
        err("reported", "basis", "basis is 'reported' but `reported` cites no source")
    if basis in ("inferred", "unexplained") and not rc["reading"]:
        err("reading", "basis", f"basis is '{basis}': say in `reading` what the evidence is consistent with, or "
                                "that no cause was found")
    fit = rc.get("cause_fit")
    if fit:
        msg = {"where": f"{where}.cause_time", "rule": "cause_time", "verdict": fit["verdict"], "detail": fit["reason"]}
        if fit["verdict"] in ("too_late", "after_close") and basis == "reported":
            out.append({**msg, "detail": fit["reason"] + "; downgrade the basis to inferred or unexplained, "
                                                         "or cite the earlier cause"})
        elif fit["verdict"] != "fits":
            warns.append(msg)

    if ct is None:
        err("cause_type", "cause_type", f"missing: one of {list(CAUSE_TYPES)}")
    elif (ct == "none_found") != (basis == "unexplained"):
        err("cause_type", "cause_type", f"cause_type '{ct}' with basis '{basis}': none_found goes with "
                                        "'unexplained', and only with it")
    elif ct in EVENT_TYPES and basis == "reported" and dc.get("cause_time") is None:
        err("cause_time", "cause_type", f"'{ct}' is an event: a reported one gives cause_time, so code can check "
                                        "when it became public")
    elif ct in EVENT_TYPES and basis == "inferred" and dc.get("cause_time") is None:
        known = _known_events(ct, events or [], ticker)
        if known:
            err("cause_time", "cause_type",
                f"'{ct}' is an event and the pack has {', '.join(known)}: give cause_time "
                f"{{\"event\": \"{known[0]}\"}} (or a source's time, when the cause was another release), so code "
                "can check the timing")
    chan = rc.get("channel") or []
    if ct is not None:
        if ct == "none_found" and chan:
            err("channel", "channel", "a card with no cause found has no channel; leave it empty")
        elif ct != "none_found" and not chan:
            err("channel", "channel", "say in one sentence how the cause reached this card")
    if chan:
        n = len(attribution.split_sentences(chan, keep_sources=True))
        if n > 1:
            err("channel", "channel", f"{n} sentences: the channel is one sentence")
        cites = any(s.get("format") == "source" for s in chan)
        if rc.get("channel_sourced") and not cites:
            err("channel", "channel", "channel_sourced is true but the channel cites no source")
        if not rc.get("channel_sourced"):
            if cites:
                err("channel", "channel", "the channel cites a source: set channel_sourced, or drop the citation")
            for s in chan:
                if "facts" in s and not s["ref"].replace(" ", "").startswith(own):
                    err("channel", "reading_facts", f"{s['ref']} is not one of its own facts: an unsourced "
                                                    "channel is shown with the reading and takes only facts "
                                                    f"starting {own}")
    via = rc.get("via") or []
    bad = [v for v in via if v not in VIA]
    if bad:
        err("via", "via", f"{bad}: via takes only {list(VIA)}")
    if len(set(via)) < len(via):
        err("via", "via", "a path listed twice")
    if via and ct == "none_found":
        err("via", "via", "a card with no cause found has no path; leave via empty")
    return out, warns


_SUFFIX = re.compile(r"(?:,?\s+(?:Inc\.?|Incorporated|Corp\.?|Corporation|Co\.?|Company|Ltd\.?|Limited|plc|PLC|"
                     r"L\.?P\.?|N\.?V\.?|S\.?A\.?|AG|SE|Holdings?|Group|Class [A-C]|\(The\)|The))+\s*$")


def _name_forms(name: str) -> list[str]:
    """The stored name, and the same without its legal suffixes ("Hilton Worldwide Holdings Inc." ->
    "Hilton Worldwide") when that is still two words or more: a one-word form ("Target", "Apple") could be a
    common word at the start of a sentence, so only the ticker and the longer forms are matched."""
    full = " ".join(name.split())
    forms = [full]
    short = _SUFFIX.sub("", full).strip(" ,")
    if short and short != full and len(short.split()) >= 2:
        forms.append(short)
    return [f for f in forms if f and not f.islower()]


# B1 (the reviewer, 2026-12-02): a ticker that is also a word ("A", "T", "ALL", "IT", "ON", "KEY", "NOW") is
# matched only as "$A", "(A)" or "ticker A". No word list ships offline here, so: every ticker of one or two
# letters, and these longer ones that are English words (a name like "HLT" is still matched bare).
WORD_TICKERS = frozenset({
    "AIR", "ALL", "AMP", "ANY", "APP", "ARE", "ARM", "BIG", "BOX", "CAN", "CAR", "CAT", "DAY", "DOC", "DOW", "EAT",
    "ELF", "FUN", "GAS", "HAS", "HOT", "ICE", "KEY", "LOW", "MAN", "MAT", "MET", "NET", "NEW", "NOW", "OIL", "ONE",
    "OUT", "PAY", "PEG", "RUN", "SEE", "SKY", "SUN", "TAP", "TOP", "WAY", "ZIP",
    "BALL", "BILL", "CASH", "COIN", "CORE", "COST", "DASH", "DECK", "EDIT", "FAST", "FIVE", "GOOD", "HOLD", "HOOD",
    "KEYS", "LIFE", "LOVE", "MAIN", "META", "NICE", "OPEN", "PEAK", "PLAY", "PLUG", "POOL", "RACE", "ROLL", "SAVE",
    "SNOW", "STAR", "TEAM", "TECH", "TRUE", "WELL"})
# B6: a held-back company named by its first word right before a move says how it traded: the name, an optional
# "'s" and "shares"/"stock", at most one adverb or auxiliary ("sharply", "was"), then a move verb or a percentage
# ("Hilton fell 2%", "Hilton's shares slid"). A common word that leads a name ("Target rates rose", "Equity
# markets fell") is ordinary prose (the reviewer, 2026-12-02).
_MOVE_WORDS = (r"(?:rose|rises?|risen|rising|fell|falls?|fallen|falling|jump(?:ed|s|ing)?|slid(?:e|es|ing)?|"
               r"gain(?:ed|s|ing)?|drop(?:ped|s|ping)?|climb(?:ed|s|ing)?|sank|sinks?|sinking|sunk|"
               r"rall(?:ied|ies|y|ying)|tumbl(?:ed|es|e|ing)|surg(?:ed|es|e|ing)|plung(?:ed|es|e|ing)|"
               r"slip(?:ped|s|ping)?|soar(?:ed|s|ing)?|advanc(?:ed|es|ing)|declin(?:ed|es|ing)|lost|added|"
               r"rebound(?:ed|s|ing)?|higher|lower|outperform\w*|underperform\w*)")
# "ended", "closed", "finished", with "down" or "up" after it, lead to a move too ("Hilton ended 2% lower",
# "Hilton closed down 2%") (the reviewer, 2026-12-02); "Hilton closed the deal" passes.
_BETWEEN = (r"(?:\s+(?:\w+ly|was|were|is|are|had|has|have|also|then|later|"
            r"(?:ended|closed|finished)(?:\s+(?:down|up))?))?")
_PCT = r"[+\-−]?\d[\d.,]*\s?(?:%|percent\b)"


def _move_after(first: str) -> re.Pattern:
    return re.compile(rf"(?<![\w.$]){re.escape(first)}(?:['’]s)?(?:\s+(?:shares|stock))?{_BETWEEN}"
                      rf"\s+(?:{_MOVE_WORDS}\b|{_PCT})")


# A first word this generic names many companies: the first two words stand in for it.
_GENERIC_LEAD = frozenset({"American", "Applied", "Advanced", "Digital", "Eastern", "Federal", "First", "General",
                           "Global", "International", "National", "Northern", "Public", "Royal", "Southern", "United",
                           "Western"})


def _ticker_pattern(t: str) -> str:
    e = re.escape(t)
    tagged = rf"\${e}(?![\w-])|\({e}\)|\b[Tt]icker {e}(?![\w-])"
    return tagged if len(t) <= 2 or t in WORD_TICKERS else rf"{tagged}|(?<![\w.$]){e}(?![\w-])"


def _first_word(name: str) -> str | None:
    """The company's first word ("Hilton" for "Hilton Worldwide Holdings Inc."), without a leading "The"; two
    words when the first is generic ("General Motors"); None when it is too short or not capitalised."""
    words = [w for w in _SUFFIX.sub("", " ".join(name.split())).strip(" ,").split() if w]
    if words and words[0] == "The":
        words = words[1:]
    if not words or len(words[0]) < 3 or not words[0][0].isupper():
        return None
    return " ".join(words[:2]) if words[0] in _GENERIC_LEAD and len(words) > 1 else words[0]


def held_back_errors(texts: list[tuple[str, str, list[dict]]], pack: dict) -> list[dict]:
    """Prose typed by the writer that names a held-back ticker or its company: the pack has no close for it
    today, so nothing about it can be said from the pack (the planner, 2026-12-01). A ticker is matched as a
    whole word, case-sensitive, or only tagged ("$A", "(A)", "ticker A") when it is also a word (B1); a company by
    its stored name, as a whole phrase, case-sensitive, with or without its legal suffix; and the company's first
    word right before a move fails too (B6: "Hilton fell 2%"; "Hilton" in passing passes). Text rendered
    from a fact (pack.held_back says which names were held back) is not typed prose and is never checked."""
    held = sorted((pack.get("held_back") or {}).keys())
    if not held:
        return []
    stored = pack.get("held_back_names") or {}
    pats, firsts = [], []
    for t in held:
        name = stored.get(t) if isinstance(stored.get(t), str) else None
        forms = _name_forms(name) if name else []
        alts = [_ticker_pattern(t)] + [rf"(?<![\w.$]){re.escape(f)}(?![\w-])"
                                      for f in sorted(set(forms), key=len, reverse=True)]
        pats.append((t, re.compile("|".join(alts))))
        first = _first_word(name) if name else None
        if first:
            firsts.append((t, _move_after(first)))
    out = []
    for where, _raw, segs in texts:
        typed = " ".join(seg.get("text") or "" for seg in segs if "ref" not in seg)
        named = set()
        for t, pat in pats:
            m = pat.search(typed)
            if m:
                named.add(t)
                out.append({"where": where, "rule": "held_back_name",
                            "detail": f"“{m.group(0)}”: {t} was held back today (no close from the provider), "
                                      "so the brief says nothing about it"})
        for t, pat in firsts:
            m = pat.search(typed) if t not in named else None
            if m:
                out.append({"where": where, "rule": "held_back_name",
                            "detail": f"“{m.group(0)}”: {t} was held back today (no close from the provider), so "
                                      "the brief says nothing about how it traded"})
    return out


def next_split_detail(nexts: list[str], pack: dict) -> str:
    """The retry text for two or more next-event facts in one field. It names {{fact:pack.next}} only on a day that
    has it (facts.available, the list the schema and the facts text read): without it (an event with no name or date
    beside others) the retry asks for one next-event fact, never for a fact the day lacks (unit 4, 2026-12-10)."""
    said = f"{len(nexts)} next-event facts ({', '.join(nexts)}): "
    if any(f.name == "pack.next" for f in facts.available(pack)):
        return said + "use {{fact:pack.next}}, which groups the events due at the same time in one clause"
    return said + "use one next-event fact; the grouped next-events fact does not exist today"


_RELEASE_FACT = re.compile(r"\{\{\s*fact:\s*pack\.(?:surprise|chain|principle)\.")


def is_release_day(draft: dict, pack: dict, model_draft: bool = False) -> bool:
    """The draft is the release-day brief as the pack calls for it (plan 5): written by the model, no card in the
    pack or the draft, reason_key "release_day", and its release_day block EQUAL to release_day_trigger(pack)."""
    from . import release_day as rd

    if not (model_draft or draft.get("written_by") == "model") or pack.get("cards") or draft.get("cards"):
        return False
    trigger = rd.release_day_trigger(pack)
    return bool(trigger) and draft.get("reason_key") == rd.REASON_KEY and draft.get("release_day") == {"events": trigger}


def release_day_errors(draft: dict, pack: dict, model_draft: bool = False) -> list[dict]:
    """Plan 5, for every writer. A model-written draft with no card is accepted only as the release-day brief: its
    reason_key is "release_day" and its release_day block equals release_day_trigger(pack), recomputed here from the
    pack alone; otherwise it is refused (empty_cards, or release_day when it carries a stamp the pack does not call
    for). The stamp on any other draft is refused. A code draft (the template) is unchanged.

    The release-day brief cites no source and lists none; it writes explainers for the triggering releases only, with
    no consensus, guidance or FOMC tone; and it names each principle its releases test by the principle's fact
    ({{fact:pack.principle.<id>}}), so the statement the reader sees is the pack's stored one, rendered by code (the
    model never types it). Any other model draft may not cite the release-day facts, which its request never listed
    (release_fact)."""
    from . import release_day as rd
    from .writer import release_explainer_ids

    out: list[dict] = []
    model = model_draft or draft.get("written_by") == "model"
    stamped = "reason_key" in draft or "release_day" in draft
    ok_day = is_release_day(draft, pack, model_draft)
    if model and not pack.get("cards") and not draft.get("cards") and not ok_day:
        trigger = rd.release_day_trigger(pack)
        if not stamped:
            out.append({"where": "cards", "rule": "empty_cards",
                        "detail": "a model-written brief with no card is only the release-day brief (reason_key "
                                  "release_day); a day with no card and no release that calls for one gets the "
                                  "template"})
        elif not trigger:
            out.append({"where": "release_day", "rule": "release_day",
                        "detail": "the pack does not call for a release-day brief: no release that day met a "
                                  "principle's whole condition or had a surprise of at least one typical surprise"})
        else:
            out.append({"where": "release_day", "rule": "release_day",
                        "detail": f"the stamp is not what the pack calls for: {json.dumps(trigger)[:300]}"})
    elif stamped and not ok_day:
        out.append({"where": "release_day", "rule": "release_day",
                    "detail": "only a model-written brief with no card carries reason_key and release_day"})
    if ok_day:
        trigger = draft["release_day"]["events"]
        allowed = release_explainer_ids(pack, trigger)
        if draft.get("sources"):
            out.append({"where": "sources", "rule": "release_day",
                        "detail": "the release-day brief has no research step: it lists no source"})
        if _SOURCE.search(json.dumps(draft, ensure_ascii=False)):
            out.append({"where": "draft", "rule": "release_day",
                        "detail": "the release-day brief cites no source: there are none"})
        written = [e.get("event") for e in draft.get("explainers") or [] if isinstance(e, dict)]
        for eid in written:
            if eid not in allowed:
                out.append({"where": f"explainers.{eid}", "rule": "release_day",
                            "detail": f"only the triggering releases' explainers ({allowed}) are written"})
        for eid in allowed:
            if eid not in written:
                out.append({"where": "explainers", "rule": "release_day", "detail": f"{eid} is not written"})
        for e in draft.get("explainers") or []:
            for k in ("consensus", "guidance", "fomc_tone"):
                if isinstance(e, dict) and e.get(k) is not None:
                    out.append({"where": f"explainers.{e.get('event')}.{k}", "rule": "release_day",
                                "detail": "always null on the release-day brief: there is no source"})
        said = " ".join(str(draft.get(f) or "") for f in FIELDS).replace(" ", "")
        keys = {e["event_key"] for e in trigger}
        for _, x in facts.release_items(pack):
            if x["event_key"] not in keys:
                continue
            for pr in x.get("principles") or []:
                pid = pr.get("id") if isinstance(pr, dict) else None
                if isinstance(pid, str) and "{{fact:pack.principle." + pid + "}}" not in said:
                    out.append({"where": "summary", "rule": "release_principle",
                                "detail": f"name the principle {pid} by its statement, {{{{fact:pack.principle.{pid}}}}}"})
    elif model and _RELEASE_FACT.search(json.dumps(draft, ensure_ascii=False)):
        out.append({"where": "draft", "rule": "release_fact",
                    "detail": "the release-day facts (pack.surprise, pack.chain, pack.principle) are only for the "
                              "release-day brief"})
    return out


def validate(draft: dict, pack: dict, rendered: Rendered | None = None, instruments=None,
             searched_urls=None, model_draft: bool = False, gist: bool | None = None,
             passages: list | None = None) -> dict[str, Any]:
    """`instruments`: the instruments table (ticker index, a `name` column), so a company name typed by hand
    counts as a name (attribution.py). Without it, the universe, the cards and the pack supply the names.
    `searched_urls`: the URLs the research searches returned; given, every source must be one of them.
    `model_draft`: the draft is the model's reply, which may not set the fields code sets (CODE_FIELDS).
    `gist`: check brief-draft/4's gists (default: when the draft says it is /4); `passages`: the research's cited
    text, which a gist must not copy."""
    r = rendered or render(draft, pack)
    errors = [{"where": p["where"], "rule": "render", "detail": p["reason"] + (f" ({p['ref']})" if p.get("ref") else "")}
              for p in r.problems]
    warnings: list[dict] = []
    names, values = pack_names(pack), pack_values(pack)
    spans = {k: 0 for k in SPAN_KINDS}
    cards = {c["id"]: c for c in pack.get("cards", [])}
    drafted = {c.get("id"): c for c in draft.get("cards") or []}

    texts: list[tuple[str, str, list[dict]]] = [(f, draft.get(f) or "", r.fields[f]) for f in FIELDS]
    day_draft = draft.get("day_cause") if isinstance(draft.get("day_cause"), dict) else {}
    if r.day_cause:
        for f in DAY_FIELDS:
            texts.append((f"day_cause.{f}", day_draft.get(f) or "", r.day_cause[f]))
    for rc in r.cards:
        for f in CARD_FIELDS:
            texts.append((f"cards.{rc['id']}.{f}", drafted.get(rc["id"], {}).get(f) or "", rc[f]))
    ex_drafted = {e.get("event"): e for e in draft.get("explainers") or [] if isinstance(e, dict)}
    for re_ in r.explainers or []:
        for f in EXPLAINER_FIELDS:
            texts.append((f"explainers.{re_['event']}.{f}", ex_drafted.get(re_["event"], {}).get(f) or "", re_[f]))

    pack_ids = list(cards)
    known = attribution.Names(pack, instruments)
    unverified: list[dict] = []
    cited: set[int] = set()
    for where, raw, segs in texts:
        own = where.split(".")[1] if where.startswith("cards.") else None
        crossed = _cross_card(segs, own, pack_ids)
        for msg in crossed:
            errors.append({"where": where, "rule": "cross_card", "detail": msg})
        if not crossed:
            for rule, msg in attribution.problems(segs, pack, known, own):
                errors.append({"where": where, "rule": rule, "detail": msg})
            for msg in attribution.no_verb_warnings(segs):
                warnings.append({"where": where, "rule": "no_verb", "detail": msg})
        words = attribution.unverified_names(segs, pack, known)
        if words:
            unverified.append({"where": where, "words": words})
        for sp in typed_spans(raw, names, values, known.find):
            if sp["kind"] in ("magnitude", "record"):
                sent = _sentence_at(raw, sp["start"])
                if _SOURCE.search(sent):
                    # R1a: the claim is the cited source's, not a number about the market.
                    warnings.append({"where": where, "rule": "sourced_claim", "kind": sp["kind"],
                                     "detail": f"“{sp['text']}” in a sentence citing a source"})
                    continue
                if sp["kind"] == "record" and not _about_a_move(sent, known):
                    # R1b: a superlative about the world, not about a move or a level: shown, not blocking.
                    warnings.append({"where": where, "rule": "record_claim", "kind": "record",
                                     "detail": f"“{sp['text']}” with no source, in a sentence not about a move"})
                    continue
            spans[sp["kind"]] += 1
            what = {"pack_number": "a pack value typed by hand; reference it",
                    "external_figure": "a figure not in the pack; describe it without the number, the source carries it",
                    "date": "a date; reference it with |date or |year",
                    "time": "a clock time; reference the card's timing with |time",
                    "magnitude": "a size or rank in words (an ordinal, multiple, fraction or period); "
                                 "a size comes only from a fact",
                    "record": "a record or superlative claim; how extreme a move was, and over how long, "
                              "comes only from a fact (its rarity)",
                    "other": "a typed number"}[sp["kind"]]
            errors.append({"where": where, "rule": "typed_number", "kind": sp["kind"],
                           "detail": f"“{sp['text']}”: {what}"})
        for msg in _bare_values(segs):
            errors.append({"where": where, "rule": "bare_value", "detail": msg})
        cited.update(s["value"] for s in segs if s.get("format") == "source")
        nexts = [s["ref"] for s in segs if s.get("ref", "").replace(" ", "").startswith("{{fact:pack.next_event.")]
        if len(nexts) > 1:
            errors.append({"where": where, "rule": "next_split", "detail": next_split_detail(nexts, pack)})

    if r.day_cause is None:
        errors.append({"where": "day_cause", "rule": "day_cause",
                       "detail": "missing: say what drove the market as a whole (none_found if nothing did)"})
    else:
        e, w = _cause_problems(r.day_cause, day_draft, "day_cause", "{{fact:pack.", event_keys(pack))
        errors += e
        warnings += w
        # (the reading and an unsourced channel: reading_facts above)
        for f in ("reported", "channel") if r.day_cause["channel_sourced"] else ("reported",):
            for s in r.day_cause[f]:
                if "facts" in s and not s["ref"].replace(" ", "").startswith("{{fact:pack."):
                    errors.append({"where": f"day_cause.{f}", "rule": "day_facts",
                                   "detail": f"{s['ref']} is a card's fact: the day's cause holds the pack's facts "
                                             "only"})
    day_type = (r.day_cause or {}).get("cause_type")
    for rc in r.cards:
        cid, pc = rc["id"], cards[rc["id"]]
        e, w = _cause_problems(rc, drafted.get(cid, {}), f"cards.{cid}", "{{fact:" + cid + ".", event_keys(pack),
                               pc.get("ticker"))
        errors += e
        warnings += w
        rel = rc.get("relation_to_day")
        if rel is None:
            errors.append({"where": f"cards.{cid}.relation_to_day", "rule": "relation_to_day",
                           "detail": f"missing: one of {list(RELATIONS)}"})
        elif day_type is not None and (rel == "no_day_driver") != (day_type == "none_found"):
            errors.append({"where": f"cards.{cid}.relation_to_day", "rule": "relation_to_day",
                           "detail": f"'{rel}' with a day's cause of type '{day_type}': no_day_driver goes with a "
                                     "day_cause of none_found, and only with it"})
        lead = facts.lead_name(pc, pack)
        if lead and not any(s.get("ref", "").replace(" ", "") == "{{fact:" + lead + "}}" for s in rc["what_happened"]):
            errors.append({"where": f"cards.{cid}.what_happened", "rule": "lead_fact",
                           "detail": f"must state the card's lead fact {{{{fact:{lead}}}}}"})
        if (pc.get("split") or {}).get("relation") == "context":
            for f in CARD_FIELDS:
                if any(x["path"].startswith(f"pack.cards[id={cid}].split") for s in rc[f] for x in s.get("facts", [])):
                    warnings.append({"where": f"cards.{cid}.{f}", "rule": "context_evidence",
                                     "detail": f"uses the split, which describes today's move, not the flagged "
                                               f"measure ({pc.get('flag_measures')})"})

    errors += held_back_errors(texts, pack)
    if (pack.get("chance") or {}).get("verdict") == "quiet":
        for f in ("headline", "summary"):
            m = ALARM.search(REF.sub(" ", draft.get(f) or ""))
            if m:
                warnings.append({"where": f, "rule": "quiet_day",
                                 "detail": f"“{m.group(0)}” on a day the verdict calls quiet"})
    if model_draft:
        for f in CODE_FIELDS:
            if f in draft:
                errors.append({"where": f, "rule": "model_fields",
                               "detail": f"`{f}` is set by code when the brief is saved, never by the writer"})
    errors += release_day_errors(draft, pack, model_draft)
    from . import consensus
    from .schema import VERSION_EXPLAINERS, VERSION_GIST

    sourced: dict | None = None
    if r.explainers is not None:
        errors += explainer_errors(draft, pack, r, sourced=not is_release_day(draft, pack, model_draft))
        sourced, refused = consensus.check(draft, pack, passages)
        warnings += refused
        errors += consensus.word_errors(draft, pack, sourced)
    # Expectation, guidance and tone words outside the explainers (F1): in every version, code's gate only.
    outside, relied = consensus.outside_errors(draft, pack, sourced)
    errors += outside
    # brief-draft/5: what the gate finds with the untied skip off, applied only when the verifier did not run
    # (verify.apply), so guidance and tone words in a sentence tied to no event then fail the brief (fail closed).
    untied = [e for e in consensus.outside_errors(draft, pack, sourced, untied=True)[0] if e not in outside] \
        if sourced is not None else []
    if gist if gist is not None else draft.get("version") in (VERSION_GIST, VERSION_EXPLAINERS):
        errors += gist_errors(draft.get("sources") or [], passages)
    if searched_urls is not None:
        for i, src in enumerate(draft.get("sources") or [], 1):
            url = src.get("url") if isinstance(src, dict) else None
            if match_searched(url, searched_urls) is None:
                errors.append({"where": f"sources[{i}]", "rule": "source_not_searched",
                               "detail": f"{str(url)[:200]!r} is not among the research step's search results: cite "
                                         "only pages the searches returned"})
    for i in range(1, len(r.sources) + 1):
        if i not in cited:
            warnings.append({"where": f"sources[{i}]", "rule": "uncited_source", "detail": "listed but never cited"})

    return {"ok": not errors, "errors": errors, "warnings": warnings,
            # brief-draft/5: each explainer's consensus, guidance or FOMC tone that passed its checks (consensus.py)
            **({"sourced": sourced} if sourced is not None else {}),
            # brief-draft/5: the sourced claims a sentence outside the explainers relied on (verify.apply)
            **({"outside_relied": relied} if sourced is not None else {}),
            **({"outside_untied": untied} if sourced is not None else {}),
            "rejected_spans": spans,
            # For a person to read: capitalised words in sentences with a number that code could not match to
            # a known instrument (a company outside the lists, or not a name at all).
            "unverified_names": unverified,
            "checked": {"fields": len(texts), "references": sum(1 for _, _, segs in texts for s in segs if "ref" in s),
                        "cards": len(r.cards)}}
