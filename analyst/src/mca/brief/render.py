"""Turn a draft brief and its data pack into the brief a reader sees.

Code puts every number in. Each text field becomes a list of segments:
plain text, a fact (a clause code wrote, facts.py) with every path it read,
or a rendered name reference that keeps its source path and raw value, so the
reading view can style it and show where it came from, and the validator can
check it. `text` is the same brief as plain text.

Code decides two things about wording itself. A fact that mentions its
instrument again in a paragraph, with that instrument the last one named, is
written in its short form (facts.shorten: "its usual daily swing"); the
segment keeps its full text as `full_text`. Sources are numbered in the order
they first appear in the rendered brief (headline, summary, each card, watch
next), so the reader meets [1] first; a citation segment's `value` is that
number, and `sources` is in that order (a listed source never cited comes
last). A source's date is shown only when the search results confirmed it
(`source_dates`); otherwise its `date_status` is "not confirmed".

A card carries its cause_type, channel_sourced and via as given; its channel
renders like any text field and is read after `reported` when sourced and with
the reading when not (text()).

Rendering collects problems instead of stopping at the first, so one pass
reports everything wrong with a draft. A field with a problem renders the
bad reference as "[?]" and is listed in `problems`; a brief with any problem
must not be published (the validator's rule).
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any
from urllib.parse import urlparse

from . import cause as cause_mod
from . import facts
from .refs import REF, RefError, _date, parse, resolve
from .schema import (
    BASIS,
    BASIS_LABEL,
    CAUSE_TYPES,
    DAY_CAUSE_TYPES,
    DAY_LABEL,
    READING_LABEL,
    RELATIONS,
    VERSION,
    VERSION_EXPLAINERS,
    VERSION_GIST,
    explainer_ids,
)

FIELDS = ("headline", "summary", "watch_next")
HASH_PREFIX = "sha256:"


def pack_hash(pack: dict) -> str:
    """A fingerprint of a data pack, over a canonical JSON serialisation (sorted keys, no spaces, UTF-8).

    Compute it once, when the pack is saved, and store it with the pack; never
    recompute it to compare. The pack's floats can differ in the last digit if it
    is recomputed on another machine, and a database's JSON type need not keep
    the serialisation. A rendered brief carries the stored hash of the pack it
    was rendered from, so a reader can refuse a brief whose hash does not match
    the stored hash of the pack beside it.
    """
    text = json.dumps(pack, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return HASH_PREFIX + hashlib.sha256(text.encode("utf-8")).hexdigest()
# Reading order: an unsourced channel cites nothing, so its place among them does not change the numbering.
CARD_FIELDS = ("title", "what_happened", "reported", "channel", "reading")
CAUSE_FIELDS = ("reported", "reading")
OPTIONAL_FIELDS = ("reported", "channel", "reading")
DAY_FIELDS = ("reported", "channel", "reading")
EXPLAINER_FIELDS = ("what_happened", "why_it_mattered")
EXPLAINER_DATA = ("consensus", "guidance", "fomc_tone")
# The day's cause is timed against no single instrument: only after the close or before the prior close count.
_DAY_TIMING = {"applicable": False, "scope": "day", "reason": "the day's cause is not timed against one instrument"}
_LINK_DATE = re.compile(r"(?<!\d)((?:19|20)\d{2})([/-])(\d{2})\2(\d{2})(?!\d)")


def link_date(url: str | None) -> str | None:
    """The date in a link's path (/2025/04/04/, /2025-04-04/), as ISO; None when there is none."""
    m = _LINK_DATE.search(urlparse(url or "").path)
    if not m:
        return None
    try:
        return date(int(m[1]), int(m[3]), int(m[4])).isoformat()
    except ValueError:
        return None


