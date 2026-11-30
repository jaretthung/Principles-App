"""Check a draft brief before anyone reads it.

Code renders every number, so a number can only be wrong if the writer typed
it, pointed at the wrong field, or put a wrong word beside a right one. The
validator looks for exactly those, on the rendered brief:

Errors (the brief is rejected):
- anything the renderer could not do (unknown field, missing card, bad basis ...);
- a number typed in prose, as digits or as number words with a unit, outside
  a reference and outside names (numbers.py). Dates count: a date in prose is
  a reference ({{pack...|date}}, or {{source:N.published}}). Each rejected
  span carries a kind (pack_number, external_figure, date, time, other), counted in
  `rejected_spans` for the evaluation harness;
- a direction word ("fell", "rose", "up" ...) just before a number whose sign
  says the opposite;
- a card's text referencing another card (`card:<other id>`, or `pack.cards`):
  each card speaks only about itself (rule cross_card);
- in the headline, summary and watch-next, a card's number whose nearest name
  in the same sentence is not that card's (rule unpaired_value). The nearest
  name is the closest card name before the number, or, if there is none, the
  first after it; a name is a card's `.display` reference (or its pair
  members' or driver's) or a card's display or ticker typed by hand. In a card's
  own text a sentence with no name speaks about the card itself;
- an explanation marked "reported" that cites no source;
- a reported cause whose cause_time comes after today's close, or after most
  of the move (cause_fit too_late or after_close; brief/cause.py).

Warnings (shown to the owner, the brief can still publish):
- "record", "ever", "unprecedented" in a card whose lead is not the most
  extreme value on record (n_as_extreme 0);
- a card's text citing its split or similar-trigger evidence when that
  evidence is context for the flag, not an explanation of it;
- alarm words on a day the verdict calls quiet;
- a source listed but never cited;
- a cause whose timing is unclear, unchecked or stale (and an inferred cause
  that is too late), so the reading view can say the timing was not confirmed.
"""

from __future__ import annotations

import re
from typing import Any

from .numbers import pack_names, pack_values, typed_spans
from .refs import REF, RefError, parse
from .render import CARD_FIELDS, FIELDS, Rendered, render

UP = {"rose", "rise", "rises", "rising", "gained", "gains", "gain", "climbed", "climb", "jumped", "jump", "rallied",
      "surged", "soared", "advanced", "up", "higher", "increased", "added", "above"}
DOWN = {"fell", "fall", "falls", "falling", "lost", "loses", "dropped", "drop", "slid", "sank", "slumped", "tumbled",
        "plunged", "declined", "down", "lower", "decreased", "shed", "below"}
_WORD = re.compile(r"[A-Za-z']+")
RECORD = re.compile(r"\b(record|ever|unprecedented|never before|all-time|highest on record|lowest on record)\b", re.I)
ALARM = re.compile(r"\b(unusual|extraordinary|historic|shock|crash|panic|turmoil|chaos)\b", re.I)
SIGNED_FORMATS = {"pct", "pct1", "abs_pct", "abs_pct1", "bp", "abs_bp", "num1", "num2", "abs_num1", "abs_int"}
NEAR_WORDS = 4  # how far before a number a direction word counts as describing it
SPAN_KINDS = ("pack_number", "external_figure", "date", "time", "other")
_BREAK = re.compile(r"[.,;:!?\u2014]|\b(?:while|but|whereas|and|as|though|although)\b", re.I)


# References that name a card's instrument rather than give one of its values.
NAME_PATHS = {"display", "lead.detail.a", "lead.detail.b", "lead.detail.driver"}
_SENT_END = re.compile(r"(?<!\b[A-Z])[.!?](?=\s|$)")   # not the dots of "U.S."


def _card_names(pack: dict) -> dict[str, set[str]]:
    """Each name a reader could take for a card (display, ticker, pair members) -> the ids of the cards it names."""
    owners: dict[str, set[str]] = {}
    for c in pack.get("cards", []):
        det = (c.get("lead") or {}).get("detail") or {}
        for n in (c.get("display"), c.get("ticker"), det.get("a"), det.get("b"), det.get("driver")):
            if isinstance(n, str) and n:
                owners.setdefault(n, set()).add(c["id"])
    return owners


