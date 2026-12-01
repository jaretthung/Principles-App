"""brief-draft/5's sourced data on the day's events: a consensus, a company's guidance, the FOMC's tone.

The writer may give each explainer a consensus (macro releases), guidance (company results) or a tone (FOMC),
each citing a source with a quote. Code uses one only once it is checked here; a refused one is dropped with its
reason (a warning, not a withheld brief; the reason never repeats the refused value), and the explainer keeps
code's own basis. Each needs the same evidence: its source exists, and the quote (at most QUOTE_WORDS words) is
a verbatim substring (whitespace normalised) of a passage the research cited from that source's own URL. Then:
- a consensus: the quote holds a number equal to `value` once scaled ("180,000", "180k" and "180 thousand" are
  all 180 in thousands), with the sign the source gives it; its units are the headline's, and the release has an
  actual (its first print was read);
- guidance: the quote states it (GUIDANCE_CLAIM: raised, lowered, maintained, withdrawn or not given, about the
  outlook), not negated;
- an FOMC tone: the quote holds the tone (TONE_CLAIM: hawkish, dovish, or as expected), not negated.
The stored render keeps only what was accepted (recompute): a refused value is in no field the page reads.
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


_OUTLOOK = r"(?:guidance|outlook|forecasts?|projections?|targets?|full[- ]year|annual|expects?|sees)"
GUIDANCE_CLAIM = {
    "raised": r"\b(?:rais(?:e|es|ed|ing)|lift(?:s|ed|ing)?|boost(?:s|ed|ing)?|increas(?:e|es|ed|ing)|"
              r"hik(?:e|es|ed|ing)|upgrad(?:e|es|ed|ing))\b",
    "lowered": r"\b(?:lower(?:s|ed|ing)?|cut(?:s|ting)?|reduc(?:e|es|ed|ing)|trim(?:s|med|ming)?|"
               r"slash(?:es|ed|ing)?|downgrad(?:e|es|ed|ing))\b",
    "maintained": r"\b(?:maintain(?:s|ed|ing)?|reaffirm(?:s|ed|ing)?|reiterat(?:e|es|ed|ing)|affirm(?:s|ed|ing)?|"
                  r"unchanged|kept|keeps|stood by|stands by)\b",
    "withdrawn": r"\b(?:withdr(?:aw|aws|ew|awn)|suspend(?:s|ed|ing)?|pull(?:s|ed)|scrap(?:s|ped)?)\b",
    "not_given": r"\b(?:did not|didn't|does not|doesn't|declined to|no longer)\b[^.]{0,40}\b(?:give|gives|provide|"
                 r"provides|issue|issues|offer|offers|guidance|outlook|forecast)\b|\bno (?:formal |annual )?"
                 r"(?:guidance|outlook|forecast)\b",
}
TONE_CLAIM = {
    "hawkish": r"\bhawkish(?:ly)?\b",
    "dovish": r"\bdovish(?:ly)?\b",
    "as_expected": r"\b(?:as (?:widely |had been |was |markets |investors )?(?:expected|anticipated)|"
                   r"in line with (?:market |investor |economists' )?expectations|widely (?:expected|anticipated))\b",
}
_NEGATED = re.compile(r"\b(?:not|n't|never|no|neither|nor|less|without|hardly)\b[\w' ,]{0,25}$", re.IGNORECASE)


def _claim(quote: str, pattern: str, negations: bool = True) -> bool:
    """The quote states the claim: a match of `pattern` not negated in the few words before it."""
    for m in re.finditer(pattern, quote, re.IGNORECASE):
        if not negations or not _NEGATED.search(quote[:m.start()]):
            return True
    return False


def _quote_why(d: dict, sources: list, passages: list | None) -> tuple[str | None, str]:
    """(why refused or None, the quote): the source exists and the quote is word for word in a passage cited
    from that source's own page."""
    src = d.get("source")
    quote = _ws(d.get("quote") or "")
    why = (_source_ok(src, sources)
           or (f"the quote is longer than {QUOTE_WORDS} words" if len(quote.split()) > QUOTE_WORDS else None))
    if why is None:
        url = sources[src - 1].get("url") if isinstance(sources[src - 1], dict) else None
        own = [_ws(p) for p in passages_for(passages or [], url)]
        if passages is None:
            why = "no cited passages to check the quote against"
        elif not quote or not any(quote in p for p in own):
            why = f"the quote is not word for word in a passage cited from source {src}'s page"
    return why, quote