def _cause(c: dict, where: str, pack: dict, sources: list, problems: list, cat: dict, types, timing) -> dict:
    """The fields a card and the day's cause share: basis, cause_type, channel, via, the reported, channel
    and reading segments, and the cause_fit of its cause_time."""
    basis = c.get("basis")
    if basis not in BASIS:
        problems.append({"where": f"{where}.basis", "ref": None, "reason": f"basis must be one of {list(BASIS)}"})
    out = {"basis": basis, "basis_text": BASIS_LABEL.get(basis, "basis missing"), "cause_type": c.get("cause_type"),
           "channel_sourced": bool(c.get("channel_sourced")), "via": list(c.get("via") or [])}
    if c.get("cause_type") is not None and c["cause_type"] not in types:
        problems.append({"where": f"{where}.cause_type", "ref": None, "reason": f"cause_type must be one of {list(types)}"})
    for f in DAY_FIELDS:
        out[f] = segments(c.get(f) or "", pack, sources, f"{where}.{f}", problems, cat)
    if not any(c.get(f) for f in CAUSE_FIELDS):
        problems.append({"where": f"{where}.reported", "ref": None,
                         "reason": "reported and reading are both empty: say what is known, or that nothing is"})
    out["reading_label"] = READING_LABEL
    # Does the claimed cause come before the move (brief/cause.py)? Checked for a reported cause
    # always, for an inferred one when it gives a time; an unexplained one has no cause to time.
    ct = c.get("cause_time")
    cause, why = cause_mod.resolve(ct, pack, sources)
    if why:
        problems.append({"where": f"{where}.cause_time", "ref": None, "reason": why})
    if ct is not None and basis == "unexplained":
        problems.append({"where": f"{where}.cause_time", "ref": None,
                         "reason": "an unexplained cause has nothing to time; drop cause_time"})
    out["cause_fit"] = (cause_mod.fit(cause, timing, pack)
                        if basis == "reported" or (basis == "inferred" and ct is not None) else None)
    return out


def _t(segs) -> str:
    return "".join(s["text"] for s in segs)


def _cause_lines(c: dict, lead: str = "") -> list[str]:
    """A cause's lines in the plain text: reported (with a sourced channel), the reading (with an unsourced
    channel) under READING_LABEL, then the basis label."""
    sourced = c["channel"] if c.get("channel_sourced") else []
    reading = " ".join(x for x in (_t(c["reading"]), "" if sourced else _t(c["channel"])) if x)
    out = []
    if c["reported"] or sourced:
        out.append(lead + " ".join(x for x in (_t(c["reported"]), _t(sourced)) if x))
        lead = ""
    if reading:
        out.append(f"{lead}{READING_LABEL}: {reading}")
    return [*out, f"[{c['basis_text']}]"]


@dataclass
class Rendered:
    date: str
    fields: dict[str, list[dict]]              # headline, summary, watch_next -> segments
    cards: list[dict]                          # pack order: id, label, basis, title/what_happened/reported/reading segments
    sources: list[dict]
    problems: list[dict] = field(default_factory=list)  # {where, ref, reason}
    pack_hash: str | None = None               # the stored hash of the pack this was rendered from
    day_cause: dict | None = None              # the day's cause: reported/channel/reading segments, basis, type
    written_by: str = "model"                  # "code" for a brief code wrote (nightly.fallback_draft)
    fallback_reason: str | None = None
    version: str = VERSION                     # VERSION_GIST when the draft says so (its sources carry gists)
    explainers: list[dict] | None = None       # brief-draft/5: the writer's words on the day's events, pack order

    @property
    def ok(self) -> bool:
        return not self.problems

    def to_dict(self) -> dict[str, Any]:
        return {"version": self.version, "date": self.date, "pack_hash": self.pack_hash,
                "written_by": self.written_by, "fallback_reason": self.fallback_reason, **self.fields,
                "day_cause": self.day_cause, "cards": self.cards, "sources": self.sources, "problems": self.problems,
                **({"explainers": self.explainers} if self.version == VERSION_EXPLAINERS else {})}

    def text(self) -> str:
        L = [_t(self.fields["headline"]), "", _t(self.fields["summary"]), ""]
        if self.day_cause:
            L += [*_cause_lines(self.day_cause, f"{DAY_LABEL}: "), ""]
        for i, c in enumerate(self.cards, 1):
            L += [f"{i}. {_t(c['title'])}", _t(c["what_happened"]), *_cause_lines(c), ""]
        if self.fields["watch_next"]:
            L += ["Next: " + _t(self.fields["watch_next"]), ""]
        for i, s in enumerate(self.sources, 1):
            note = " (synthetic example)" if s.get("synthetic") else ""
            when = ""
            if s.get("date"):
                when = f"{_date(s['date'])}{' (date from the link)' if s.get('date_status') == 'from the link' else ''}, "
            L.append(f"[{i}] {s.get('publisher', '')}, “{s.get('title', '')}”, {when}{s.get('url', '')}{note}")
        return "\n".join(L).rstrip() + "\n"


def _sentence_start(out: list[dict]) -> bool:
    before = "".join(s["text"] for s in out).rstrip()
    return not before or before[-1] in ".!?"


# Prose between references that names nothing: punctuation and the fixed connectives.
_NEUTRAL = re.compile(r"^[\s,;:.!?\"”’')\]]*(?:(?:and|as|while|but)\b[\s,;:.!?]*)?$", re.IGNORECASE)


