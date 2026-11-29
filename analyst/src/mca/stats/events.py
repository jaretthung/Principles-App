"""The event log: how a fixed panel of assets reacted to each scheduled event.

Every event is recorded whether or not anything was flagged. An event that
should have mattered and did not is information.

Reaction windows, measured from the last close before the event:
  30m       30 minutes after the event (needs intraday bars; for a
            pre-market release, the first 30 minutes of trading)
  close     the close of the first session that traded on the news
  next_day  the close of the session after that
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..panel import Panel

REACTION_PANEL = ["SPY", "QQQ", "IWM", "SOXX", "TLT", "HYG", "UUP", "GLD", "USO"]
OPEN, CLOSE = pd.Timedelta(hours=9, minutes=30), pd.Timedelta(hours=16)


def timing(time_et: str | None) -> str:
    """'pre' before the open, 'during' in the session, 'post' after the close, 'unknown'."""
    if not time_et or not isinstance(time_et, str):
        return "unknown"
    t = time_et.strip().lower()
    if t in ("bmo", "before open", "pre"):
        return "pre"
    if t in ("amc", "after close", "post"):
        return "post"
    try:
        td = pd.to_timedelta(t + (":00" if t.count(":") == 1 else ""))
    except ValueError:
        return "unknown"
    if td < OPEN:
        return "pre"
    if td >= CLOSE:
        return "post"
    return "during"


def _session_positions(dates: pd.DatetimeIndex, event_date, when: str) -> tuple[int, int] | None:
    """(position of base close, position of first reacting close)."""
    d = pd.Timestamp(event_date).normalize()
    pos = dates.searchsorted(d)
    if when == "post":
        if pos >= len(dates) or dates[pos] != d:
            return None
        return pos, pos + 1
    # pre / during / unknown: the event day's session reacts, base is the prior close.
    if pos == 0 or pos >= len(dates) or dates[pos] != d:
        return None
    return pos - 1, pos


def _intraday_30m(bars: pd.DataFrame | None, event_ts: pd.Timestamp | None, when: str, base_close: float) -> float:
    if bars is None or bars.empty or base_close is None or not np.isfinite(base_close):
        return np.nan
    b = bars.sort_index()
    if when == "pre":
        target = b.index[0].normalize() + OPEN + pd.Timedelta(minutes=30)
    elif when == "during" and event_ts is not None:
        target = event_ts + pd.Timedelta(minutes=30)
    else:
        return np.nan
    after = b[b.index <= target]
    if after.empty:
        return np.nan
    return float(after["close"].iloc[-1] / base_close - 1)


def reactions_for(p: Panel, event: dict, panel_tickers: list[str] | None = None) -> list[dict]:
    """One row per panel asset for one event. Windows not closed yet are left empty."""
    tickers = [t for t in (panel_tickers or REACTION_PANEL) if p.has(t)]
    when = timing(event.get("time_et"))
    sp = _session_positions(p.dates, event["date"], when)
    if sp is None:
        return []
    base_pos, react_pos = sp
    n = len(p.dates)
    event_ts = None
    if event.get("time_et") and when == "during":
        event_ts = pd.Timestamp(event["date"]).normalize() + pd.to_timedelta(str(event["time_et"]) + ":00")
    rows = []
    for t in tickers:
        c = p.close[t]
        base = c.iloc[base_pos]
        close_r = c.iloc[react_pos] / base - 1 if react_pos < n else np.nan
        next_r = c.iloc[react_pos + 1] / base - 1 if react_pos + 1 < n else np.nan
        bars = p.intraday.get(t) if react_pos < n else None
        if bars is not None:  # only the reacting session's own bars, whatever else the panel holds
            bars = bars[bars.index.normalize() == p.dates[react_pos]]
            bars = bars if len(bars) else None
        rows.append({
            "event_id": event.get("id"), "event_key": event.get("event_key"), "date": pd.Timestamp(event["date"]).date(),
            "ticker": t, "timing": when,
            "r_30m": _intraday_30m(bars, event_ts, when, base),
            "r_close": float(close_r) if np.isfinite(close_r) else np.nan,
            "r_next_day": float(next_r) if np.isfinite(next_r) else np.nan,
        })
    return rows


def todays_reactions(p: Panel, asof) -> pd.DataFrame:
    """Reactions for events whose windows touch today: today's events and the prior session's."""
    ev = p.events
    if ev.empty:
        return pd.DataFrame()
    asof = pd.Timestamp(asof).normalize()
    pos = p.dates.searchsorted(asof)
    lo = p.dates[max(0, pos - 2)]
    ev = ev[(pd.to_datetime(ev["date"]).dt.normalize() >= lo) & (pd.to_datetime(ev["date"]).dt.normalize() <= asof)]
    rows: list[dict] = []
    for e in ev.to_dict("records"):
        rows += reactions_for(p, e)
    return pd.DataFrame(rows)


def reaction_table(reactions: pd.DataFrame, events: pd.DataFrame, window: str = "r_close") -> pd.DataFrame:
    """The reference book: typical response per event type and surprise direction.

    Rows: event_key x surprise sign x ticker; values: median reaction, share
    up, and n. Events with no consensus are grouped as surprise 'unknown'.
    """
    if reactions.empty:
        return pd.DataFrame()
    e = events.copy()
    if {"actual", "expected"} <= set(e.columns):
        diff = e["actual"].astype(float) - e["expected"].astype(float)
        e["surprise"] = np.where(diff.isna(), "unknown", np.where(diff > 0, "above", np.where(diff < 0, "below", "inline")))
    else:
        e["surprise"] = "unknown"
    m = reactions.merge(e[["id", "surprise"]], left_on="event_id", right_on="id", how="left")
    m["surprise"] = m["surprise"].fillna("unknown")
    g = m.dropna(subset=[window]).groupby(["event_key", "surprise", "ticker"])[window]
    out = pd.DataFrame({"median": g.median(), "share_up": g.apply(lambda v: (v > 0).mean()), "n": g.size()})
    return out.reset_index()
