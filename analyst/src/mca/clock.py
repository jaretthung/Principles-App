"""US/Eastern time, converted in one place.

prices_intraday stores each bar's start as a zone-less Eastern wall-clock time
(09:30 means 9:30 in New York, whether daylight saving is on or not). Two
conversions cross that boundary, and both live here:

- `wallclock(epoch_seconds)`: a vendor's UTC timestamps to the stored form;
- `eastern(ts)`: a stored time to a time with its zone, for anything a reader
  or another program sees (`iso` writes it as text, e.g.
  2026-03-09T10:05:00-04:00).

The regular session is 9:30 to 16:00, or to 13:00 on the exchange's early-close
days (`session_close`).
"""

from __future__ import annotations

from datetime import date, time, timedelta

import pandas as pd

EASTERN = "America/New_York"
OPEN = time(9, 30)
CLOSE = time(16, 0)
EARLY_CLOSE = time(13, 0)


def wallclock(epoch_seconds) -> pd.Series:
    """UTC epoch seconds to zone-less Eastern wall-clock times (the stored form)."""
    s = pd.to_datetime(pd.Series(epoch_seconds), unit="s", utc=True)
    return s.dt.tz_convert(EASTERN).dt.tz_localize(None)


def eastern(ts) -> pd.Timestamp:
    """A stored wall-clock time (or any time with a zone) as a Timestamp in New York time."""
    t = pd.Timestamp(ts)
    return t.tz_convert(EASTERN) if t.tzinfo else t.tz_localize(EASTERN)


def iso(ts) -> str:
    return eastern(ts).isoformat()


def _thanksgiving(year: int) -> date:
    nov1 = date(year, 11, 1)
    return nov1 + timedelta(days=(3 - nov1.weekday()) % 7 + 21)


def is_half_day(day) -> bool:
    """NYSE early closes (13:00): the day after Thanksgiving, and July 3 and December 24
    when they fall Monday to Thursday (on a Friday the exchange is shut for the holiday)."""
    d = pd.Timestamp(day).date()
    if not is_trading_day(d):   # a holiday, a weekend or a one-off closure has no session at all
        return False
    if d == _thanksgiving(d.year) + timedelta(days=1):
        return True
    return (d.month, d.day) in ((7, 3), (12, 24)) and d.weekday() <= 3


def session_close(day) -> time:
    return EARLY_CLOSE if is_half_day(day) else CLOSE


def session(day) -> tuple[pd.Timestamp, pd.Timestamp]:
    """The regular session's open and close as stored wall-clock times."""
    d = pd.Timestamp(day).normalize()
    c = session_close(d)
    return (d + pd.Timedelta(hours=OPEN.hour, minutes=OPEN.minute),
            d + pd.Timedelta(hours=c.hour, minutes=c.minute))


# ------------------------------------------------------------- NYSE calendar
# One-off closures (September 11, national days of mourning, Hurricane Sandy), beside the
# rules below. `mca calendar` found these rules agree with every stored SPY date from 2000.
SPECIAL_CLOSURES = frozenset({
    date(2001, 9, 11), date(2001, 9, 12), date(2001, 9, 13), date(2001, 9, 14), date(2004, 6, 11), date(2007, 1, 2), date(2012, 10, 29), date(2012, 10, 30),
    date(2018, 12, 5), date(2025, 1, 9),
})


def _easter(year: int) -> date:
    """Gregorian Easter Sunday (anonymous Gregorian algorithm)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    return date(year, month, (h + l - 7 * m + 114) % 31 + 1)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """The n-th `weekday` (Monday 0) of a month; n = -1 for the last."""
    if n > 0:
        first = date(year, month, 1)
        return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))
    nxt = date(year + (month == 12), month % 12 + 1, 1)
    last = nxt - timedelta(days=1)
    return last - timedelta(days=(last.weekday() - weekday) % 7)


def _observed(d: date) -> date:
    """A Saturday holiday is observed on the Friday, a Sunday one on the Monday."""
    return d - timedelta(days=1) if d.weekday() == 5 else d + timedelta(days=1) if d.weekday() == 6 else d


def nyse_holidays(year: int) -> set[date]:
    """Full-day NYSE closures in `year` (the exchange's current rules, plus SPECIAL_CLOSURES)."""
    out = {
        _nth_weekday(year, 1, 0, 3),   # Martin Luther King Jr. Day
        _nth_weekday(year, 2, 0, 3),   # Washington's Birthday
        _easter(year) - timedelta(days=2),  # Good Friday
        _nth_weekday(year, 5, 0, -1),  # Memorial Day
        _observed(date(year, 7, 4)),
        _nth_weekday(year, 9, 0, 1),   # Labor Day
        _thanksgiving(year),
        _observed(date(year, 12, 25)),
    }
    if date(year, 1, 1).weekday() != 5:  # New Year's on a Saturday is not moved back into December
        out.add(_observed(date(year, 1, 1)))
    if year >= 2022:
        out.add(_observed(date(year, 6, 19)))  # Juneteenth
    return out | {d for d in SPECIAL_CLOSURES if d.year == year}


def is_trading_day(day) -> bool:
    d = pd.Timestamp(day).date()
    return d.weekday() < 5 and d not in nyse_holidays(d.year)


def first_close_after(ts) -> date:
    """The session whose close is the first NYSE close strictly after `ts` (a time with a zone, or a zone-less
    New York time): a market view's start. Written before that day's close (16:00, or 13:00 on a half day),
    the view starts at that close; written at the close or after it, or on a day with no session, at the next
    session's close. So a view never starts at a close its writer could already see."""
    t = eastern(ts)
    d = t.tz_localize(None).normalize()
    while not is_trading_day(d) or t >= eastern(session(d)[1]):
        d += timedelta(days=1)
        t = max(t, eastern(d))   # any time on a later day is before that day's close
    return d.date()


def sessions_after(day, n: int) -> date:
    """The trading day `n` sessions after `day` (a view's closes_at is sessions_after(start, horizon))."""
    d = pd.Timestamp(day).date()
    for _ in range(n):
        d += timedelta(days=1)
        while not is_trading_day(d):
            d += timedelta(days=1)
    return d


def previous_trading_day(day) -> date:
    """The last NYSE trading day strictly before `day`."""
    d = pd.Timestamp(day).date() - timedelta(days=1)
    while not is_trading_day(d):
        d -= timedelta(days=1)
    return d
