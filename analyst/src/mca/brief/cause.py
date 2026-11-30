"""Does a claimed cause come before the move it is said to explain?

A brief must not say "X fell on news Y" when most of the fall happened before
Y was public. A draft card may give the cause's time as structured data
(`cause_time`), never in prose:

- {"event": "<event_key>"}: a scheduled event in the pack, today's
  (`events_today`) or the prior trading day's (`events_prior`). Its time comes
  from the calendar ("08:30", "bmo" before the open, "amc" after the close);
  with no time, the event is known to the day only.
- {"source": N, "at": "...", "precision": "minute" | "day"}: when cited source
  N made the cause public. Minute precision needs a time with its zone; if the
  source gives only a date, precision is "day". Never a search result's page age.

The verdict compares that time with the card's timing (stats/timing.py) and the
session in the pack:

- after_close: the cause came after today's close, or on a later day; it can
  never explain today's move.
- stale: the cause was public before the prior close: why did the price move
  today and not then?
- a cause before today's open (overnight, the previous evening, a weekend):
  fits if the overnight share of the move is at least `fits_after`; otherwise
  unclear (most of the move came hours after the open).
- a cause during the session: too_late if the move was mostly overnight
  (overnight share at least `fits_after`) or if `too_late_done` of it was in
  place by the cause's time; fits if at least `fits_after` came after it;
  unclear between. The cause's time is moved `slack_bars` bars earlier first.
- unchecked: no cause_time, the card's timing is not "ok" (unavailable, a move
  too small to time, or a check that is not about one price move), or the
  cause is known only to the day and that day is today or the prior trading day.

The validator turns too_late and after_close into errors when the basis is
"reported" (warnings when "inferred"); unclear, unchecked and stale are
warnings, carried on the rendered card. Every cut-off is in timing.RULES.
"""

from __future__ import annotations

import re

import pandas as pd

from .. import clock
from ..stats.timing import RULES, Rules

VERDICTS = ("fits", "too_late", "unclear", "unchecked", "stale", "after_close")
_HHMM = re.compile(r"^\d{1,2}:\d{2}$")


def _events(pack: dict) -> dict[str, dict]:
    out = {}
    for e in [*(pack.get("events_prior") or []), *(pack.get("events_today") or [])]:
        if e.get("event_key"):
            out[str(e["event_key"])] = e  # today's wins when a key is on both days
    return out


def event_keys(pack: dict) -> list[str]:
    return sorted(_events(pack))


def resolve(ct: dict | None, pack: dict, sources: list[dict]) -> tuple[dict | None, str | None]:
    """A draft's cause_time as {"from", "label", "precision", "at" (ISO with zone) or "date"}, or a problem."""
    if ct is None:
        return None, None
    if not isinstance(ct, dict):
        return None, "cause_time must be an object"
    if "event" in ct:
        ev = _events(pack).get(str(ct["event"]))
        if ev is None:
            return None, f"no event {ct['event']!r} today or on the prior trading day"
        day = pd.Timestamp(ev["date"]).normalize()
        label = f"{ev.get('name') or ct['event']} ({ct['event']})"
        tm = str(ev.get("time_et") or "").strip().lower()
        if _HHMM.match(tm):
            h, m = (int(x) for x in tm.split(":"))
            return {"from": "event", "label": label, "precision": "minute",
                    "at": clock.iso(day + pd.Timedelta(hours=h, minutes=m))}, None
        if tm == "bmo":
            return {"from": "event", "label": label, "precision": "before_open", "date": day.date().isoformat()}, None
        if tm == "amc":
            return {"from": "event", "label": label, "precision": "after_close", "date": day.date().isoformat()}, None
        return {"from": "event", "label": label, "precision": "day", "date": day.date().isoformat()}, None
    n, at, prec = ct.get("source"), ct.get("at"), ct.get("precision")
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= len(sources):
        return None, f"cause_time.source must be a source number from 1 to {len(sources)}"
    if prec not in ("minute", "day"):
        return None, "cause_time.precision must be 'minute' or 'day'"
    try:
        t = pd.Timestamp(str(at))
    except (ValueError, TypeError):
        return None, f"cause_time.at {at!r} is not a date or time"
    label = f"source {n}"
    if prec == "minute":
        if t.tzinfo is None:
            return None, f"cause_time.at {at!r} has no zone; give one (e.g. -05:00), or precision 'day'"
        return {"from": "source", "source": n, "label": label, "precision": "minute", "at": clock.iso(t)}, None
    d = clock.eastern(t).normalize() if t.tzinfo else t.normalize()
    return {"from": "source", "source": n, "label": label, "precision": "day", "date": d.date().isoformat()}, None


