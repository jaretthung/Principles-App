"""Check a draft brief before anyone reads it.

Code renders every number, so a number can only be wrong if the writer typed
it, pointed at the wrong field, or put a wrong word beside a right one. The
validator looks for exactly those, on the rendered brief:

Errors (the brief is rejected):
- anything the renderer could not do (unknown field, missing card, bad basis ...);
- a digit typed in prose outside a reference, unless it is part of a name
  (S&P 500, Russell 2000, 10-year Treasury, the 200-day average, a ticker in
  the pack such as BTC-USD's peers with digits);
- a direction word ("fell", "rose", "up" ...) just before a number whose sign
  says the opposite;
- an explanation marked "reported" that cites no source.

Warnings (shown to the owner, the brief can still publish):
- "record", "ever", "unprecedented" in a card whose lead is not the most
  extreme value on record (n_as_extreme 0);
- a card's text citing its split or similar-trigger evidence when that
  evidence is context for the flag, not an explanation of it;
- alarm words on a day the verdict calls quiet;
- a source listed but never cited.
"""

from __future__ import annotations

import re
from typing import Any

from .refs import REF
from .render import CARD_FIELDS, FIELDS, Rendered, render

# Names that contain digits but are not data.
NAMES = [
    r"S&P\s?500", r"S&P\s?400", r"S&P\s?600", r"Russell\s?(1000|2000|3000)", r"Nasdaq[-\s]?100",
    r"\b(1|2|3|5|7|10|20|30)-year\b", r"\b(1|3|6)-month\b", r"\b200-day\b", r"\b50-day\b",
    r"\b10-K\b", r"\b10-Q\b", r"\b8-K\b", r"\b401\(k\)",
]
_NAMES = re.compile("|".join(f"(?:{n})" for n in NAMES), re.IGNORECASE)
_DIGIT = re.compile(r"\d")

UP = {"rose", "rise", "rises", "rising", "gained", "gains", "gain", "climbed", "climb", "jumped", "jump", "rallied",
      "surged", "soared", "advanced", "up", "higher", "increased", "added", "above"}
DOWN = {"fell", "fall", "falls", "falling", "lost", "loses", "dropped", "drop", "slid", "sank", "slumped", "tumbled",
        "plunged", "declined", "down", "lower", "decreased", "shed", "below"}
_WORD = re.compile(r"[A-Za-z']+")
RECORD = re.compile(r"\b(record|ever|unprecedented|never before|all-time|highest on record|lowest on record)\b", re.I)
ALARM = re.compile(r"\b(unusual|extraordinary|historic|shock|crash|panic|turmoil|chaos)\b", re.I)
SIGNED_FORMATS = {"pct", "pct1", "abs_pct", "abs_pct1", "bp", "abs_bp", "num1", "num2", "abs_num1", "abs_int"}
NEAR_WORDS = 4
_BREAK = re.compile(r"[.,;:!?\u2014]|\b(?:while|but|whereas|and|as|though|although)\b", re.I)  # how far before a number a direction word counts as describing it


def _pack_tickers(pack: dict) -> set[str]:
    out: set[str] = set()
    for c in pack.get("cards", []):
        out.update(str(m) for m in c.get("members", []))
        out.update(str(c.get("subject", "")).replace("|", ":").split(":"))
    for key in ("glance", "sector_table", "movers_by_rarity", "index_drivers"):
        out.update(str(r.get("ticker")) for r in pack.get(key) or [] if r.get("ticker"))
    out.update(pack.get("comovement", {}).get("tickers", []))
    return {t for t in out if t and _DIGIT.search(t)}


def _typed_digits(text: str, tickers: set[str]) -> list[str]:
    """Digits typed in prose: outside references, names and tickers."""
    plain = REF.sub(" ", text or "")
    plain = _NAMES.sub(" ", plain)
    for t in sorted(tickers, key=len, reverse=True):
        plain = re.sub(rf"(?<![A-Za-z0-9]){re.escape(t)}(?![A-Za-z0-9])", " ", plain)
    return re.findall(r"[^\s]*\d[^\s]*", plain)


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
    tickers = _pack_tickers(pack)
    cards = {c["id"]: c for c in pack.get("cards", [])}
    drafted = {c.get("id"): c for c in draft.get("cards") or []}

    texts: list[tuple[str, str, list[dict]]] = [(f, draft.get(f) or "", r.fields[f]) for f in FIELDS]
    for rc in r.cards:
        for f in CARD_FIELDS:
            texts.append((f"cards.{rc['id']}.{f}", drafted.get(rc["id"], {}).get(f) or "", rc[f]))

    cited: set[int] = set()
    for where, raw, segs in texts:
        for tok in _typed_digits(raw, tickers):
            errors.append({"where": where, "rule": "typed_number",
                           "detail": f"“{tok}” is typed; numbers must be references"})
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
            "checked": {"fields": len(texts), "references": sum(1 for _, _, segs in texts for s in segs if "ref" in s),
                        "cards": len(r.cards)}}
