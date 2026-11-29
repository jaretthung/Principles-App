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