def segments(text: str, pack: dict, sources: list[dict], where: str, problems: list[dict],
             cat: dict | None = None) -> list[dict]:
    """A fact renders as {text, ref, facts: [{path, value, format}]}, capitalised at the start of a sentence;
    any other reference as {text, ref, path, value, format}; a failed one as {text: "[?]", ref, error}.

    One call is one paragraph: a fact whose subject is the last instrument named in it (by a fact or a name
    reference, with no prose of the writer's own since) takes its short form, with `full_text` kept."""
    out: list[dict] = []
    pos = 0
    last: str | None = None      # the last instrument named in this paragraph
    link_seen = False            # the long own-way phrase has been read in this paragraph
    for m in REF.finditer(text or ""):
        if m.start() > pos:
            gap = text[pos:m.start()]
            out.append({"text": gap})
            if not _NEUTRAL.match(gap):
                last = None
        try:
            ref = parse(m.group(0))
            if ref.scope == "fact":
                if ref.fmt:
                    raise RefError(f"{m.group(0)}: a fact takes no format; code writes the whole clause")
                f = facts.resolve(ref.path, pack, cat)
                seg = f.segment(m.group(0))
                if f.subject and f.subject == last:
                    short = facts.shorten(seg["text"], f.subject, link_seen, mid_sentence=not _sentence_start(out))
                    if short != seg["text"]:
                        seg["full_text"], seg["text"] = seg["text"], short
                link_seen = link_seen or facts.LONG_LINK in f.text
                if f.subject or f.owners:
                    last = f.subject
                if _sentence_start(out):
                    seg["text"] = seg["text"][:1].upper() + seg["text"][1:]
                out.append(seg)
                pos = m.end()
                continue
            r = resolve(ref, pack, sources)
            if ref.scope != "source":
                last = r.value if isinstance(r.value, str) else None    # a name reference names an instrument
            out.append({"text": r.display, "ref": m.group(0), "path": r.path, "value": r.value, "format": r.fmt})
        except RefError as e:
            problems.append({"where": where, "ref": m.group(0), "reason": str(e)})
            out.append({"text": "[?]", "ref": m.group(0), "error": str(e)})
        pos = m.end()
    rest = (text or "")[pos:]
    if "{{" in rest or "}}" in rest:
        problems.append({"where": where, "ref": None, "reason": "unbalanced {{ }} braces"})
    if rest:
        out.append({"text": rest})
    return out


def _renumber(fields: dict[str, list[dict]], cards: list[dict], sources: list[dict],
              day: dict | None = None, explainers: list[dict] | None = None) -> list[dict]:
    """Number sources by first appearance in reading order; rewrite each citation and return the sources in
    that order (any never cited last, in their listed order). Each source keeps its listed number as `listed`."""
    order: list[int] = []
    day_fields = [day[f] for f in DAY_FIELDS] if day else []
    paragraphs = [fields["headline"], fields["summary"], *day_fields] + \
        [c[f] for c in cards for f in CARD_FIELDS] + [fields["watch_next"]] + \
        [e[f] for e in explainers or [] for f in EXPLAINER_FIELDS]
    for segs in paragraphs:
        for s in segs:
            if s.get("format") == "source" and isinstance(s.get("value"), int) and s["value"] not in order:
                order.append(s["value"])
    order += [n for n in range(1, len(sources) + 1) if n not in order]
    new = {old: i for i, old in enumerate(order, 1)}
    for segs in paragraphs:
        for s in segs:
            if s.get("format") == "source" and s.get("value") in new:
                s["value"] = new[s["value"]]
                s["text"] = f"[{s['value']}]"
    for c in [*cards, *([day] if day else [])]:
        cause = (c.get("cause_fit") or {}).get("cause") or {}
        if cause.get("from") == "source" and cause.get("source") in new:
            cause["source"] = new[cause["source"]]
            cause["label"] = f"source {cause['source']}"
    for e in explainers or []:
        for k in EXPLAINER_DATA:
            if isinstance(e.get(k), dict) and e[k].get("source") in new:
                e[k] = {**e[k], "source": new[e[k]["source"]]}
    return [{**sources[old - 1], "listed": old} for old in order]


