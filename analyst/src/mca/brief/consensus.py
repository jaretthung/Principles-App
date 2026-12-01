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


# Stage 2 rules 3 to 5: expectation, guidance and tone words in an explainer's text.
EXPECT = re.compile(r"\b(expect(?:ed|ations?)|consensus|forecast(?:s|ers)?|estimates?|anticipated|"
                    r"than priced|beats?|missed|misses)\b", re.IGNORECASE)
_EARN_ONLY = re.compile(r"\b(beats?|missed|misses)\b", re.IGNORECASE)
_BEAT, _MISS = re.compile(r"\bbeats?\b", re.IGNORECASE), re.compile(r"\b(missed|misses)\b", re.IGNORECASE)
_GENERIC = (re.compile(r"\b(higher|more|above|stronger|hotter) than (expected|forecast|estimated)\b|\babove "
                       r"(expectations|consensus|forecasts?|estimates?)\b", re.IGNORECASE),
            re.compile(r"\b(lower|less|below|weaker|cooler) than (expected|forecast|estimated)\b|\bbelow "
                       r"(expectations|consensus|forecasts?|estimates?)\b", re.IGNORECASE))
GUIDANCE_WORDS = re.compile(r"\b(rais(?:ed|es|ing)|lift(?:ed|s)|lower(?:ed|s)|cut(?:s|ting)?|trim(?:med|s)|"
                            r"withdr(?:ew|awn))\b[^.]{0,40}\b(guidance|outlook|forecasts?)\b|\b(guidance|outlook)\b"
                            r"[^.]{0,20}\b(raised|lifted|lowered|cut|trimmed|withdrawn)\b", re.IGNORECASE)
TONE_WORDS = re.compile(r"\b(hawkish|dovish)\b", re.IGNORECASE)
_REFS = re.compile(r"\{\{[^}]*\}\}")


def _plain(e: dict) -> str:
    return " ".join(_REFS.sub(" ", e.get(f) or "") for f in ("what_happened", "why_it_mattered"))


def _key(item: dict) -> str:
    k = str(item.get("event_key") or "")
    return "EARNINGS" if k.startswith("EARNINGS:") else k


def reading(item: dict, value: float) -> int | None:
    """+1, -1 or 0: the release's first print against a validated consensus, in line within the explainer's
    in-line band (INLINE_SIZE typical surprises of its proxy) when the size of a typical surprise is known."""
    from ..explainers import INLINE_SIZE

    out = item.get("outcome") or {}
    act = next((r.get("first_print") for r in out.get("rows") or [] if r.get("series") == out.get("headline")), None)
    if act is None:
        return None
    exp = item.get("expectations") or {}
    s, z = exp.get("surprise"), exp.get("size")
    typical = abs(s / z) if isinstance(s, int | float) and isinstance(z, int | float) and z else None
    d = float(act) - float(value)
    band = INLINE_SIZE * typical if typical else 0.0
    return 0 if abs(d) <= band else (1 if d > 0 else -1)


def word_errors(draft: dict, pack: dict, sourced: dict[str, dict]) -> list[dict]:
    """Expectation words only beside a validated consensus (or code's provider estimate for company results),
    agreeing with code's direction; beat and missed for company results only; guidance and tone words only
    with a sourced guidance or tone. The naive proxy is never a consensus."""
    from ..explainers import text as glossary

    errors: list[dict] = []
    for e in draft.get("explainers") or []:
        if not isinstance(e, dict):
            continue
        eid = e.get("event")
        item = _item(pack, eid)
        if item is None:
            continue
        where, plain, kind, got = f"explainers.{eid}", _plain(e), item.get("kind"), sourced.get(eid) or {}

        def err(rule, detail):
            errors.append({"where": where, "rule": rule, "detail": detail})  # noqa: B023

        m = EXPECT.search(plain)
        if kind == "earnings":
            word = (item.get("direction") or {}).get("word")
            if m and (item.get("expectations") or {}).get("basis") != "provider_estimate":
                err("expectation_words", f"“{m.group(0)}” with no estimate stored for this report")
            elif (_BEAT.search(plain) and word != "beat") or (_MISS.search(plain) and word != "missed"):
                err("expectation_words", f"the words disagree with code's reading of the result ({word})")
        elif m:
            c = got.get("consensus")
            if kind == "fomc":
                if not got.get("fomc_tone"):
                    err("expectation_words", f"“{m.group(0)}” on the FOMC with no sourced tone")
            elif c is None:
                basis = (item.get("expectations") or {}).get("basis")
                err("expectation_words", f"“{m.group(0)}” with no validated consensus"
                    + (": the naive proxy is never a consensus" if basis == "proxy" else ""))
            else:
                if _EARN_ONLY.search(plain):
                    err("expectation_words", "“beat” and “missed” are for company results only")
                r = reading(item, c["value"])
                words = (glossary().get(_key(item)) or {}).get("words") or ["", ""]
                up = bool(_GENERIC[0].search(plain)) or (words[0] and words[0].lower() in plain.lower())
                down = bool(_GENERIC[1].search(plain)) or (words[1] and words[1].lower() in plain.lower())
                if (up and r != 1) or (down and r != -1):
                    err("expectation_words", f"the direction words disagree with code's reading against the "
                                             f"consensus ({ {1: 'above', -1: 'below', 0: 'in line'}.get(r, 'none') })")
        g = GUIDANCE_WORDS.search(plain)
        if g and not got.get("guidance"):
            err("guidance_words", f"“{g.group(0)}” with no sourced guidance")
        t = TONE_WORDS.search(plain)
        if t and not got.get("fomc_tone"):
            err("tone_words", f"“{t.group(0)}” with no sourced FOMC tone")
    return errors