def check(draft: dict, pack: dict, passages: list | None) -> tuple[dict[str, dict], list[dict]]:
    """({explainer id: {consensus?, guidance?, fomc_tone?} accepted}, [refusals {where, rule, detail}]). A refusal's
    detail names the rule that failed, never the refused value."""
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
            units = (item.get("expectations") or {}).get("units")
            why = (("a consensus is for a macro release only" if kind != "release" else None)
                   or ("the release has no actual read by code" if not _has_actual(item) else None)
                   or (f"the units given are not the headline's ({units!r})" if c.get("units") != units else None))
            quote = ""
            if why is None:
                why, quote = _quote_why(c, sources, passages)
            if why is None and (not isinstance(c.get("value"), int | float) or not number_matches(quote, c["value"], units)):
                why = f"the quote does not hold the value given ({units})"
            if why:
                no(eid, "consensus", why)
            else:
                got["consensus"] = {k: c[k] for k in ("value", "units", "source", "quote")}
        for key, k_ok, claims in (("guidance", "earnings", GUIDANCE_CLAIM), ("fomc_tone", "fomc", TONE_CLAIM)):
            g = e.get(key)
            if not isinstance(g, dict):
                continue
            direction = g.get("direction")
            why = (f"{key} is for {'company results' if k_ok == 'earnings' else 'the FOMC'} only" if kind != k_ok
                   else f"the {key.replace('_', ' ')} given is not one of {sorted(claims)}" if direction not in claims
                   else None)
            quote = ""
            if why is None:
                why, quote = _quote_why(g, sources, passages)
            if why is None:
                said = _claim(quote, claims[direction], negations=direction != "not_given")
                if key == "guidance" and direction != "not_given":
                    said = said and bool(re.search(rf"\b{_OUTLOOK}\b", quote, re.IGNORECASE))
                if not said:
                    why = (f"the quote does not state the {key.replace('_', ' ')} given"
                           + (" (about the outlook, not negated)" if key == "guidance" else " (not negated)"))
            if why:
                no(eid, key, why)
            else:
                got[key] = {"direction": direction, "source": g.get("source"), "quote": quote}
        if got:
            accepted[eid] = got
    return accepted, refused


# Stage 2 rules 3 to 5: expectation, guidance and tone words in an explainer's text. An expectation is any
# claim about what was looked for beforehand: the forecasters (economists, analysts, a survey or poll of them),
# what they expected, forecast, estimated, projected, predicted, anticipated, looked or called for, and a
# surprise. Wide on purpose (the reviewer, 2026-12-01): a missed claim reaches the page, a false one costs a
# rewrite.
_EXP = (r"expect(?:s|ed|ing|ations?)?|consensus|forecast(?:s|ed|ers|ing)?|estimates|than estimated|"
        r"anticipat(?:ed|ing|ion|ions)|predict(?:s|ed|ing|ions?)?|project(?:ed|ing|ions?)|"
        r"surpris(?:e|es|ed|ing)|looked for|called for|economists?|analysts?|forecasters|polled|surveyed|"
        r"(?:survey|poll)s? of|than priced")
EXPECT = re.compile(rf"\b({_EXP}|estimate|beats?|missed|misses)\b", re.IGNORECASE)
_EARN_ONLY = re.compile(r"\b(beats?|missed|misses)\b", re.IGNORECASE)
_BEAT, _MISS = re.compile(r"\bbeats?\b", re.IGNORECASE), re.compile(r"\b(missed|misses)\b", re.IGNORECASE)
_UP, _DOWN_W = ("higher|more|above|stronger|hotter|faster|bigger|larger|greater|firmer",
                "lower|less|below|weaker|cooler|slower|smaller|softer")
_GENERIC = tuple(re.compile(rf"\b(?:{w}) than\b[^.]{{0,60}}?\b(?:{_EXP})\b|\b{edge}\b[^.]{{0,60}}?\b(?:{_EXP})\b|"
                            rf"\bto the {side}\b|\b{side} surprise\b", re.IGNORECASE)
                 for w, edge, side in ((_UP, "above", "upside"), (_DOWN_W, "below", "downside")))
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
    a words-only step, with no instrument, is left out); otherwise the pack's own (steps null). An accepted
    guidance or tone is attached with its quote. The writer's raw consensus, guidance and tone are removed from
    each explainer, so a refused one is stored nowhere in the render. Returns `rendered` with `code` on each
    explainer."""
    from ..explainers import CAVEAT, FLAT_SWINGS, guard_settings, verdict
    from ..explainers import text as glossary
    from .render import EXPLAINER_DATA

    out = []
    for ex in rendered.get("explainers") or []:
        ex = dict(ex)   # a new row: the Rendered the dict came from keeps its own
        item = _item(pack, ex["event"]) or {}
        # The writer's raw consensus, guidance and tone leave the render: only what the validator accepted stays,
        # under `code`, numbered as the render numbers its sources (render._renumber rewrote the raw ones).
        raw = {k: ex.pop(k, None) for k in EXPLAINER_DATA}
        got = {}
        for k, acc in ((sourced or {}).get(ex["event"]) or {}).items():
            r = raw.get(k)
            if k in EXPLAINER_DATA and isinstance(r, dict) and isinstance(acc, dict):
                got[k] = {**acc, "source": r.get("source")}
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
        out.append(ex)
    if "explainers" in rendered:
        rendered["explainers"] = out
    return rendered