def render(draft: dict, pack: dict, pack_hash: str | None = None,
           source_dates: dict[str, str | None] | None = None) -> Rendered:
    """`pack_hash` is the hash stored with the pack (see pack_hash); it is copied into the result.
    `source_dates`: url -> publication date (ISO) as the search results gave it, None when they gave only a
    relative age. Given, each source shows that date or none, with `date_status`; not given (a fixture), the
    sources carry no date."""
    problems: list[dict] = []
    sources = list(draft.get("sources") or [])
    if draft.get("date") != pack.get("date"):
        problems.append({"where": "date", "ref": None,
                         "reason": f"draft is for {draft.get('date')!r}, the pack for {pack.get('date')!r}"})
    cat = facts.catalogue(pack)
    fields = {f: segments(draft.get(f) or "", pack, sources, f, problems, cat) for f in FIELDS}

    by_id: dict[str, dict] = {}
    for c in draft.get("cards") or []:
        cid = c.get("id")
        if cid in by_id:
            problems.append({"where": f"cards.{cid}", "ref": None, "reason": "card written twice"})
        by_id[cid] = c
    pack_ids = [c["id"] for c in pack.get("cards", [])]
    for cid in by_id.keys() - set(pack_ids):
        problems.append({"where": f"cards.{cid}", "ref": None, "reason": "no such card in the pack"})

    cards = []
    for pc in pack.get("cards", []):
        cid = pc["id"]
        dc = by_id.get(cid)
        if dc is None:
            problems.append({"where": f"cards.{cid}", "ref": None, "reason": "card not written"})
            continue
        card = {"id": cid, "check": pc.get("check"), "label": pc.get("label"), "subject": pc.get("subject"),
                "display": pc.get("display"), "ticker": pc.get("ticker")}
        for f in ("title", "what_happened"):
            card[f] = segments(dc.get(f) or "", pack, sources, f"cards.{cid}.{f}", problems, cat)
            if not dc.get(f):
                problems.append({"where": f"cards.{cid}.{f}", "ref": None, "reason": "empty"})
        card.update(_cause(dc, f"cards.{cid}", pack, sources, problems, cat, CAUSE_TYPES, pc.get("timing")))
        rel = dc.get("relation_to_day")
        if rel is not None and rel not in RELATIONS:
            problems.append({"where": f"cards.{cid}.relation_to_day", "ref": None,
                             "reason": f"relation_to_day must be one of {list(RELATIONS)}"})
        card["relation_to_day"] = rel
        cards.append(card)

    for f in ("headline", "summary"):
        if not draft.get(f):
            problems.append({"where": f, "ref": None, "reason": "empty"})
    dc = draft.get("day_cause")
    day = _cause(dc, "day_cause", pack, sources, problems, cat, DAY_CAUSE_TYPES, _DAY_TIMING) \
        if isinstance(dc, dict) else None
    if day is not None:
        day["label"] = DAY_LABEL
    explainers = _explainers(draft, pack, sources, problems, cat) if draft.get("version") == VERSION_EXPLAINERS else None
    sources = _renumber(fields, cards, sources, day, explainers)
    if source_dates is not None:
        for s in sources:
            d, ln = source_dates.get(s.get("url")), link_date(s.get("url"))
            s["date"], s["date_status"] = ((d, "confirmed") if d else (ln, "from the link") if ln
                                           else (None, "not confirmed"))
    return Rendered(date=pack.get("date"), fields=fields, cards=cards, sources=sources, problems=problems,
                    pack_hash=pack_hash, day_cause=day, written_by=draft.get("written_by") or "model",
                    fallback_reason=draft.get("fallback_reason"),
                    version=draft["version"] if draft.get("version") in (VERSION_GIST, VERSION_EXPLAINERS) else VERSION,
                    explainers=explainers)


def _explainers(draft: dict, pack: dict, sources: list[dict], problems: list[dict], cat) -> list[dict]:
    """brief-draft/5's explainers, in the pack's order: each event's words as segments, and its sourced data
    (consensus, guidance, FOMC tone) as written; the validator decides whether code uses them."""
    ids = explainer_ids(pack)
    by_id: dict[str, dict] = {}
    for e in draft.get("explainers") or []:
        eid = e.get("event") if isinstance(e, dict) else None
        if eid not in ids:
            problems.append({"where": f"explainers.{eid}", "ref": None, "reason": "no such explainer in the pack"})
            continue
        if eid in by_id:
            problems.append({"where": f"explainers.{eid}", "ref": None, "reason": "explainer written twice"})
        by_id[eid] = e
    out = []
    for eid in ids:
        e = by_id.get(eid)
        if e is None:
            continue
        row = {"event": eid, **{k: e.get(k) for k in EXPLAINER_DATA}}
        for f in EXPLAINER_FIELDS:
            row[f] = segments(e.get(f) or "", pack, sources, f"explainers.{eid}.{f}", problems, cat)
        if not e.get("what_happened"):
            problems.append({"where": f"explainers.{eid}.what_happened", "ref": None, "reason": "empty"})
        out.append(row)
    return out