def recompute(rendered: dict, pack: dict, sourced: dict[str, dict] | None) -> dict:
    """The page's values for each written explainer: against a validated consensus, code's direction and step
    verdicts again (the pack's moves, the same rules as explainers.py; each step keeps the pack step's fields, and
    a words-only step, with no instrument, is left out); otherwise the pack's own (steps null). A sourced
    guidance or tone is attached as written. Returns `rendered` with `code` on each explainer."""
    from ..explainers import CAVEAT, FLAT_SWINGS, guard_settings, verdict
    from ..explainers import text as glossary

    for ex in rendered.get("explainers") or []:
        item = _item(pack, ex["event"]) or {}
        got = (sourced or {}).get(ex["event"]) or {}
        code: dict = {"basis": (item.get("expectations") or {}).get("basis"), "direction": item.get("direction"),
                      "steps": None, "guidance": got.get("guidance"), "fomc_tone": got.get("fomc_tone")}
        c = got.get("consensus")
        r = reading(item, c["value"]) if c else None
        if c and r is not None and (item.get("direction") or {}).get("word") != "mixed":
            words = (glossary().get(_key(item)) or {}).get("words") or ["above", "below"]
            code["basis"] = "consensus"
            code["consensus"] = c
            code["direction"] = {"word": {1: "above", -1: "below", 0: "inline"}[r],
                                 "label": {1: words[0], -1: words[1], 0: "in line with expectations"}[r]}
            G, g = guard_settings(), item.get("guard")
            size = None
            exp = item.get("expectations") or {}
            if isinstance(exp.get("surprise"), int | float) and exp.get("size"):
                typical = abs(exp["surprise"] / exp["size"])
                act = next((x.get("first_print") for x in (item.get("outcome") or {}).get("rows") or []
                            if x.get("series") == (item.get("outcome") or {}).get("headline")), None)
                size = (float(act) - float(c["value"])) / typical if act is not None and typical else None
            fired = g is not None and (size is None or abs(size) < G["surprise_size"])
            steps = []
            for st in (item.get("chain") or {}).get("steps") or []:
                if not st.get("instrument"):
                    continue
                sign, obs = int(st.get("sign") or 0), st.get("observed") or {}
                if sign == 0:
                    v, why = "not_judged", "no fixed direction"
                elif r == 0:
                    v, why = "not_judged", "in line: no move expected either way"
                else:
                    v, why = verdict(sign * r, obs.get("swings"))
                    if fired and v in ("fits", "against", "flat"):
                        v, why = "not_judged", G["fired"]
                # The pack's step as it is (text, instrument_name, kind, sign, observed), judged again.
                steps.append({**st, "expected": None if sign == 0 or r == 0 else ("up" if sign * r > 0 else "down"),
                              "verdict": v, "verdict_reason": why})
            code["steps"] = steps
            code["flat_swings"] = FLAT_SWINGS
            if g is not None:
                code["guard"] = {**g, "fired": fired, "measure": "consensus_surprise_size", "value": size,
                                 "text": G["fired"] if fired else f"{G['held']}; {CAVEAT}"}
        ex["code"] = code
    return rendered
