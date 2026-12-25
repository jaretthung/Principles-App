"""morning-render/1: the stored shape of one morning edition, the only thing the page reads.

The page computes nothing and never prints a raw key: every label and sentence it shows is stored here. One
edition is one row of morning_briefs (its `render` column) for a New York date.

Edition
  version            "morning-render/1"
  date               the edition's New York date, "YYYY-MM-DD"
  status             "ok" | "withheld" (a hold set by hand). A render that fails `check` is never stored: code
                     writes the code edition in its place, so there is no "invalid". Prev/next and the home teaser
                     read status = "ok" only.
  written_at         ISO time with its New York offset; written_at_et the same as a New York wall time, "05:12 ET"
  cut                the last session close before written_at, ISO time with its New York offset (16:00 ET, or the
                     early close); the freshness and background rules below are checked against it, and their date
                     comparisons use these New York dates. The page may ignore it.
  written_by         "model" | "code"
  fallback           null on a model edition; on a code edition {reason, text}: text is REASONS[reason], printed
                     verbatim in place of the opener
  reading_minutes    reading_minutes(render), by code
  trading_day        bool; closed is null on a trading day, else {reason: weekend|holiday, holiday_name, text}
  day_brief_exists   the basis close's day brief is stored with a render for its current pack ("how yesterday
                     closed" link). A watch event is today's: its link reads today's brief, not this flag.
  opener             a list of paragraphs, or null (a code edition, or the check removed it); no digits in its
                     plain text, years included
  few_stories_note   FEW_STORIES with the count when a model edition has 1 or 2 stories, else null
  markets            {basis_date, basis_label, rows, note}: rows are the basis pack's display.glance rows verbatim;
                     note says when the newest close is not yet saved, else null
  stories            [] on a code edition; see STORY below
  quick_hits         [{paragraphs, undated}]: undated when the one source it cites has no time (day precision or
                     none), and the page labels it so
  sources            [{n, publisher, title, published_at, precision, url, gist, background}]: n numbers them from 1
                     and every n is cited; gist null: none is printed;
                     precision minute | hour | day, or null with published_at null; url http(s);
                     published_at is ISO with its offset at minute and hour precision, "YYYY-MM-DD" at day precision,
                     and never after written_at; background: cited only by a why, published before cut (a day-only
                     date before cut's date), never with precision null. Every source provably before cut is
                     background, so only a why may cite it; a quick hit may cite an ambiguous source (no date, or
                     day-only on cut's own date), which it marks undated.
  agenda             {day, is_today, items, next}: items in New York time order, each {key, name, time_et, kind,
                     earnings_timing, expectation}; expectation is null or {value, unit, basis, basis_label, text}:
                     text is expectation_text(value, unit), the figure as the day page prints an event's
                     expectation ("$2.44", "0.2%", "166 thousand"), null exactly when value is; the page prints only
                     text and basis_label; next: [{day, label, text}], 3 trading days after agenda.day on a
                     trading day, 5 on a closed day. Both lists are always present, empty when there is nothing.
  removed            [{where, why}]: what the checks took out, for the record; the page may ignore it

Paragraphs are lists of segments in the written brief's shape (brief.render.segments), so the page's Segments
component is reused: plain {text}, and a citation {text: "[n]", ref: "{{source:n}}", path: "source", value: n,
format: "source"}. No other reference reaches a morning paragraph: any segment with a ref or format "source" must
be that citation of a stored source, its text exactly "[n]".

STORY
  key                "s1".."s5", unique in the edition (the page's #story-<key> anchor)
  tag                {key, label}, key in TAGS
  headline           plain text, no digits; it cites nothing
  what_happened      paragraphs; every source it cites is fresh: a timed source published after cut, a day-only
                     source dated after cut's date, never one with precision null. The pipeline's freshness rule
                     (DAY_ONLY_MIN_GAP) may be stricter for day-only sources; this is the floor every edition meets.
  why_state          "reported" | "unexplained"; reported: why is paragraphs and unexplained_text null;
                     unexplained: why is null and unexplained_text is UNEXPLAINED_TEXT
  reading            null or {label: READING_LABEL, paragraphs}; never cites
  chain              {cause_type: {key, label}, via: [{key, label}], channel: paragraphs, moved: [{key, label}]}:
                     moved keys are markets.rows ids, labelled with the row's own name: the markets the news bears
                     on, never a claim that they moved (nothing here measures a price after the close). channel is
                     our own reading: it cites nothing and no check reads it against a source.
  principles         [] or [{id, version, statement}] from the library as stored
  watch              absent, or {key, label, time_et}: key is the key of an item in this edition's agenda, so on a
                     closed day it points to an item on agenda.day, the next trading day

A code edition carries every key: opener null, stories [], quick_hits [], sources [], few_stories_note null, with
fallback.text as the one reason; markets, agenda, closed, day_brief_exists and reading_minutes as on a model edition.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from ..brief.schema import CAUSE_TYPES, READING_LABEL

VERSION = "morning-render/1"
STATUSES = ("ok", "withheld")
WRITERS = ("model", "code")
_CODE_ONLY = " This edition was written by code from stored data: yesterday's close and today's calendar."
# morning_off is the reason in two cases: the MCA_MORNING switch, and a stop no person has cleared (stop.py). The run's
# usage entry tells them apart: a stop is named in its `error`.
REASONS = {
    "morning_off": "The morning briefing is switched off, so overnight news was not looked for." + _CODE_ONLY,
    "writer_off": "The writer is switched off, so overnight news was not looked for." + _CODE_ONLY,
    "unreachable": "The writing model could not be reached this morning, so overnight news was not looked for."
                   + _CODE_ONLY,
    "guard": "This morning's spending limit was reached, so overnight news was not looked for." + _CODE_ONLY,
    "failed": "No story passed this morning's checks, so none is shown." + _CODE_ONLY,
}
TAGS = {"economy": "Economy", "fed": "Fed", "policy": "Policy", "geopolitics": "Geopolitics", "earnings": "Earnings",
        "company": "Company", "markets": "Markets", "energy": "Energy", "other": "Other"}
VIA_LABELS = {"rates": "interest rates", "dollar": "the dollar", "oil": "oil prices", "credit": "credit spreads",
              "volatility": "volatility", "peer": "peer companies", "index": "index weights"}
CAUSE_LABELS = dict(CAUSE_TYPES)   # a story may be about one company, so every cause type, not only the day's
WHY_STATES = ("reported", "unexplained")
UNEXPLAINED_TEXT = "Unexplained so far: no source this morning says why."
FEW_STORIES = "Only {n} {stories} passed this morning's checks."
PRECISIONS = ("minute", "hour", "day")
TIMED = ("minute", "hour")
AGENDA_KINDS = ("release", "earnings", "other")
EARNINGS_TIMING = {"bmo": "before the open", "amc": "after the close"}
BASES = ("consensus", "provider_estimate", "proxy", "none")
CLOSED_TEXT = {"weekend": "US markets are closed today for the weekend.",
               "holiday": "US markets are closed today for {name}."}
NEXT_DAYS = {True: 3, False: 5}     # trading_day -> how many trading days agenda.next lists
WORDS_PER_MINUTE = 230
MAX_STORIES = 5
MAX_QUICK_HITS = 6
EPS_UNIT = "EPS, dollars per share"
MINUS = "\u2212"   # a true minus, as the page's lib/format.ts prints
_HHMM = re.compile(r"^\d{2}:\d{2}$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
NY = ZoneInfo("America/New_York")


def _rounded_at(x: float, digits: int) -> Decimal:
    """JS Number(x.toFixed(digits)): the exact binary value, half away from zero."""
    q = Decimal(abs(x)).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    return -q if x < 0 else q


def plain_number(v: float) -> str:
    """lib/events.ts plainNumber: grouped, at most 2/1/0 decimals as |v| grows past 100 and 1000, trailing zeros
    dropped, a true minus, never a negative zero."""
    a = abs(v)
    r = _rounded_at(v, 0 if a >= 1000 else 1 if a >= 100 else 2)
    body = f"{abs(r):,f}"
    if "." in body:
        body = body.rstrip("0").rstrip(".")
    return MINUS + body if r < 0 else body


def dollars(v: float) -> str:
    """lib/format.ts dollars: "$1.10", "−$0.20", two places always, never a negative zero."""
    r = _rounded_at(v, 2)
    body = f"{abs(r):,.2f}"
    return f"{MINUS}${body}" if r < 0 else f"${body}"


def expectation_text(value, unit: str | None) -> str | None:
    """An agenda expectation as the day page prints an event's: EPS with lib/format.ts dollars, any other unit with
    lib/events.ts withUnits ("0.2%", "166 thousand", "203,510 claims")."""
    if value is None:
        return None
    if unit == EPS_UNIT:
        return dollars(value)
    n = plain_number(value)
    if unit == "%":
        return f"{n}%"
    if unit == "thousands":
        return f"{n} thousand"
    return f"{n} {unit}" if unit else n


def few_stories(n: int) -> str | None:
    return FEW_STORIES.format(n=n, stories="story" if n == 1 else "stories") if 0 < n < 3 else None


def basis_label(day) -> str:
    """"Tuesday's close" for a basis date."""
    import pandas as pd

    return f"{pd.Timestamp(day).day_name()}'s close"


def _paras_text(paras) -> list[str]:
    return ["".join(s.get("text", "") for s in p) for p in paras or []]


def texts(r: dict) -> list[str]:
    """Every piece of prose the page prints for the edition, in reading order (for reading_minutes)."""
    out = [(r.get("fallback") or {}).get("text") or "", *_paras_text(r.get("opener")), r.get("few_stories_note") or ""]
    for s in r.get("stories") or []:
        out += [s.get("headline") or "", *_paras_text(s.get("what_happened")), *_paras_text(s.get("why")),
                s.get("unexplained_text") or "", *_paras_text((s.get("reading") or {}).get("paragraphs")),
                *_paras_text((s.get("chain") or {}).get("channel"))]
    for h in r.get("quick_hits") or []:
        out += _paras_text(h.get("paragraphs"))
    out += [i.get("name") or "" for i in (r.get("agenda") or {}).get("items") or []]
    out += [n.get("text") or "" for n in (r.get("agenda") or {}).get("next") or []]
    return [t for t in out if t]


def reading_minutes(r: dict) -> int:
    words = sum(len(t.split()) for t in texts(r))
    return max(1, math.ceil(words / WORDS_PER_MINUTE))


def _cited(paras) -> list[int]:
    return [s["value"] for p in paras or [] if isinstance(p, list) for s in p
            if isinstance(s, dict) and s.get("format") == "source" and type(s.get("value")) is int]


def _when(published_at, precision):
    """published_at as a datetime (timed) or a date (day precision); None when it is not in its precision's form."""
    if not isinstance(published_at, str):
        return None
    try:
        if precision == "day":
            return date.fromisoformat(published_at) if _DATE.match(published_at) else None
        t = datetime.fromisoformat(published_at)
    except ValueError:
        return None
    return t if t.tzinfo is not None and "T" in published_at else None