def _card_of(seg: dict, pack_ids: list[str]) -> tuple[str | None, str] | None:
    """(card id, path) for a reference into a card; the id is None when a pack.cards selector does not say."""
    if "ref" not in seg or "error" in seg:
        return None
    try:
        ref = parse(seg["ref"])
    except RefError:
        return None
    if ref.scope == "card":
        return ref.card_id, ref.path
    if ref.scope == "pack" and re.match(r"cards(\[|\.|$)", ref.path):
        m = re.match(r"cards\[(?:id=([^\]]+)|(\d+))\]\.?(.*)", ref.path)
        if not m:
            return None, ref.path
        cid = m[1] if m[1] else (pack_ids[int(m[2])] if int(m[2]) < len(pack_ids) else None)
        return cid, m[3]
    return None


def _cross_card(segs: list[dict], own: str, pack_ids: list[str]) -> list[str]:
    out = []
    for s in segs:
        c = _card_of(s, pack_ids)
        if c is None:
            continue
        cid, _ = c
        if s["ref"].replace(" ", "").startswith("{{pack.cards"):
            out.append(f"{s['ref']}: reference a card as card:<id>, and only this card ({own})")
        elif cid != own:
            out.append(f"{s['ref']} is card {cid}'s; a card's text speaks only about its own card ({own})")
    return out


def _unpaired(segs: list[dict], owners: dict[str, set[str]], pack_ids: list[str], own: str | None) -> list[str]:
    """A card's number whose nearest name in its sentence belongs to another card (or, outside a card, to none)."""
    typed = sorted((n for n in owners if len(n) > 1), key=len, reverse=True)
    name_re = re.compile(r"(?<![A-Za-z0-9])(?:" + "|".join(map(re.escape, typed)) + r")(?![A-Za-z0-9])") if typed else None
    sentences: list[list[tuple[str, Any]]] = [[]]   # per sentence: ("name", ids) and ("value", (id, seg))
    for s in segs:
        c = _card_of(s, pack_ids)
        if c is not None:
            cid, path = c
            if path in NAME_PATHS:
                sentences[-1].append(("name", owners.get(s["text"], set()) | {cid}))
            elif isinstance(s.get("value"), (int, float)) and not isinstance(s.get("value"), bool):
                sentences[-1].append(("value", (cid, s)))
            continue
        if "ref" in s:
            continue
        for i, piece in enumerate(_SENT_END.split(s["text"])):
            if i:
                sentences.append([])
            for m in (name_re.finditer(piece) if name_re else ()):
                sentences[-1].append(("name", owners[m.group(0)]))
    out = []
    for sent in sentences:
        for i, (kind, x) in enumerate(sent):
            if kind != "value":
                continue
            cid, seg = x
            near = next((n for k, n in reversed(sent[:i]) if k == "name"), None)
            if near is None:
                near = next((n for k, n in sent[i + 1:] if k == "name"), None)
            if near is None and own is not None:
                near = {own}
            if near is None or cid not in near:
                said = "no card's name" if near is None else "the name of " + ", ".join(sorted(near))
                out.append(f"{seg['ref']} ({seg['text']}) is card {cid}'s, but the nearest name in its sentence "
                           f"is {said}; put {{{{card:{cid}.display}}}} beside it")
    return out


def _sign_problems(segs: list[dict]) -> list[str]:
    """A direction word in the few words before a number that disagrees with the number's sign."""
    out = []
    before: list[str] = []
    for s in segs:
        if "path" in s and s.get("format") in SIGNED_FORMATS and isinstance(s.get("value"), (int, float)):
            v = s["value"]
            for w in reversed(before[-NEAR_WORDS:]):
                lw = w.lower()
                if lw in UP or lw in DOWN:
                    if (lw in UP and v < 0) or (lw in DOWN and v > 0):
                        out.append(f"“{w}” before {s['ref']} ({s['text']}), whose value is "
                                   f"{'negative' if v < 0 else 'positive'}")
                    break
            before = []
        else:
            # A new clause starts after punctuation or a contrast word; words before it describe something else.
            clause = _BREAK.split(s["text"])
            words = _WORD.findall(clause[-1])
            before = (before + words if len(clause) == 1 else words)[-NEAR_WORDS:]
    return out


