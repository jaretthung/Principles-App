"""Turn a draft brief and its data pack into the brief a reader sees.

Code puts every number in. Each text field becomes a list of segments:
plain text, a fact (a clause code wrote, facts.py) with every path it read,
or a rendered name reference that keeps its source path and raw value, so the
reading view can style it and show where it came from, and the validator can
check it. `text` is the same brief as plain text.

Rendering collects problems instead of stopping at the first, so one pass
reports everything wrong with a draft. A field with a problem renders the
bad reference as "[?]" and is listed in `problems`; a brief with any problem
must not be published (the validator's rule).
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

from . import cause as cause_mod
from . import facts
from .refs import REF, RefError, parse, resolve
from .schema import BASIS, BASIS_LABEL, VERSION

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
CARD_FIELDS = ("title", "what_happened", "explanation")


@dataclass
class Rendered:
    date: str
    fields: dict[str, list[dict]]              # headline, summary, watch_next -> segments
    cards: list[dict]                          # pack order: id, label, basis, title/what_happened/explanation segments
    sources: list[dict]
    problems: list[dict] = field(default_factory=list)  # {where, ref, reason}
    pack_hash: str | None = None               # the stored hash of the pack this was rendered from

    @property
    def ok(self) -> bool:
        return not self.problems

    def to_dict(self) -> dict[str, Any]:
        return {"version": VERSION, "date": self.date, "pack_hash": self.pack_hash, **self.fields,
                "cards": self.cards, "sources": self.sources, "problems": self.problems}

    def text(self) -> str:
        def t(segs):
            return "".join(s["text"] for s in segs)

        L = [t(self.fields["headline"]), "", t(self.fields["summary"]), ""]
        for i, c in enumerate(self.cards, 1):
            L += [f"{i}. {t(c['title'])}", t(c["what_happened"]),
                  t(c["explanation"]), f"[{c['basis_text']}]", ""]
        if self.fields["watch_next"]:
            L += ["Next: " + t(self.fields["watch_next"]), ""]
        for i, s in enumerate(self.sources, 1):
            note = " (synthetic example)" if s.get("synthetic") else ""
            L.append(f"[{i}] {s.get('publisher', '')}, “{s.get('title', '')}”, {s.get('url', '')}{note}")
        return "\n".join(L).rstrip() + "\n"


def _sentence_start(out: list[dict]) -> bool:
    before = "".join(s["text"] for s in out).rstrip()
    return not before or before[-1] in ".!?"


def segments(text: str, pack: dict, sources: list[dict], where: str, problems: list[dict],
             cat: dict | None = None) -> list[dict]:
    """A fact renders as {text, ref, facts: [{path, value, format}]}, capitalised at the start of a sentence;
    any other reference as {text, ref, path, value, format}; a failed one as {text: "[?]", ref, error}."""
    out: list[dict] = []
    pos = 0
    for m in REF.finditer(text or ""):
        if m.start() > pos:
            out.append({"text": text[pos:m.start()]})
        try:
            ref = parse(m.group(0))
            if ref.scope == "fact":
                if ref.fmt:
                    raise RefError(f"{m.group(0)}: a fact takes no format; code writes the whole clause")
                f = facts.resolve(ref.path, pack, cat)
                seg = f.segment(m.group(0))
                if _sentence_start(out):
                    seg["text"] = seg["text"][:1].upper() + seg["text"][1:]
                out.append(seg)
                pos = m.end()
                continue
            r = resolve(ref, pack, sources)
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


def render(draft: dict, pack: dict, pack_hash: str | None = None) -> Rendered:
    """`pack_hash` is the hash stored with the pack (see pack_hash); it is copied into the result."""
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
        basis = dc.get("basis")
        if basis not in BASIS:
            problems.append({"where": f"cards.{cid}.basis", "ref": None, "reason": f"basis must be one of {list(BASIS)}"})
        card = {"id": cid, "check": pc.get("check"), "label": pc.get("label"), "subject": pc.get("subject"),
                "display": pc.get("display"), "ticker": pc.get("ticker"), "basis": basis, "basis_text": BASIS_LABEL.get(basis, "basis missing")}
        for f in CARD_FIELDS:
            card[f] = segments(dc.get(f) or "", pack, sources, f"cards.{cid}.{f}", problems, cat)
            if not dc.get(f):
                problems.append({"where": f"cards.{cid}.{f}", "ref": None, "reason": "empty"})
        # Does the claimed cause come before the move (brief/cause.py)? Checked for a reported cause
        # always, for an inferred one when it gives a time; an unexplained card has no cause to time.
        ct = dc.get("cause_time")
        cause, why = cause_mod.resolve(ct, pack, sources)
        if why:
            problems.append({"where": f"cards.{cid}.cause_time", "ref": None, "reason": why})
        if ct is not None and basis == "unexplained":
            problems.append({"where": f"cards.{cid}.cause_time", "ref": None,
                             "reason": "an unexplained card has no cause to time; drop cause_time"})
        card["cause_fit"] = (cause_mod.fit(cause, pc.get("timing"), pack)
                             if basis == "reported" or (basis == "inferred" and ct is not None) else None)
        cards.append(card)

    for f in ("headline", "summary"):
        if not draft.get(f):
            problems.append({"where": f, "ref": None, "reason": "empty"})
    return Rendered(date=pack.get("date"), fields=fields, cards=cards, sources=sources, problems=problems,
                    pack_hash=pack_hash)
