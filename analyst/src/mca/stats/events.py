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
        # The bars are raw: their base is the adjusted base on the reacting session's own basis, i.e. the raw close
        # of that session / (1 + its adjusted return), written as adjusted base x stored close / adj_close of the
        # reacting session's row (the reviewer's root fix, 2026-12-05). The factor is exactly 1.0 on the night the
        # session is saved, so a same-night value is unchanged to the bit; after a later split or dividend it keeps
        # a re-analysis from measuring raw bars against a re-based close. r_close and r_next_day are ratios of
        # adjusted closes and need no basis.
        f = (p.session_basis.get(t) or {}).get(p.dates[react_pos], 1.0) if bars is not None else 1.0
        rows.append({
            "event_id": event.get("id"), "event_key": event.get("event_key"), "date": pd.Timestamp(event["date"]).date(),
            "ticker": t, "timing": when,
            "r_30m": _intraday_30m(bars, event_ts, when, base if f == 1.0 else base * f),
            "r_close": float(close_r) if np.isfinite(close_r) else np.nan,
            "r_next_day": float(next_r) if np.isfinite(next_r) else np.nan,
        })
    return rows


def closes_on(p: Panel, event: dict) -> list[pd.Timestamp]:
    """The sessions whose closes end the event's windows: the reacting session (30m and close) and the
    one after it (next_day). Before or during the session the event's own day reacts; after the close,
    the next session."""
    sp = _session_positions(p.dates, event["date"], timing(event.get("time_et")))
    if sp is None:
        return []
    return [p.dates[i] for i in (sp[1], sp[1] + 1) if i < len(p.dates)]


def todays_reactions(p: Panel, asof) -> pd.DataFrame:
    """Reactions for the events with a window that closes today: an event before or during today's session
    (its 30m and close windows), one before or during the prior session (its next_day window), and one after
    the prior session's close (its close window) or the close before that (its next_day window). An event
    whose windows all closed earlier belongs to those days' packs, not today's."""
    ev = p.events
    if ev.empty:
        return pd.DataFrame()
    asof = pd.Timestamp(asof).normalize()
    pos = p.dates.searchsorted(asof)
    lo = p.dates[max(0, pos - 2)]
    d = pd.to_datetime(ev["date"]).dt.normalize()
    rows: list[dict] = []
    for e in ev[(d >= lo) & (d <= asof)].to_dict("records"):
        if asof in closes_on(p, e):
            rows += reactions_for(p, e)
    return pd.DataFrame(rows)


R30_REBASED = "r_30m_rebased"   # the page prints r_30m_reason; it never matches on the text


def no_30m(reactions: pd.DataFrame, rebased: dict[str, str]) -> pd.DataFrame:
    """A run for a past day: a name re-based for a split or dividend dated after the day gets no 30-minute
    reaction. Its bars and its adjusted prior close may be on two bases (the provider's basis for a past
    day's 5-minute bars is not documented), so r_30m is empty, with r_30m_reason_key and r_30m_reason on
    that row only. r_close and r_next_day are adjusted closes on one basis and stay."""
    if reactions.empty or not rebased or "ticker" not in reactions.columns:
        return reactions
    hit = reactions["ticker"].isin(list(rebased))
    if not hit.any():
        return reactions
    out = reactions.copy()
    out.loc[hit, "r_30m"] = np.nan
    out["r_30m_reason_key"] = None
    out["r_30m_reason"] = None
    for i in out.index[hit]:
        t = out.at[i, "ticker"]
        out.at[i, "r_30m_reason_key"] = R30_REBASED
        out.at[i, "r_30m_reason"] = (f"{t}: no 30-minute reaction on a run for a past day: a split or dividend "
                                     "dated after the day was found, so the bars and the prior close may be on "
                                     "different bases")
    return out


def record(r: dict) -> dict:
    """A reactions row for the pack: the r_30m reason keys only on the rows they apply to (no_30m)."""
    if "r_30m_reason_key" not in r or isinstance(r.get("r_30m_reason_key"), str):
        return r
    return {k: v for k, v in r.items() if k not in ("r_30m_reason_key", "r_30m_reason")}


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