def validate(draft: dict, pack: dict, rendered: Rendered | None = None) -> dict[str, Any]:
    r = rendered or render(draft, pack)
    errors = [{"where": p["where"], "rule": "render", "detail": p["reason"] + (f" ({p['ref']})" if p.get("ref") else "")}
              for p in r.problems]
    warnings: list[dict] = []
    names, values = pack_names(pack), pack_values(pack)
    spans = {k: 0 for k in SPAN_KINDS}
    cards = {c["id"]: c for c in pack.get("cards", [])}
    drafted = {c.get("id"): c for c in draft.get("cards") or []}

    texts: list[tuple[str, str, list[dict]]] = [(f, draft.get(f) or "", r.fields[f]) for f in FIELDS]
    for rc in r.cards:
        for f in CARD_FIELDS:
            texts.append((f"cards.{rc['id']}.{f}", drafted.get(rc["id"], {}).get(f) or "", rc[f]))

    owners, pack_ids = _card_names(pack), list(cards)
    cited: set[int] = set()
    for where, raw, segs in texts:
        own = where.split(".")[1] if where.startswith("cards.") else None
        crossed = _cross_card(segs, own, pack_ids) if own else []
        for msg in crossed:
            errors.append({"where": where, "rule": "cross_card", "detail": msg})
        if not crossed:
            for msg in _unpaired(segs, owners, pack_ids, own):
                errors.append({"where": where, "rule": "unpaired_value", "detail": msg})
        for sp in typed_spans(raw, names, values):
            spans[sp["kind"]] += 1
            what = {"pack_number": "a pack value typed by hand; reference it",
                    "external_figure": "a figure not in the pack; describe it without the number, the source carries it",
                    "date": "a date; reference it with |date or |year",
                    "time": "a clock time; reference the card's timing with |time",
                    "other": "a typed number"}[sp["kind"]]
            errors.append({"where": where, "rule": "typed_number", "kind": sp["kind"],
                           "detail": f"“{sp['text']}”: {what}"})
        for msg in _sign_problems(segs):
            errors.append({"where": where, "rule": "direction", "detail": msg})
        cited.update(s["value"] for s in segs if s.get("format") == "source")

    for rc in r.cards:
        cid, pc = rc["id"], cards[rc["id"]]
        dc = drafted.get(cid, {})
        expl_sources = [s for s in rc["explanation"] if s.get("format") == "source"]
        if rc["basis"] == "reported" and not expl_sources:
            errors.append({"where": f"cards.{cid}.explanation", "rule": "basis",
                           "detail": "basis is 'reported' but the explanation cites no source"})
        fit = rc.get("cause_fit")
        if fit:
            msg = {"where": f"cards.{cid}.cause_time", "rule": "cause_time", "verdict": fit["verdict"],
                   "detail": fit["reason"]}
            if fit["verdict"] in ("too_late", "after_close") and rc["basis"] == "reported":
                errors.append({**msg, "detail": fit["reason"] + "; downgrade the basis to inferred or unexplained, "
                                                              "or cite the earlier cause"})
            elif fit["verdict"] != "fits":
                warnings.append(msg)
        if (pc.get("lead") or {}).get("n_as_extreme") != 0:
            for f in CARD_FIELDS:
                m = RECORD.search(REF.sub(" ", dc.get(f) or ""))
                if m:
                    warnings.append({"where": f"cards.{cid}.{f}", "rule": "record",
                                     "detail": f"“{m.group(0)}”, but the lead was as extreme on "
                                               f"{pc['lead'].get('n_as_extreme')} earlier days"})
        for key in ("split", "similar_trigger"):
            ev = pc.get(key) or {}
            if ev.get("relation") != "context":
                continue
            for f in CARD_FIELDS:
                if any(str(s.get("path", "")).startswith(f"card.{key}") and f"card:{cid}." in s.get("ref", "")
                       for s in rc[f]):
                    warnings.append({"where": f"cards.{cid}.{f}", "rule": "context_evidence",
                                     "detail": f"cites {key}, which describes today's move, not the flagged "
                                               f"measure ({pc.get('flag_measures')})"})

    if (pack.get("chance") or {}).get("verdict") == "quiet":
        for f in ("headline", "summary"):
            m = ALARM.search(REF.sub(" ", draft.get(f) or ""))
            if m:
                warnings.append({"where": f, "rule": "quiet_day",
                                 "detail": f"“{m.group(0)}” on a day the verdict calls quiet"})
    for i in range(1, len(r.sources) + 1):
        if i not in cited:
            warnings.append({"where": f"sources[{i}]", "rule": "uncited_source", "detail": "listed but never cited"})

    return {"ok": not errors, "errors": errors, "warnings": warnings,
            "rejected_spans": spans,
            "checked": {"fields": len(texts), "references": sum(1 for _, _, segs in texts for s in segs if "ref" in s),
                        "cards": len(r.cards)}}