def _aware(v):
    try:
        t = datetime.fromisoformat(v) if isinstance(v, str) else None
    except ValueError:
        return None
    return t if t is not None and t.tzinfo is not None and t.utcoffset() == t.astimezone(NY).utcoffset() else None


def check(r: dict) -> list[str]:
    """Problems with an edition against morning-render/1; [] when it may be stored. Never raises: a malformed edition
    is reported as a problem."""
    bad: list[str] = []
    if not isinstance(r, dict):
        return ["an edition is an object"]

    def need(ok: bool, msg: str) -> None:
        if not ok:
            bad.append(msg)

    try:
        _check(r, need, bad)
    except (AttributeError, KeyError, TypeError, ValueError, IndexError) as e:
        bad.append(f"malformed edition ({type(e).__name__})")
    return bad


def _check(r: dict, need, bad: list[str]) -> None:
    need(r.get("version") == VERSION, f"version must be {VERSION}")
    need(isinstance(r.get("date"), str) and bool(_DATE.match(r["date"])), "date must be YYYY-MM-DD")
    need(r.get("status") in STATUSES, f"status must be one of {STATUSES}")
    need(r.get("written_by") in WRITERS, f"written_by must be one of {WRITERS}")
    need(isinstance(r.get("written_at"), str) and isinstance(r.get("written_at_et"), str), "written_at missing")
    written, cut = _aware(r.get("written_at")), _aware(r.get("cut"))
    need(written is not None, "written_at is an ISO time with its New York offset")
    need(cut is not None, "cut is an ISO time with its New York offset")
    if written is not None and cut is not None:
        need(cut < written, "cut is before written_at")
    model = r.get("written_by") == "model"
    fb = r.get("fallback")
    if model:
        need(fb is None, "a model edition has no fallback")
    else:
        need(isinstance(fb, dict) and fb.get("reason") in REASONS and fb.get("text") == REASONS.get(fb.get("reason")),
             "a code edition's fallback is {reason, text} with text REASONS[reason]")
        for k in ("opener", "few_stories_note"):
            need(r.get(k) is None, f"a code edition's {k} is null")
        for k in ("stories", "quick_hits", "sources"):
            need(r.get(k) == [], f"a code edition's {k} is []")
    need(r.get("reading_minutes") == reading_minutes(r), "reading_minutes is not reading_minutes(render)")
    need(isinstance(r.get("day_brief_exists"), bool), "day_brief_exists must be a bool")
    td, closed = r.get("trading_day"), r.get("closed")
    need(isinstance(td, bool), "trading_day must be a bool")
    if td:
        need(closed is None, "closed is null on a trading day")
    else:
        ok = isinstance(closed, dict) and closed.get("reason") in CLOSED_TEXT
        need(ok, "closed must be {reason, holiday_name, text} on a closed day")
        if ok:
            want = CLOSED_TEXT[closed["reason"]].format(name=closed.get("holiday_name"))
            need(closed.get("text") == want, "closed.text must be CLOSED_TEXT for its reason")
            need((closed["reason"] == "holiday") == bool(closed.get("holiday_name")), "holiday_name on holidays only")

    sources = r.get("sources") or []
    for i, s in enumerate(sources, 1):
        need(s.get("n") == i, f"sources[{i - 1}].n must be {i}")
        need(urlparse(s.get("url") or "").scheme in ("http", "https"), f"source {i}: url must be http(s)")
        need(s.get("precision") in (*PRECISIONS, None), f"source {i}: precision {s.get('precision')!r}")
        need((s.get("precision") is None) == (s.get("published_at") is None),
             f"source {i}: published_at is null exactly when precision is")
        need(isinstance(s.get("background"), bool), f"source {i}: background must be a bool")
        if s.get("precision") is not None:
            w = _when(s.get("published_at"), s["precision"])
            need(w is not None, f"source {i}: published_at is not in its precision's form")
            if w is not None and written is not None:
                need(w <= (written.date() if s["precision"] == "day" else written),
                     f"source {i}: published_at is after written_at")
        w = _when(s.get("published_at"), s.get("precision")) if s.get("precision") is not None else None
        before = w is not None and cut is not None and w < (cut.date() if s["precision"] == "day" else cut)
        if s.get("background"):
            need(s.get("precision") is not None, f"source {i}: a background source has a time")
            if w is not None and cut is not None:
                need(before, f"source {i}: background is before cut")
        else:
            need(not before, f"source {i}: published before cut, so it is background")
        for k in ("publisher", "title", "gist"):
            need(isinstance(s.get(k), str) and bool(s[k]) or k == "gist" and s.get(k, "") is None,
                 f"source {i}: {k} missing")

    def paras(where: str, ps, may_cite: bool = True) -> list[int]:
        ok = isinstance(ps, list) and all(isinstance(p, list) and p for p in ps)
        need(ok, f"{where}: a list of non-empty paragraphs")
        if not ok:
            return []
        for p in ps:
            for seg in p:
                if not isinstance(seg, dict) or not isinstance(seg.get("text"), str):
                    bad.append(f"{where}: a segment is {{text, ...}}")
                elif "[?]" in seg["text"]:
                    # brief.render marks a reference it could not resolve with [?]; the page never prints one
                    bad.append(f"{where}: a segment holds [?], an unresolved reference")
                elif "ref" in seg or "format" in seg or "value" in seg or "path" in seg:
                    good = (seg.get("format") == "source" and seg.get("path") == "source" and type(seg.get("value")) is int
                            and 1 <= seg["value"] <= len(sources) and seg.get("ref") == f"{{{{source:{seg['value']}}}}}"
                            and seg.get("text") == f"[{seg['value']}]")
                    need(good, f"{where}: {seg.get('ref')!r} is not a citation of a stored source")
        cited = _cited(ps)
        if not may_cite:
            need(not cited, f"{where}: never cites")
        return cited

    cited: list[int] = []
    opener_cited = paras("opener", r["opener"]) if r.get("opener") is not None else []
    for p in r.get("opener") or []:
        for seg in p if isinstance(p, list) else []:
            need(not (isinstance(seg, dict) and "ref" not in seg and re.search(r"\d", str(seg.get("text", "")))),
                 "opener: no digits in its plain text")
    cited += opener_cited

    rows = (r.get("markets") or {}).get("rows")
    need(isinstance(rows, list) and all(isinstance(x, dict) and x.get("id") for x in rows), "markets.rows")
    row_names = {x["id"]: x.get("name") for x in rows or [] if isinstance(x, dict)}
    m = r.get("markets") or {}
    need(isinstance(m.get("basis_date"), str) and bool(_DATE.match(m["basis_date"])), "markets.basis_date")
    need(m.get("basis_label") == basis_label(m.get("basis_date")) if m.get("basis_date") else False,
         "markets.basis_label must be basis_label(basis_date)")

    ag = r.get("agenda") or {}
    items, nxt = ag.get("items"), ag.get("next")
    need(isinstance(items, list) and isinstance(nxt, list), "agenda.items and agenda.next are lists")
    keys = [i.get("key") for i in items or []]
    need(len(keys) == len(set(keys)) and all(keys), "agenda item keys are unique and set")
    times = [i.get("time_et") for i in items or []]
    need(all(t is None or _HHMM.match(t) for t in times), "agenda time_et is HH:MM or null")
    timed = [t for t in times if t]
    need(timed == sorted(timed) and times[:len(timed)] == timed, "agenda items in time order, untimed last")
    for i in items or []:
        need(i.get("kind") in AGENDA_KINDS, f"agenda {i.get('key')}: kind")
        need(i.get("earnings_timing") in (*EARNINGS_TIMING.values(), None), f"agenda {i.get('key')}: earnings_timing")
        need(i.get("kind") == "earnings" or i.get("earnings_timing") is None,
             f"agenda {i.get('key')}: earnings_timing on earnings only")
        e = i.get("expectation")
        need(e is None or (isinstance(e, dict) and e.get("basis") in BASES and isinstance(e.get("basis_label"), str)),
             f"agenda {i.get('key')}: expectation is null or {{value, unit, basis, basis_label, text}}")
        if isinstance(e, dict):
            v = e.get("value")
            number = type(v) in (int, float) and math.isfinite(v)
            need(v is None or number, f"agenda {i.get('key')}: expectation.value is a number or null")
            if v is None:
                need(e.get("text") is None, f"agenda {i.get('key')}: expectation.text is null when value is")
            elif number:
                need(isinstance(e.get("text"), str) and e["text"] != ""
                     and e["text"] == expectation_text(v, e.get("unit")),
                     f"agenda {i.get('key')}: expectation.text is expectation_text(value, unit)")
    need(isinstance(ag.get("is_today"), bool), "agenda.is_today must be a bool")
    if isinstance(td, bool) and isinstance(nxt, list):
        need(len(nxt) <= NEXT_DAYS[td], f"agenda.next lists at most {NEXT_DAYS[td]} days")
    need(all(isinstance(n.get("day"), str) and _DATE.match(n["day"]) for n in nxt or []), "agenda.next day")

    stories = r.get("stories") or []
    need(len(stories) <= MAX_STORIES, f"at most {MAX_STORIES} stories")
    if model:
        need(len(stories) >= 1, "a model edition has at least one story")
        need(r.get("few_stories_note") == few_stories(len(stories)), "few_stories_note must be few_stories(count)")
    need([s.get("key") for s in stories] == [f"s{i}" for i in range(1, len(stories) + 1)], "story keys s1..sN")
    why_only: set[int] = set()
    fresh_cited: set[int] = set()
    for s in stories:
        w = f"stories.{s.get('key')}"
        t = s.get("tag") or {}
        need(t.get("key") in TAGS and t.get("label") == TAGS.get(t.get("key")), f"{w}: tag")
        need(isinstance(s.get("headline"), str) and s["headline"] and not re.search(r"\d", s["headline"]),
             f"{w}: headline is text with no digits")
        wh = paras(f"{w}.what_happened", s.get("what_happened"))
        need(bool(wh), f"{w}: what_happened cites a source")
        for n in wh:
            if 1 <= n <= len(sources):
                src = sources[n - 1]
                need(src.get("precision") is not None, f"{w}: what_happened cites source {n}, which has no time")
                t = _when(src.get("published_at"), src.get("precision"))
                if t is not None and cut is not None:
                    need(t > (cut.date() if src["precision"] == "day" else cut),
                         f"{w}: what_happened cites source {n}, which is not fresh (after cut)")
        fresh_cited.update(wh)
        state = s.get("why_state")
        need(state in WHY_STATES, f"{w}: why_state")
        if state == "reported":
            why_only.update(set(paras(f"{w}.why", s.get("why"))) - set(wh))
            need(s.get("unexplained_text") is None, f"{w}: unexplained_text is null when reported")
        elif state == "unexplained":
            need(s.get("why") is None and s.get("unexplained_text") == UNEXPLAINED_TEXT,
                 f"{w}: unexplained means why null and unexplained_text UNEXPLAINED_TEXT")
        rd = s.get("reading")
        if rd is not None:
            need(rd.get("label") == READING_LABEL, f"{w}: reading.label")
            paras(f"{w}.reading", rd.get("paragraphs"), may_cite=False)
        ch = s.get("chain") or {}
        ct = ch.get("cause_type") or {}
        need(ct.get("key") in CAUSE_LABELS and ct.get("label") == CAUSE_LABELS.get(ct.get("key")), f"{w}: cause_type")
        need(all(v.get("key") in VIA_LABELS and v.get("label") == VIA_LABELS[v["key"]] for v in ch.get("via") or []),
             f"{w}: via")
        paras(f"{w}.chain.channel", ch.get("channel"), may_cite=False)
        need(all(mv.get("key") in row_names and mv.get("label") == row_names[mv["key"]] for mv in ch.get("moved") or []),
             f"{w}: chain.moved keys are markets row ids with their names")
        need(all({"id", "version", "statement"} <= set(p) for p in s.get("principles") or []), f"{w}: principles")
        if "watch" in s:
            wt = s["watch"] or {}
            need(wt.get("key") in keys, f"{w}: watch.key must be an agenda item's key")
            need(isinstance(wt.get("label"), str) and (wt.get("time_et") is None or _HHMM.match(wt["time_et"])),
                 f"{w}: watch is {{key, label, time_et}}")
        cited += wh + ([] if state != "reported" else _cited(s.get("why")))

    hits = r.get("quick_hits") or []
    hit_cited: set[int] = set()
    need(len(hits) <= MAX_QUICK_HITS, f"at most {MAX_QUICK_HITS} quick hits")
    for j, h in enumerate(hits):
        c = paras(f"quick_hits[{j}]", h.get("paragraphs"))
        need(len(set(c)) == 1, f"quick_hits[{j}]: cites exactly one source")
        if len(set(c)) == 1 and 1 <= c[0] <= len(sources):
            need(h.get("undated") == (sources[c[0] - 1].get("precision") not in TIMED),
                 f"quick_hits[{j}]: undated exactly when its source has no time")
        cited += c
        hit_cited.update(c)

    for i, s in enumerate(sources, 1):
        need(i in cited, f"source {i} is never cited")
        if s.get("background"):
            need(i in why_only and i not in fresh_cited | hit_cited | set(opener_cited),
                 f"source {i}: background only for a source cited by a why alone")
    need(isinstance(r.get("removed"), list), "removed is a list")
    return bad
