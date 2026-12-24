"""When a cited page became public, as code alone can tell, and whether that is after the cut.

Code derives every time; the model's typed time is never used (v1 shows none of it). The signals for one URL:

  day signals    the search result's page_age when it is a date (send.page_date); "N days ago" read against the
                 research call's start (New York date); the date in the link's path (brief.render.link_date)
  timed signals  "N minutes/hours ago" read against the research call's start (hour precision); a Fed feed's
                 pubDate for the same URL (minute precision, authoritative); another lead's time for the same URL
                 (hour precision, never authoritative)

Leads match a URL only by exact equality after lead_url (scheme and host lower-cased, a trailing slash dropped,
utm_* parameters removed).

A lead's time before the cut is not used at all: a lead only ever makes a URL fresh, never stale.

Status against the cut (the close of the last session before the edition's date), the planner's final rule:
  - STALE WINS: any day signal dated before the cut's date, or a timed signal before the cut, makes the source
    "before" (it may back a why only, as background), whatever any other signal says;
  - else a timed signal (the authoritative one first) at or after the cut makes it "fresh";
  - else a day signal dated at least DAY_ONLY_MIN_GAP days after the cut's date makes it "fresh" (day precision);
    DAY_ONLY_MIN_GAP None: day-only is never fresh;
  - else it is "ambiguous" (day-only on the cut's own date, or no signal at all: precision null). An ambiguous
    source backs only a quick hit, which the page marks undated.
A signal later than written_at is ignored (a page cannot be dated after the edition that cites it).
"""

from __future__ import annotations

import re
from datetime import date, timedelta
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import pandas as pd

from .. import clock
from ..brief.render import link_date
from ..brief.send import page_date

DAY_ONLY_MIN_GAP: int | None = 1   # +1 (the default), 2, or None: three modes, one switch (the planner)
_REL = re.compile(r"^\s*(\d+)\s+(minute|min|hour|hr|day)s?\s+ago\s*$", re.IGNORECASE)


def lead_url(u: str) -> str:
    """The one normalisation a lead's URL is matched with: scheme and host lower-cased, a trailing slash dropped,
    utm_* parameters removed. Its own function (not validate.norm_url): a lead may only ever match exactly."""
    p = urlsplit(str(u or "").strip())
    q = urlencode([(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not k.lower().startswith("utm_")])
    path = p.path[:-1] if p.path.endswith("/") and len(p.path) > 1 else p.path
    return urlunsplit((p.scheme.lower(), p.netloc.lower(), path, q, p.fragment))


def relative(page_age, started) -> tuple[pd.Timestamp | date, str] | None:
    """"5 hours ago" -> (a time, "hour"); "2 days ago" -> (a New York date, "day"); None otherwise."""
    m = _REL.match(page_age) if isinstance(page_age, str) else None
    if not m or started is None:
        return None
    n, unit = int(m.group(1)), m.group(2).lower()
    t = pd.Timestamp(started).tz_convert(clock.EASTERN)
    if unit in ("minute", "min"):
        return (t - pd.Timedelta(minutes=n)).floor("min"), "hour"
    if unit in ("hour", "hr"):
        return (t - pd.Timedelta(hours=n)).floor("min"), "hour"
    return (t.date() - timedelta(days=n)), "day"


def derive(url: str, page_ages: list, started, leads: list[dict] | None, written_at) -> dict:
    """{published_at, precision, signals, timed, days} for one cited URL. `page_ages`: every page_age its search
    results gave. `leads`: [{url, at (ISO), authoritative}]."""
    written = pd.Timestamp(written_at).tz_convert(clock.EASTERN)
    days: list[tuple[date, str]] = []
    timed: list[tuple[pd.Timestamp, str, str]] = []   # (time, precision, from)
    for pa in page_ages:
        d = page_date(pa)
        if d:
            days.append((date.fromisoformat(d), "page_age"))
        r = relative(pa, started)
        if r is not None:
            (timed.append((r[0], "hour", "relative")) if r[1] == "hour" else days.append((r[0], "relative_days")))
    ld = link_date(url)
    if ld:
        days.append((date.fromisoformat(ld), "link_date"))
    key = lead_url(url)
    for lead in leads or []:
        if lead.get("at") and lead_url(lead.get("url")) == key:
            t = pd.Timestamp(lead["at"])
            t = (t.tz_localize("UTC") if t.tzinfo is None else t).tz_convert(clock.EASTERN).floor("min")
            timed.append((t, "minute" if lead.get("authoritative") else "hour",
                          "fed_feed" if lead.get("authoritative") else "lead"))
    days = [(d, w) for d, w in days if d <= written.date()]
    timed = [(t, p, w) for t, p, w in timed if t <= written]
    return {"days": days, "timed": timed}


_DEFAULT = object()


def classify(sig: dict, cut, gap=_DEFAULT) -> dict:
    """{status: fresh | before | ambiguous, published_at, precision, why} from derive's signals (module docstring).
    `gap`: DAY_ONLY_MIN_GAP unless given (None: day-only is never fresh)."""
    gap = DAY_ONLY_MIN_GAP if gap is _DEFAULT else gap
    cut = pd.Timestamp(cut).tz_convert(clock.EASTERN)
    cd = cut.date()
    days = sig["days"]
    # A lead's time only ever marks a URL fresh, never stale (the reviewer's limits): one before the cut is unused.
    timed = [x for x in sig["timed"] if x[2] == "relative" or x[0] >= cut]
    stale_days = sorted(d for d, _ in days if d < cd)
    stale_times = sorted(t for t, _, _ in timed if t < cut)
    if stale_days:
        return {"status": "before", "published_at": stale_days[0].isoformat(), "precision": "day",
                "why": "a day signal is before the cut's date (stale wins)"}
    if stale_times:
        t = stale_times[0]
        return {"status": "before", "published_at": t.isoformat(timespec="seconds"),
                "precision": next(p for tt, p, _ in timed if tt == t), "why": "a timed signal is before the cut"}
    if timed:
        rank = {"fed_feed": 0, "relative": 1, "lead": 2}
        t, p, w = min(timed, key=lambda x: (rank[x[2]], x[0]))
        return {"status": "fresh", "published_at": t.isoformat(timespec="seconds"), "precision": p,
                "why": f"timed ({w}) at or after the cut"}
    if days:
        d = min(d for d, _ in days)
        ok = gap is not None and d >= cd + timedelta(days=gap)
        return {"status": "fresh" if ok else "ambiguous", "published_at": d.isoformat(), "precision": "day",
                "why": "day-only " + ("after the cut's date" if ok else "on the cut's own date, or within the gap")}
    return {"status": "ambiguous", "published_at": None, "precision": None, "why": "no date code can read"}
