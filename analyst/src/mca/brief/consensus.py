"""brief-draft/5's sourced data on the day's events: a consensus, a company's guidance, the FOMC's tone.

The writer may give each explainer a consensus (macro releases), guidance (company results) or a tone (FOMC),
each citing a source with a quote. Code uses one only once it is checked here; a refused one is dropped with its
reason (a warning, not a withheld brief; the reason never repeats the refused value), and the explainer keeps
code's own basis. Each needs the same evidence: its source exists, and the quote (at most QUOTE_WORDS words) is
a verbatim substring (whitespace normalised) of a passage the research cited from that source's own URL. Then:
- a consensus: the quote holds a number equal to `value` once scaled ("180,000", "180k" and "180 thousand" are
  all 180 in thousands), with the sign the source gives it; its units are the headline's, and the release has an
  actual (its first print was read);
- guidance: the quote is one or more whole sentences of the passage and states it (GUIDANCE_CLAIM: raised,
  lowered, maintained, withdrawn or not given, the verb acting on the outlook), not negated or hedged, and no
  other direction;
- an FOMC tone: the quote is one or more whole sentences and holds the tone (TONE_CLAIM: hawkish, dovish, or as
  expected), not negated or hedged, and no other tone.
These are a cheap first gate: what passes is checked again by an independent reader (verify.py), which can only
remove. The stored render keeps only what was accepted (recompute): a refused value is in no field the page reads.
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
                  r"unchanged|stood by|stands by|"
                  # kept names what it kept: "kept its outlook", not "kept investors guessing"
                  r"(?:kept|keeps)(?=\s+(?:(?:its|the|their|a)\s+)?(?:[\w-]+\s+){0,2}?"
                  r"(?:guidance|outlook|forecasts?|targets?|projections?)\b))\b",
    "withdrawn": r"\b(?:withdr(?:aw|aws|ew|awn)|suspend(?:s|ed|ing)?|pull(?:s|ed)|scrap(?:s|ped)?)\b",
    # Saying it gave none ("did not give guidance"), never a verb other than giving ("did not raise its outlook").
    "not_given": r"\b(?:did not|didn't|does not|doesn't|declined to|no longer)\s+(?:give|gives|provide|provides|"
                 r"issue|issues|offer|offers|update|updates)\b[^.]{0,30}\b(?:guidance|outlook|forecasts?)\b|"
                 r"\bno (?:formal |annual |full[- ]year )?(?:guidance|outlook|forecast)\b",
}
TONE_CLAIM = {
    "hawkish": r"\bhawkish(?:ly)?\b",
    "dovish": r"\bdovish(?:ly)?\b",
    "as_expected": r"\b(?:as (?:widely |had been |was |markets |investors )?(?:expected|anticipated)|"
                   r"in line with (?:market |investor |economists' )?expectations|widely (?:expected|anticipated))\b",
}
# A claim word does not state the claim when a negation or a hedge comes in the few words before it ("not",
# "didn't", "failed to", "anything but", "far from", "contrary to"), or when it sits in what someone hoped, feared,
# expected or bet would happen, or in a condition ("would", "if"). n't is matched without a leading \b: "didn't"
# has no word boundary before the n.
_NEG_CUES = (r"(?:\b(?:not|never|no|neither|nor|less|without|hardly|barely|fail(?:ed|s)? to|declin(?:ed|es) to|"
             r"refus(?:ed|es) to|anything but|far from|contrary to|rather than|instead of|short of)\b|n't\b)")
_NEGATED = re.compile(rf"{_NEG_CUES}[\w'’ ,-]{{0,25}}$", re.IGNORECASE)
_HEDGED = re.compile(r"\b(?:hop(?:e|es|ed|ing)|fear(?:s|ed|ing)?|expect(?:s|ed|ing)?|anticipat(?:e|es|ed|ing)|"
                     r"predict(?:s|ed|ing)?|worr(?:y|ies|ied)|want(?:s|ed)?|wish(?:es|ed)?|bet(?:s|ting)?|"
                     r"brac(?:e|es|ed|ing)|look(?:s|ed|ing)? for|call(?:s|ed|ing)? for|would|could|might|if|"
                     r"whether|unless)\b[^.;!?]{0,40}$", re.IGNORECASE)
# Guidance: the claim verb acts on the outlook, in one clause ("raised its outlook", "guidance was cut"); not
# "analysts lowered estimates after it raised its outlook" for a lowered outlook.
# A quote that asks, hedges or reports a denial does not state a guidance or a tone, whatever verb it holds (the
# reviewer, 2026-12-01): a question, likely, may, plans, should, would have, denied, untrue, nobody, few, pushed back,
# rejected the view or idea, kept guessing. "may" is the verb only (lower case), never the month.
_UNSURE = re.compile(r"\?|\b(?:likely|plans?|should|would have|denied|denies|untrue|nobody|few|pushed back|"
                     r"rejected (?:the|that) (?:view|idea|notion)|guessing)\b", re.IGNORECASE)
_MAY = re.compile(r"\bmay\b")
_CLAUSE = re.compile(r"[.;:!?]|\b(?:after|before|while|when|as|but|and|which|that|because|though|although|since|"
                     r"whereas|despite)\b", re.IGNORECASE)


def _about_outlook(quote: str, m: re.Match) -> bool:
    after = re.search(rf"\b{_OUTLOOK}\b", quote[m.end():m.end() + 40], re.IGNORECASE)
    if after and not _CLAUSE.search(quote[m.end():m.end() + after.start()]):
        return True
    before = quote[max(0, m.start() - 30):m.start()]
    last = None
    for last in re.finditer(rf"\b{_OUTLOOK}\b", before, re.IGNORECASE):
        pass
    return last is not None and not _CLAUSE.search(before[last.end():])


def _said(quote: str, claims: dict, direction: str, key: str) -> bool:
    """The quote states `direction`: a match of its pattern with no negation or hedge in the few words before it
    (guidance: acting on the outlook). "not_given" is itself a negation, so it is matched as written."""
    pattern = claims[direction]
    if direction == "not_given":
        return bool(re.search(pattern, quote, re.IGNORECASE))
    for m in re.finditer(pattern, quote, re.IGNORECASE):
        before = quote[:m.start()]
        if _NEGATED.search(before) or _HEDGED.search(before):
            continue
        if key == "guidance" and not _about_outlook(quote, m):
            continue
        return True
    return False


# Whole sentences: a passage splits after . ! or ? (and any closing quote or bracket) that is followed by a space
# and a capital, a digit or an opening quote, unless the word before is a known abbreviation or an initial.
_ABBR = {"u.s", "u.k", "u.n", "e.u", "inc", "corp", "co", "ltd", "plc", "llc", "jan", "feb", "mar", "apr", "jun", "jul",
         "aug", "sep", "sept", "oct", "nov", "dec", "mr", "mrs", "ms", "dr", "st", "no", "vs", "e.g", "i.e", "a.m",
         "p.m", "approx", "est", "gov", "sen", "rep", "fig"}
_END = re.compile(r"[.!?][\"”’')\]]*(?=\s+[\"“‘'(\[]?[A-Z0-9])")


def sentence_bounds(passage: str) -> tuple[set[int], set[int]]:
    """(starts, ends) of the sentences in `passage` (whitespace normalised). The passage's own start and end count:
    a cited passage can begin or end inside a sentence, and nothing outside it is known. An end is taken both
    after and before its stop, so a quote may leave the final full stop off."""
    starts, ends = {0}, {len(passage)}
    stop = re.search(r"[.!?][\"”’')\]]*$", passage)
    if stop:
        ends.add(stop.start())
    for m in _END.finditer(passage):
        word = re.search(r"([\w.]+)$", passage[:m.start()])
        w = (word.group(1) if word else "").lower().rstrip(".")
        if w in _ABBR or re.fullmatch(r"[a-z]", w):
            continue
        ends.update((m.start(), m.end()))
        nxt = m.end()
        while nxt < len(passage) and passage[nxt] == " ":
            nxt += 1
        starts.add(nxt)
    return starts, ends


def whole_sentences(quote: str, passage: str) -> str | None:
    """The quote when it is one or more whole sentences of `passage` (both whitespace normalised), else None."""
    if not quote:
        return None
    starts, ends = sentence_bounds(passage)
    i = passage.find(quote)
    while i >= 0:
        if i in starts and i + len(quote) in ends:
            return quote
        i = passage.find(quote, i + 1)
    return None


def around(quote: str, passages: list[str]) -> dict | None:
    """{before, sentences, after}: the whole sentence(s) holding `quote` in the first passage that has it, with one
    sentence before and one after from the same passage as context ("" at the passage's edge), so a reversal in
    the next sentence ("It did not happen.") is seen with the claim."""
    for p in passages:
        i = p.find(quote) if quote else -1
        if i < 0:
            continue
        starts, ends = sentence_bounds(p)
        a = max(s for s in starts if s <= i)
        b = min((e for e in ends if e >= i + len(quote)), default=len(p))
        stop = re.match(r"[.!?][\"”’')\]]*", p[b:])
        b += stop.end() if stop else 0
        prev = max((s for s in starts if s < a), default=None)
        nxt = min((s for s in starts if s > b), default=None)
        after_end = min((e for e in ends if nxt is not None and e > nxt), default=len(p))
        stop = re.match(r"[.!?][\"”’')\]]*", p[after_end:])
        after_end += stop.end() if stop else 0
        return {"before": p[prev:a].strip() if prev is not None else "", "sentences": p[a:b].strip(),
                "after": p[nxt:after_end].strip() if nxt is not None else ""}
    return None


def own_passages(src, sources: list, passages: list | None) -> list[str]:
    """The cited passages from source `src`'s own page, whitespace normalised."""
    if not isinstance(src, int) or not 1 <= src <= len(sources):
        return []
    url = sources[src - 1].get("url") if isinstance(sources[src - 1], dict) else None
    return [_ws(p) for p in passages_for(passages or [], url)]


def _quote_why(d: dict, sources: list, passages: list | None, whole: bool = False) -> tuple[str | None, str]:
    """(why refused or None, the quote): the source exists and the quote is word for word in a passage cited
    from that source's own page; with `whole`, as one or more whole sentences of it, never a fragment."""
    src = d.get("source")
    quote = _ws(d.get("quote") or "")
    why = (_source_ok(src, sources)
           or (f"the quote is longer than {QUOTE_WORDS} words" if len(quote.split()) > QUOTE_WORDS else None))
    if why is None:
        own = own_passages(src, sources, passages)
        if passages is None:
            why = "no cited passages to check the quote against"
        elif not quote or not any(quote in p for p in own):
            why = f"the quote is not word for word in a passage cited from source {src}'s page"
        elif whole and not any(whole_sentences(quote, p) for p in own):
            why = (f"the quote is not one or more whole sentences of a passage cited from source {src}'s page "
                   "(a fragment can drop the words that change its meaning)")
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
                why, quote = _quote_why(g, sources, passages, whole=True)
            if why is None:
                name = key.replace("_", " ")
                unsure = _UNSURE.search(quote) or _MAY.search(quote)
                if unsure:
                    why = (f"the quote asks, hedges or reports a denial (“{unsure.group(0)}”): it does not state "
                           f"the {name}")
                elif not _said(quote, claims, direction, key):
                    why = (f"the quote does not state the {name} given"
                           + (" (acting on the outlook, not negated or hedged)" if key == "guidance"
                              else " (not negated or hedged)"))
                elif any(_said(quote, claims, d2, key) for d2 in claims if d2 != direction):
                    why = f"the quote also states another {name}: it does not settle which"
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
# The second pass (the reviewer, 2026-12-01): un-expected and un-anticipated forms, what markets priced, feared,
# hoped or bet, the Street's view, a median call, caught off guard, bracing for.
_EXP = (r"(?:un)?expect(?:s|ed|edly|ing|ations?)?|consensus|forecast(?:s|ed|ers|ing)?|estimates|than estimated|"
        r"(?:un)?anticipat(?:ed|edly|ing|ion|ions)|predict(?:s|ed|ing|ions?)?|project(?:ed|ing|ions?)|"
        r"surpris(?:e|es|ed|ing|ingly)|called for|economists?|analysts?|forecasters|polled|surveyed|"
        # "looked for" as an expectation, not code's own "no cause was (not) looked for" (nightly, writer)
        r"(?<!\bwas )(?<!\bwere )(?<!\bbeen )(?<!\bnot )looked for|"
        r"(?:survey|poll)s? of|than (?:\w+ ){0,3}?(?:priced|feared|hoped|bet|thought|assumed)|priced[- ]in|"
        r"bet(?:s|ting)? on|(?:the )?Street(?:'|’)?s? (?:view|estimates?|forecasts?|expectations?|call)|"
        r"median (?:\w+ )?(?:call|estimate|forecast|expectation|projection)s?|caught (?:\w+ )?off[- ]guard|"
        r"brac(?:ed|ing) for|"
        # The third pass (the reviewer, 2026-12-01). Not "survey" or "median" alone: a release can be a survey (ISM,
        # the regional Fed surveys) and the pack's analog outcomes have medians.
        r"pencil(?:l)?ed in|blindsided|wrong[- ]foot(?:ed|ing)|positioned for|counting on|unforeseen|"
        r"out of the blue|shock(?:s|ed|ing)?|(?:above|below|ahead of|behind) (?:the )?Street|"
        r"in an? (?:\w+ ){0,2}?(?:survey|poll)|(?:survey|poll)(?:s|ed)? (?:of )?(?:economists|analysts|forecasters)")
EXPECT = re.compile(rf"\b({_EXP}|estimate|beats?|missed|misses|(?:und|ov)ersh(?:o|oo)t(?:s|ing)?)\b", re.IGNORECASE)
_EARN_ONLY = re.compile(r"\b(beats?|missed|misses)\b", re.IGNORECASE)
_BEAT, _MISS = re.compile(r"\bbeats?\b", re.IGNORECASE), re.compile(r"\b(missed|misses)\b", re.IGNORECASE)
_UP, _DOWN_W = ("higher|more|above|stronger|hotter|faster|bigger|larger|greater|firmer",
                "lower|less|below|weaker|cooler|slower|smaller|softer")
_TARGET = rf"{_EXP}|feared|hoped|priced|thought|assumed"   # what "more than ..." compares with
_RISE = r"ris(?:e|es|ing)|rose|climb(?:s|ed)?|increas(?:e|es|ed)|gr(?:ow|ows|ew)|gain(?:s|ed)?|jump(?:s|ed)?|add(?:s|ed)?"
_FALL = r"f(?:all|alls|ell)|drop(?:s|ped)?|declin(?:e|es|ed)|decreas(?:e|es|ed)|slid(?:e|es)?|shed"
_HAD = r"had (?:been )?(?:expect|forecast|anticipat|predict|look)\w*(?: for)?\b[^.]{{0,15}}?\b(?:an? )?(?:{adj})\b"
# Up and down against the expectation. A negated rise ("did not rise as much as economists expected") is down,
# a negated fall up; undershot and overshot say it themselves; outpaced, topped, exceeded, fell short of and
# lagged only beside an expectation word.
_GENERIC = tuple(re.compile(
    rf"\b(?:{w}) than\b[^.]{{0,60}}?\b(?:{_TARGET})\b|\b{edge}\b[^.]{{0,60}}?\b(?:{_EXP})\b|"
    rf"\bto the {side}\b|\b{side} surprise\b|\b{shot}\b|\b(?:{past})\b[^.]{{0,40}}?\b(?:{_EXP})\b|"
    rf"(?:\b(?:not|never)|n't)\b[^.]{{0,20}}?\b(?:{neg})\b[^.]{{0,15}}?\bas (?:much|far|fast|quickly|strongly|"
    rf"sharply|steeply) as\b[^.]{{0,40}}?\b(?:{_EXP})\b|\b" + _HAD.format(adj=had), re.IGNORECASE)
    for w, edge, side, shot, past, neg, had in (
        (_UP, "above", "upside", "oversh(?:o|oo)t(?:s|ing)?",
         "outpac(?:ed|es|ing)|topp(?:ed|ing)|exceed(?:ed|s|ing)|surpass(?:ed|es|ing)", _FALL, _DOWN_W),
        (_DOWN_W, "below", "downside", "undersh(?:o|oo)t(?:s|ing)?",
         "(?:f(?:ell|alls|alling) )?short of|shy of|lagg(?:ed|ing)|trail(?:ed|ing)", _RISE, _UP)))
# In line with the expectation: wrong whenever code reads the release above or below it.
_INLINE = re.compile(rf"\b(?:in line with|in step with|matched|match(?:es|ing)?|met|meets|meeting|right on|level with)"
                     rf"\b[^.]{{0,40}}?\b(?:{_EXP})\b|\bas (?:\w+ ){{0,2}}?(?:expected|forecast|anticipated|predicted|"
                     rf"projected)\b|\b(?:came|come|comes|was|were|is) (?:in )?in line\b(?! with)", re.IGNORECASE)
GUIDANCE_WORDS = re.compile(r"\b(rais(?:ed|es|ing)|lift(?:ed|s)|lower(?:ed|s)|cut(?:s|ting)?|trim(?:med|s)|"
                            r"withdr(?:ew|awn))\b[^.]{0,40}\b(guidance|outlook|forecasts?)\b|\b(guidance|outlook)\b"
                            r"[^.]{0,20}\b(raised|lifted|lowered|cut|trimmed|withdrawn)\b", re.IGNORECASE)
TONE_WORDS = re.compile(r"\b(hawkish|dovish)\b", re.IGNORECASE)
_REFS = re.compile(r"\{\{[^}]*\}\}")


def _stated(plain: str, pattern: re.Pattern, word: str) -> tuple[bool, bool]:
    """(the direction is stated, it is denied): a match not negated in the few words before it states it ("hotter
    than expected"); a negated one denies it ("no hotter than expected")."""
    said = denied = False
    spans = [m.start() for m in pattern.finditer(plain)]
    if word:
        spans += [m.start() for m in re.finditer(re.escape(word), plain, re.IGNORECASE)]
    for at in spans:
        if _NEGATED.search(plain[:at]):
            denied = True
        else:
            said = True
    return said, denied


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


def basis_left(item: dict, got: dict) -> bool:
    """An expectation basis words may compare with: a consensus (macro), the data provider's estimate (company
    results), a sourced tone (FOMC)."""
    kind = item.get("kind")
    if kind == "earnings":
        return (item.get("expectations") or {}).get("basis") == "provider_estimate"
    if kind == "fomc":
        return bool(got.get("fomc_tone"))
    return bool(got.get("consensus"))


def _expect_direction(plain: str, item: dict, got: dict) -> list[str]:
    """What is wrong with the direction expectation words give, against a basis left (basis_left): beat and missed
    for company results only and as code reads them; up, down and in line as code reads a release against its
    consensus. The FOMC's tone is checked as a tone (_tone_direction)."""
    from ..explainers import text as glossary

    kind = item.get("kind")
    if kind == "earnings":
        word = (item.get("direction") or {}).get("word")
        if (_BEAT.search(plain) and word != "beat") or (_MISS.search(plain) and word != "missed"):
            return [f"the words disagree with code's reading of the result ({word})"]
        return []
    if kind == "fomc":
        return []
    out = []
    if _EARN_ONLY.search(plain):
        out.append("“beat” and “missed” are for company results only")
    r = reading(item, got["consensus"]["value"])
    words = (glossary().get(_key(item)) or {}).get("words") or ["", ""]
    up, not_up = _stated(plain, _GENERIC[0], words[0])
    down, not_down = _stated(plain, _GENERIC[1], words[1])
    inline, _ = _stated(plain, _INLINE, "")
    if (up and r != 1) or (down and r != -1) or (not_up and r == 1) or (not_down and r == -1) or (inline and r != 0):
        out.append(f"the direction words disagree with code's reading against the consensus "
                   f"({ {1: 'above', -1: 'below', 0: 'in line'}.get(r, 'none') })")
    return out


def _claim_direction(plain: str, claims: dict, key: str, accepted: str) -> list[str]:
    """Words that state another guidance or tone than the accepted one."""
    other = [d for d in claims if d != accepted and _said(plain, claims, d, key)]
    if not other:
        return []
    name = key.replace("_", " ")
    return [f"the words state {other[0].replace('_', ' ')}, the sourced {name} is {accepted.replace('_', ' ')}"]


def word_errors(draft: dict, pack: dict, sourced: dict[str, dict]) -> list[dict]:
    """Expectation words only beside a validated consensus (or code's provider estimate for company results),
    agreeing with code's direction; beat and missed for company results only; guidance and tone words only
    with a sourced guidance or tone. The naive proxy is never a consensus."""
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
            if m and not basis_left(item, got):
                err("expectation_words", f"“{m.group(0)}” with no estimate stored for this report")
            else:
                for d in _expect_direction(plain, item, got):
                    err("expectation_words", d)
        elif m:
            if kind == "fomc":
                if not basis_left(item, got):
                    err("expectation_words", f"“{m.group(0)}” on the FOMC with no sourced tone")
            elif not basis_left(item, got):
                basis = (item.get("expectations") or {}).get("basis")
                err("expectation_words", f"“{m.group(0)}” with no validated consensus"
                    + (": the stand-in is never a consensus" if basis == "proxy" else ""))
            else:
                for d in _expect_direction(plain, item, got):
                    err("expectation_words", d)
        g = GUIDANCE_WORDS.search(plain)
        if g and not got.get("guidance"):
            err("guidance_words", f"“{g.group(0)}” with no sourced guidance")
        t = TONE_WORDS.search(plain)
        if t and not got.get("fomc_tone"):
            err("tone_words", f"“{t.group(0)}” with no sourced FOMC tone")
    return errors


# F1 (the reviewer, 2026-12-01): the same claims outside the explainers. A sentence of the headline, the summary,
# watch_next, the day's cause or a card that holds expectation, guidance or tone words states a claim only an
# explainer's checked basis can back. It is allowed only when an event it is tied to has that basis (a consensus,
# guidance or tone accepted by code's gate, for company results the provider's estimate) and its direction words
# agree with code. A sentence is tied to the events its cited sources are `about`, and a card's sentence to the
# company results of the card's own stock.
_CITES = re.compile(r"\{\{\s*source\s*:\s*(\d+)")
_SENTENCE = re.compile(r"(?<=[.!?])\s+")
# brief-draft/4 and older (the reviewer, 2026-12-01): the writer's prompt never asks about expectation words, and
# ordinary prose uses them ("the Fed is expected to cut", "analysts cut their price targets", "the company
# forecast weaker demand", "came as a shock"). Outside the explainers only a claim that compares a result with
# what was expected counts there: the up, down and in-line comparisons, a result read as unexpected or a surprise,
# and beat or missed (backed only by the card's own results against the provider's estimate). Guidance and tone
# words are not gated in /4.
_RELEASE = (r"data|reports?|prints?|readings?|numbers?|figures?|earnings|results|inflation|payrolls?|jobs|CPI|PPI|GDP|"
            r"PCE|sales|claims")
_SURPRISE = re.compile(
    rf"\bunexpected(?:ly)?\b|\bsurpris(?:e|ing|ingly)\b (?:\w+ ){{0,2}}?(?:{_RISE}|{_FALL}|strong|weak|hot|cool|soft|"
    rf"firm|high|low|big|large|small|rally|jump|surge|plunge|slump|hike|cut|contraction|expansion|beat|miss)\w*\b|"
    # a figure or a release itself called a surprise ("a 25 basis point surprise", "an inflation surprise", "the jobs
    # report came as a surprise"); not a policy or a piece of news ("the rules were a surprise to the industry")
    rf"\b\d[\d.,]*(?:%| (?:basis|percentage)[- ]points?)?(?: [\w-]+){{0,2}}? surprises?\b|"
    rf"\b(?:{_RELEASE})s? surprises?\b|"
    rf"\b(?:{_RELEASE})s?\b[^.]{{0,30}}?\b(?:was|were|is|are|came as|proved|proved to be) an? (?:\w+ )?surprise\b",
    re.IGNORECASE)
_RESULT_COMPARE = re.compile("|".join(f"(?:{x})" for x in
    [p.pattern for p in (*_GENERIC, _INLINE, _SURPRISE)]
    + [rf"\b(?:ahead of|behind)\b[^.]{{0,40}}?\b(?:{_EXP})\b",
       # "more slowly than economists expected", "than many had feared": any "than" against an expectation
       (r"\bthan (?:\w+ ){0,3}?(?:expected|forecasts?|anticipated|predicted|projected|estimated|estimates|thought|"
        r"feared|hoped|priced in|the consensus)\b")]), re.IGNORECASE)
# Beat and missed only against an expectation ("earnings beat estimates", "missed on revenue"), never the plain verbs
# ("missed the rally", "beat a retreat", "beat the market"), and not in a forward-looking clause ("investors will
# watch whether earnings beat estimates") (the reviewer, 2026-12-01).
# "Beaten", "beating" (the planner, 2026-12-02), and "crushed" or "smashed" only before an expectation noun, never
# "on" ("crushed on the day" is a price move).
_EXP_NOUN = r"(?:estimates?|expectations?|forecasts?|consensus|views?|projections?|predictions?|guidance|whispers?)"
_BEAT_MISS = re.compile(rf"\b(?:beat(?:s|en|ing)?|missed|misses|miss(?:ing)?)\b(?: on\b| (?:[\w'’.-]+ ){{0,3}}?"
                        rf"{_EXP_NOUN}\b)|"
                        rf"\b(?:crush|smash)(?:ed|es|ing)?\b (?:[\w'’.-]+ ){{0,3}}?{_EXP_NOUN}\b",
                        re.IGNORECASE)
# The clause before the match ends at punctuation or a subordinator; "whether" or "if" in it exempts the match
# ("whether CPI and payrolls beat estimates"), a modal only within its own "and"/"or" part ("inflation would not
# cool and CPI beat estimates" is a claim) (the reviewer, 2026-12-01).
_CLAUSE_4 = re.compile(r"[,;:()—–]|\b(?:as|after|because|while|when|since|so|though|before|once|until|instead)\b",
                       re.IGNORECASE)
_IF_4 = re.compile(r"\b(?:[Ww]hether|(?<![Ee]ven )[Ii]f)\b")   # not a concessive "even if" (the planner)
_MODAL_4 = re.compile(r"\b(?:[Ww]ill|[Ww]ould|[Cc]ould|may|[Mm]ight|[Ee]xpected to)\b")   # not the month "May"
_AND_OR = re.compile(r"\b(?:and|or)\b", re.IGNORECASE)


def _forward(before: str) -> bool:
    """The clause ending at a beat or miss asks or forecasts it rather than reporting it."""
    clause = _CLAUSE_4.split(before)[-1]
    return bool(_IF_4.search(clause) or _MODAL_4.search(_AND_OR.split(clause)[-1]))


class _Compare4:
    """search(plain): the first claim comparing a result with expectations, as a match, or None."""

    @staticmethod
    def search(plain: str) -> re.Match | None:
        if m := _RESULT_COMPARE.search(plain):
            return m
        return next((b for b in _BEAT_MISS.finditer(plain) if not _forward(plain[:b.start()])), None)


_KINDS_4 = (("expectation", _Compare4),)
# brief-draft/5 (the planner, 2026-12-01): the same narrow comparisons, and guidance and tone words only in a
# sentence tied to an event of their kind (results, an FOMC decision); the verifier reads every outside paragraph
# against every event's reading as the backstop.
_KINDS_5 = (("expectation", _Compare4), ("guidance", GUIDANCE_WORDS), ("tone", TONE_WORDS))
_KIND_OF = {"guidance": "earnings", "tone": "fomc"}


def outside_texts(draft: dict, pack: dict) -> list[tuple[str, str, str | None]]:
    """(where, the draft's text, the card's ticker or None) for every field outside the explainers."""
    from .render import CARD_FIELDS, DAY_FIELDS, FIELDS

    out = [(f, draft.get(f) or "", None) for f in FIELDS]
    day = draft.get("day_cause") if isinstance(draft.get("day_cause"), dict) else {}
    out += [(f"day_cause.{f}", day.get(f) or "", None) for f in DAY_FIELDS]
    tickers = {c.get("id"): c.get("ticker") for c in pack.get("cards") or []}
    for c in draft.get("cards") or []:
        if isinstance(c, dict):
            out += [(f"cards.{c.get('id')}.{f}", c.get(f) or "", tickers.get(c.get("id"))) for f in CARD_FIELDS]
    return [(w, t, k) for w, t, k in out if isinstance(t, str) and t.strip()]


def outside_errors(draft: dict, pack: dict, sourced: dict[str, dict] | None,
                   untied: bool = False) -> tuple[list[dict], list[dict]]:
    """(errors, relied): the word errors outside the explainers, and each sourced claim a passing sentence relied
    on ({where, event, key}), so the claim's removal by the independent check fails the brief (verify.apply).
    Only claims comparing a result with expectations count, and in brief-draft/5 guidance and tone words in a
    sentence tied to an event of their kind. `sourced` is None in brief-draft/4 and older: then only the provider's
    estimate for company results backs a comparison. `untied`: guidance and tone words in a sentence tied to no
    event of their kind are errors too, not left to the verifier (for when the verifier did not run, verify.apply)."""
    kinds = _KINDS_5 if sourced is not None else _KINDS_4
    sourced = sourced or {}
    sources = draft.get("sources") or []
    items = {i.get("id"): i for i in (pack.get("event_explainers") or {}).get("items") or [] if isinstance(i, dict)}
    results = {str(i.get("event_key"))[len("EARNINGS:"):]: eid for eid, i in items.items()
               if str(i.get("event_key") or "").startswith("EARNINGS:")}
    errors: list[dict] = []
    relied: list[dict] = []
    for where, raw, ticker in outside_texts(draft, pack):
        for sent in (x for x in _SENTENCE.split(raw) if x.strip()):
            plain = _REFS.sub(" ", sent)
            found = [(kind, m) for kind, pat in kinds if (m := pat.search(plain))]
            if not found:
                continue
            tied: list[str] = []
            for n in (int(x) for x in _CITES.findall(sent)):
                about = sources[n - 1].get("about") if 1 <= n <= len(sources) and isinstance(sources[n - 1], dict) \
                    else None
                tied += [a for a in about or [] if a in items and a not in tied]
            if ticker in results and results[ticker] not in tied:
                tied.append(results[ticker])
            for kind, m in found:
                key = {"guidance": "guidance", "tone": "fomc_tone"}.get(kind)
                own = [eid for eid in tied if kind == "expectation" or items[eid].get("kind") == _KIND_OF[kind]]
                if kind != "expectation" and not own and not untied:
                    continue   # tied to no results or FOMC decision: the verifier reads it
                backed = [eid for eid in own
                          if (basis_left(items[eid], sourced.get(eid) or {}) if kind == "expectation"
                              else bool((sourced.get(eid) or {}).get(key)))]
                if not backed:
                    errors.append({"where": where, "rule": f"{kind}_words",
                                   "detail": f"“{m.group(0)}” outside an explainer, in a sentence tied to no event with "
                                             f"a checked {'expectation' if kind == 'expectation' else key.replace('_', ' ')}"
                                             " (cite a source about that event, or leave the claim to its explainer)"})
                    continue
                for eid in backed:
                    item, got = items[eid], sourced.get(eid) or {}
                    if kind == "expectation":
                        bad = _expect_direction(plain, item, got)
                        claim = {"release": "consensus", "fomc": "fomc_tone"}.get(item.get("kind"))
                    else:
                        claims = GUIDANCE_CLAIM if kind == "guidance" else TONE_CLAIM
                        bad = _claim_direction(plain, claims, key, got[key]["direction"])
                        claim = key
                    errors += [{"where": where, "rule": f"{kind}_words", "detail": f"{eid}: {d}"} for d in bad]
                    if not bad:   # key None: the provider's estimate, code's own (nothing for the check to drop)
                        relied.append({"where": where, "event": eid, "key": claim if claim and got.get(claim) else None})
    return errors, relied


TONE_SIGN = {"hawkish": 1, "dovish": -1, "as_expected": 0}


def _judge(code: dict, item: dict, r: int, size: float | None, measure: str) -> None:
    """code.steps: each pack step with an instrument judged again for reading `r` (+1, -1, 0 in line), the pack
    step's fields kept; the guard fires when the pack has one and the surprise is not large enough (or has no
    size)."""
    from ..explainers import CAVEAT, FLAT_SWINGS, guard_settings, verdict

    G, g = guard_settings(), item.get("guard")
    unchecked = bool(g and g.get("unchecked"))      # the index held back: the check could not run (explainers.guard)
    fired = g is not None and (unchecked or size is None or abs(size) < G["surprise_size"])
    gone = g["text"] if unchecked else G["fired"]
    steps = []
    for st in (item.get("chain") or {}).get("steps") or []:
        if not st.get("instrument"):
            continue
        if st.get("held_back"):    # its price held back that day: kept as the pack has it, never judged again
            steps.append(dict(st))
            continue
        sign, obs = int(st.get("sign") or 0), st.get("observed") or {}
        if sign == 0:
            v, why = "not_judged", "no fixed direction"
        elif r == 0:
            v, why = "not_judged", "in line: no move expected either way"
        else:
            v, why = verdict(sign * r, obs.get("swings"))
            if fired and v in ("fits", "against", "flat"):
                v, why = "not_judged", gone
        # The pack's step as it is (text, instrument_name, kind, sign, observed), judged again.
        steps.append({**st, "expected": None if sign == 0 or r == 0 else ("up" if sign * r > 0 else "down"),
                      "verdict": v, "verdict_reason": why})
    code["steps"] = steps
    code["flat_swings"] = FLAT_SWINGS
    if unchecked:          # kept whole: no measure or value is written over an unchecked guard
        code["guard"] = dict(g)
    elif g is not None:
        code["guard"] = {**g, "fired": fired, "measure": measure, "value": size,
                         "text": G["fired"] if fired else f"{G['held']}; {CAVEAT}"}


def recompute(rendered: dict, pack: dict, sourced: dict[str, dict] | None, withheld: list | None = None) -> dict:
    """The page's values for each written explainer: against a validated consensus, code's direction and step
    verdicts again (the pack's moves, the same rules as explainers.py; each step keeps the pack step's fields, and
    a words-only step, with no instrument, is left out); otherwise the pack's own (steps null). An accepted
    guidance or tone is attached with its quote. The writer's raw consensus, guidance and tone are removed from
    each explainer, so a refused one is stored nowhere in the render. An event in `withheld` (verify.apply) loses its
    written explainer: the page shows code's own rendering of it. Returns `rendered` with `code` on each
    explainer."""
    from ..explainers import text as glossary
    from .render import EXPLAINER_DATA

    out = []
    gone = {w.get("event") for w in withheld or [] if isinstance(w, dict)}
    for ex in rendered.get("explainers") or []:
        if ex.get("event") in gone:
            continue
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
        c, tone = got.get("consensus"), got.get("fomc_tone")
        exp = item.get("expectations") or {}
        if c and item.get("kind") == "release":
            r = reading(item, c["value"])
            if r is not None and (item.get("direction") or {}).get("word") != "mixed":
                words = (glossary().get(_key(item)) or {}).get("words") or ["above", "below"]
                size = None
                if isinstance(exp.get("surprise"), int | float) and exp.get("size"):
                    typical = abs(exp["surprise"] / exp["size"])
                    act = next((x.get("first_print") for x in (item.get("outcome") or {}).get("rows") or []
                                if x.get("series") == (item.get("outcome") or {}).get("headline")), None)
                    size = (float(act) - float(c["value"])) / typical if act is not None and typical else None
                code["basis"] = "consensus"
                code["consensus"] = c
                code["direction"] = {"word": {1: "above", -1: "below", 0: "inline"}[r],
                                     "label": {1: words[0], -1: words[1], 0: "in line with expectations"}[r]}
                _judge(code, item, r, size, "consensus_surprise_size")
        elif tone and item.get("kind") == "fomc" and tone.get("direction") in TONE_SIGN:
            # The planner, 2026-12-01: an accepted (and verified) tone judges the FOMC chain, whose signs are for a
            # hawkish surprise (explainers.toml [FOMC]): hawkish +1, dovish -1, as expected in line (not judged).
            # A basis of its own, "tone": words in the news, not a number; there is no size, so the pack's guard
            # (the session far larger than the event) still overrides whenever it is set.
            r = TONE_SIGN[tone["direction"]]
            words = (glossary().get(_key(item)) or {}).get("words") or ["more hawkish than expected",
                                                                        "more dovish than expected"]
            code["basis"] = "tone"
            code["direction"] = {"word": {1: "hawkish", -1: "dovish", 0: "inline"}[r],
                                 "label": {1: words[0], -1: words[1], 0: "as expected"}[r]}
            _judge(code, item, r, None, "fomc_tone")
        ex["code"] = code
        out.append(ex)
    if "explainers" in rendered:
        rendered["explainers"] = out
    return rendered