# A move's timing status, as a reader is told it (a reason never names a field or a status code).
STATUS_WORDS = {"small_move": "the move was too small to time", "unavailable": "the move's timing is not available"}


def _verdict(v: str, reason: str, cause: dict | None, **kw) -> dict:
    return {"verdict": v, "reason": reason, "cause": cause, **kw}


def fit(cause: dict | None, timing: dict | None, pack: dict, rules: Rules = RULES) -> dict:
    """The cause_fit verdict for one card (see the module docstring)."""
    if cause is None:
        return _verdict("unchecked", "no time was given for the cause, so its timing was not checked", None)
    day = pd.Timestamp(pack["date"]).normalize()
    o, c = (clock.eastern(x) for x in clock.session(day))
    sess = pack.get("session") or {}
    prior_close = pd.Timestamp(sess["prior_close"]) if sess.get("prior_close") else None
    prior_day = pd.Timestamp(sess["prior_date"]) if sess.get("prior_date") else None

    # Where the cause falls: after the close, before the prior close, before the open, in the session.
    prec = cause["precision"]
    t = pd.Timestamp(cause["at"]) if "at" in cause else None
    d = pd.Timestamp(cause["date"]) if "date" in cause else None
    if prec == "after_close":
        where = "after" if d >= day else ("before_open" if prior_day is None or d >= prior_day else "stale")
    elif prec == "before_open":
        where = "after" if d > day else ("before_open" if d == day else "stale")
    elif prec == "day":
        if d > day:
            where = "after"
        elif d == day:
            return _verdict("unchecked", "the cause is dated today with no time, so it may be before or after the move",
                            cause)
        elif prior_day is not None and d < prior_day:
            where = "stale"
        elif prior_day is not None and d == prior_day:
            return _verdict("unchecked", "the cause is dated the prior trading day with no time, so it may be before "
                                         "or after that close", cause)
        else:
            where = "before_open"  # a weekend or holiday between the prior close and today
    else:
        where = ("after" if t >= c else "stale" if prior_close is not None and t <= prior_close
                 else "before_open" if t <= o else "session")

    if where == "after":
        return _verdict("after_close", "the cause came after today's close, so it cannot explain today's move", cause)
    if where == "stale":
        return _verdict("stale", "the cause was public before the prior close: why did the price move today and "
                                 "not then?", cause)
    if not timing or not timing.get("applicable"):
        why = (timing or {}).get("reason") or "the card has no timing"
        if (timing or {}).get("scope") == "day":   # the day's cause: its reason says it all
            return _verdict("unchecked", why, cause)
        return _verdict("unchecked", f"timing does not apply to this card ({why})", cause)
    if timing.get("status") != "ok":
        st = timing.get("status")
        said = STATUS_WORDS.get(st, "the move's timing could not be read")
        return _verdict("unchecked", f"{said}: {timing.get('reason')}" if timing.get("reason") else said, cause)

    overnight = float(timing["shares"]["overnight"])
    if where == "before_open":
        if overnight >= rules.fits_after:
            return _verdict("fits", f"a cause before the open, and {overnight:.0%} of the move came overnight", cause,
                            share_after=1.0, overnight=overnight)
        return _verdict("unclear", f"a cause before the open, but only {overnight:.0%} of the move came overnight; "
                                   "most of it came during the session", cause, share_after=1.0, overnight=overnight)
    if overnight >= rules.fits_after:
        return _verdict("too_late", f"{overnight:.0%} of the move came overnight, before a cause during the session",
                        cause, share_after=None, overnight=overnight)
    # During the session: the share in place at the cause's time, moved `slack_bars` bars earlier.
    at = t - pd.Timedelta(minutes=rules.slack_bars * rules.bar_minutes)
    curve = timing["curve"]
    times = [clock.eastern(day + pd.Timedelta(hours=int(x[:2]), minutes=int(x[3:]))) for x in curve["times"]]
    before = [s for tt, s in zip(times, curve["share"]) if tt <= at]
    done = float(before[-1]) if before else overnight
    after = 1 - done
    kw = {"share_before": done, "share_after": after, "overnight": overnight}
    if done >= rules.too_late_done:
        return _verdict("too_late", f"{done:.0%} of the move was in place before the cause", cause, **kw)
    if after >= rules.fits_after:
        return _verdict("fits", f"{after:.0%} of the move came after the cause", cause, **kw)
    return _verdict("unclear", f"{after:.0%} of the move came after the cause", cause, **kw)
