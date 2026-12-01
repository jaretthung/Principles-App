"""brief-draft/5's sourced data on the day's events: a consensus, a company's guidance, the FOMC's tone.

The writer may give each explainer a consensus (macro releases), guidance (company results) or a tone (FOMC),
each citing a source. Code uses one only once it is checked here; a refused one is dropped with its reason
(a warning, not a withheld brief), and the explainer keeps code's own basis. A consensus is accepted only when:
- its source exists, and the quote is a verbatim substring (whitespace normalised) of a passage the research
  cited from that source's own URL;
- the quote holds a number equal to `value` once scaled ("180,000", "180k" and "180 thousand" are all 180 in
  thousands), with the sign the source gives it;
- its units are the headline's, and the release has an actual (its first print was read).
"""

from __future__ import annotations

import math
import re

from .schema import QUOTE_WORDS
from .validate import passages_for

SCALE = {"thousands": 1e3, "thousands, annual rate": 1e3}           # a headline's units -> units of one
_NUM = re.compile(r"(?<![\w.])([-−–]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|percent\b|k\b|thousand\b|million\b|mn\b|m\b)?",
                  re.IGNORECASE)
_MULT = {"k": 1e3, "thousand": 1e3, "million": 1e6, "mn": 1e6, "m": 1e6}
_DOWN = re.compile(r"\b(fall|fell|falling|decline|declined|declining|drop|dropped|decrease|decreased|contract|"
                   r"contracted|contraction|negative|minus|loss|lost|shed|cut)\b", re.IGNORECASE)


def _ws(s: str) -> str:
    return " ".join(str(s).split())


def numbers(quote: str) -> list[tuple[float, bool]]:
    """(value in units of one, explicitly signed negative) for each number in the quote."""
    out = []
    for m in _NUM.finditer(quote):
        sign, whole, frac, unit = m.groups()
        x = float(whole.replace(",", "") + (frac or ""))
        x *= _MULT.get((unit or "").lower(), 1.0)
        out.append((x, bool(sign)))
    return out


def number_matches(quote: str, value: float, units: str) -> bool:
    """The quote holds `value` (in the headline's units) once scaled, with the source's sign."""
    want = float(value) * SCALE.get(units, 1.0)
    for x, neg in numbers(quote):
        if not math.isclose(x, abs(want), rel_tol=1e-9, abs_tol=1e-9):
            continue
        if neg and want >= 0:
            continue
        if want < 0 and not neg and not _DOWN.search(quote):
            continue
        return True
    return False


def _item(pack: dict, eid: str) -> dict | None:
    return next((i for i in (pack.get("event_explainers") or {}).get("items") or [] if i.get("id") == eid), None)


def _has_actual(item: dict) -> bool:
    out = item.get("outcome") or {}
    head = out.get("headline")
    return any(r.get("series") == head and r.get("first_print") is not None for r in out.get("rows") or [])


def _source_ok(n, sources: list) -> str | None:
    if not isinstance(n, int) or not 1 <= n <= len(sources):
        return f"source {n} is not in the brief's sources"
    return None


def check(draft: dict, pack: dict, passages: list | None) -> tuple[dict[str, dict], list[dict]]:
    """({explainer id: {consensus?, guidance?, fomc_tone?} accepted}, [refusals {where, rule, detail}])."""
    sources = draft.get("sources") or []
    accepted: dict[str, dict] = {}
    refused: list[dict] = []

    def no(eid, key, why):
        refused.append({"where": f"explainers.{eid}.{key}", "rule": f"{key}_refused", "detail": why})

    for e in draft.get("explainers") or []:
        if not isinstance(e, dict):
            continue
        eid = e.get("event")
        item = _item(pack, eid)
        if item is None:
            continue
        kind = item.get("kind")
        got: dict = {}
        c = e.get("consensus")
        if isinstance(c, dict):
            src = c.get("source")
            units = (item.get("expectations") or {}).get("units")
            quote = _ws(c.get("quote") or "")
            why = (("a consensus is for a macro release only" if kind != "release" else None)
                   or _source_ok(src, sources)
                   or ("the release has no actual read by code" if not _has_actual(item) else None)
                   or (f"units {c.get('units')!r} are not the headline's ({units!r})" if c.get("units") != units else None)
                   or (f"the quote is longer than {QUOTE_WORDS} words" if len(quote.split()) > QUOTE_WORDS else None))
            if why is None:
                url = sources[src - 1].get("url") if isinstance(sources[src - 1], dict) else None
                own = [_ws(p) for p in passages_for(passages or [], url)]
                if passages is None:
                    why = "no cited passages to check the quote against"
                elif not quote or not any(quote in p for p in own):
                    why = f"the quote is not word for word in a passage cited from source {src}'s page"
                elif not isinstance(c.get("value"), int | float) or not number_matches(quote, c["value"], units):
                    why = f"the quote does not hold the value {c.get('value')!r} ({units})"
            if why:
                no(eid, "consensus", why)
            else:
                got["consensus"] = {k: c[k] for k in ("value", "units", "source", "quote")}
        for key, k_ok in (("guidance", "earnings"), ("fomc_tone", "fomc")):
            g = e.get(key)
            if not isinstance(g, dict):
                continue
            why = (f"{key} is for {'company results' if k_ok == 'earnings' else 'the FOMC'} only" if kind != k_ok
                   else _source_ok(g.get("source"), sources))
            if why:
                no(eid, key, why)
            else:
                got[key] = {"direction": g.get("direction"), "source": g.get("source")}
        if got:
            accepted[eid] = got
    return accepted, refused
