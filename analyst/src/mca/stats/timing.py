"""When during the day a flagged move happened, from 5-minute bars.

A cause can only explain the part of a move that came after it. Before a
brief can say "shares fell after the 2 pm report", the pack has to say when
the fall happened. This module measures that, in code, per card; Phase 2's
validator compares it with the time of the claimed cause (`cause_fit`).

The move timed is close to close, from the prior close to today's official
close, and it equals the card's one-day return. The prior close is taken from
today's close and today's adjusted return, so a dividend or split lands in the
reference price, not in the overnight gap. Along the way:

- overnight: prior close to today's opening price;
- each 5-minute bar of the regular session, at the bar's end (its close);
- the official close, which includes the closing auction.

Each point is a share of the day's move: 0 at the prior close, 1 at the close.
From those points:

- `reached`: when 25%, 50% and 75% of the move was first in place, as an
  Eastern time with its zone, or "overnight" if it was in place at the open;
- `shares`: the part of the move in each stretch (overnight, first 30 minutes,
  rest of the morning to noon, afternoon, last 30 minutes). They add up to
  100%; a negative share is a stretch that went against the day's move;
- `path`: how far the price went the wrong way first (`against`) and how far
  past the close it went and gave back (`giveback`), as shares of the move,
  on 5-minute closes; `shape` is one_way, mixed or reversed;
- `curve`: the share in place at the open and at each bar's end, wall-clock
  HH:MM in `zone`, for the cause-fit rule (not for prose).

For own_way the flagged measure is the move beyond what the usual driver
predicts, so that is what is timed: the stock's path minus beta times the
driver's path (the fit's daily intercept is left out). Streak cards time
today's leg only.

Bars are never filled in. Missing or thin bars make the timing "unavailable"
with the reason; a move too small to time is "small_move": under a floor,
or under a quarter of the day's own range (a choppy day that ends near flat,
where shares of the net move would be noise). Every threshold,
including Phase 2's cause-fit cut-offs, is in RULES: they are first guesses.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .. import clock

TIMED_CHECKS = {"size", "own_way", "streak"}
NOT_TIMED = {
    "volume": "the flag is about trading volume, not a price move",
    "broken_pair": "the flag is about two instruments breaking their usual relationship, not one price move",
}
MARKET_WIDE = "the flag is about the market as a whole, not one instrument's price move"
PHASES = ("overnight", "first_30_minutes", "rest_of_morning", "afternoon", "last_30_minutes")


@dataclass(frozen=True)
class Rules:
    bar_minutes: int = 5
    min_coverage: float = 0.8           # share of the session's bars that must be there
    max_gap_minutes: int = 30           # longest stretch inside the session with no bar
    edge_minutes: int = 15              # first bar must start this close to the open, last end this close to the close
    min_move: float = 0.002             # a move under 0.2% ...
    min_move_vs_typical: float = 0.25   # ... or under a quarter of a typical day's move is too small to time
    min_move_vs_range: float = 0.25     # ... or under a quarter of the path's own high-to-low range (a choppy day)
    close_mismatch: float = 0.03        # last bar vs official close; beyond this the bars are not today's
    one_way_max: float = 0.25           # against and giveback both at most this: one_way
    reversed_min: float = 0.5           # against or giveback at least this: reversed
    # Phase 2, does the claimed cause fit (cause_fit)
    fits_after: float = 0.5             # at least this share of the move came after the cause: fits
    too_late_done: float = 0.75         # this share was done before the cause: too_late
    slack_bars: int = 1                 # the cause time is moved this many bars earlier


RULES = Rules()


def tickers_needed(cards: list[dict]) -> list[str]:
    """Instruments whose bars the timing needs: each card's instrument and each own_way driver."""
    out: dict[str, None] = {}
    for c in cards:
        if c.get("ticker"):
            out[c["ticker"]] = None
        if c.get("check") == "own_way":
            drv = ((c.get("lead") or {}).get("detail") or {}).get("driver")
            if drv:
                out[drv] = None
    return list(out)


def _unavailable(reason: str, **kw) -> dict:
    return {"applicable": True, "status": "unavailable", "reason": reason, "zone": clock.EASTERN, **kw}


def _path(day, sess: dict | None, ret: float | None, rules: Rules) -> tuple[pd.Series | None, str | None, int]:
    """Cumulative return from the prior close at the open, at each bar's end and at the close."""
    if sess is None or sess.get("bars") is None or len(sess["bars"]) == 0:
        return None, "no 5-minute bars stored", 0
    if ret is None or not np.isfinite(ret):
        return None, "no daily return for the day", 0
    close = sess.get("close")
    if close is None or not np.isfinite(close) or close <= 0:
        return None, "no daily close stored", 0
    o, c = clock.session(day)
    step = pd.Timedelta(minutes=rules.bar_minutes)
    b = sess["bars"]
    b = b[(b.index >= o) & (b.index < c)].sort_index()
    b = b[b["close"].notna()]
    expected = int((c - o) / step)
    if len(b) < rules.min_coverage * expected:
        return None, f"only {len(b)} of {expected} regular-session bars", 0
    starts = pd.DatetimeIndex(b.index)
    if starts[0] - o > pd.Timedelta(minutes=rules.edge_minutes):
        return None, f"the first bar starts at {starts[0]:%H:%M}", 0
    if c - (starts[-1] + step) > pd.Timedelta(minutes=rules.edge_minutes):
        return None, f"the bars end at {starts[-1] + step:%H:%M}", 0
    edges = pd.DatetimeIndex([o, *starts, c])
    gaps = (edges[1:] - edges[:-1]) / pd.Timedelta(minutes=1) - np.r_[0, [rules.bar_minutes] * len(starts)]
    gaps = np.asarray(gaps, dtype=float)
    if gaps.max() > rules.max_gap_minutes:
        k = int(gaps.argmax())
        return None, f"no bars for {gaps[k]:.0f} minutes after {edges[k] + (step if k else pd.Timedelta(0)):%H:%M}", 0
    if abs(b["close"].iloc[-1] / close - 1) > rules.close_mismatch:
        return None, "the last bar's price is far from the daily close; the bars may not be this day's", 0
    prior = close / (1 + ret)
    first_open = sess.get("open")
    if first_open is None or not np.isfinite(first_open) or first_open <= 0:
        first_open = float(b["open"].iloc[0])
    pts = {o: first_open / prior - 1}
    for s, px in zip(starts, b["close"]):
        pts[s + step] = px / prior - 1
    pts[c] = close / prior - 1  # the official close, auction included
    return pd.Series(pts).sort_index(), None, len(b)


def _at(s: pd.Series, t) -> float:
    """The last point at or before `t` (a stretch's boundary); never interpolated."""
    return float(s[s.index <= t].iloc[-1])


def _phase(t, o, c) -> str:
    if t <= o:
        return "overnight"
    if t <= o + pd.Timedelta(minutes=30):
        return "first_30_minutes"
    if t <= o.normalize() + pd.Timedelta(hours=12):
        return "rest_of_morning"
    if t <= c - pd.Timedelta(minutes=30):
        return "afternoon"
    return "last_30_minutes"


def summarise(day, path: pd.Series, rules: Rules = RULES) -> dict:
    """Reached, shares and path shape from a path of cumulative moves (prior close = 0)."""
    o, c = clock.session(day)
    move = float(path.iloc[-1])
    sh = path / move
    reached, when = {}, {}
    for q in (25, 50, 75):
        t = sh.index[(sh >= q / 100 - 1e-9).to_numpy().argmax()]  # tolerance: a share exactly on a quartile
        reached[f"p{q}"] = "overnight" if t <= o else clock.iso(t)
        when[f"p{q}"] = _phase(t, o, c)
    noon = o.normalize() + pd.Timedelta(hours=12)
    cuts = [o, o + pd.Timedelta(minutes=30), noon, c - pd.Timedelta(minutes=30), c]
    vals = [0.0] + [_at(sh, t) for t in cuts]
    shares = {name: vals[i + 1] - vals[i] for i, name in enumerate(PHASES)}
    against = max(0.0, -float(sh.min()))
    giveback = max(0.0, float(sh.max()) - 1)
    shape = ("one_way" if against <= rules.one_way_max and giveback <= rules.one_way_max
             else "reversed" if max(against, giveback) >= rules.reversed_min else "mixed")
    return {
        "move": move,
        "reached": reached, "reached_phase": when,
        "shares": shares,
        "path": {"against": against, "giveback": giveback, "shape": shape,
                 "low_at": "overnight" if sh.idxmin() <= o else clock.iso(sh.idxmin()),
                 "high_at": "overnight" if sh.idxmax() <= o else clock.iso(sh.idxmax())},
        "series": sh,
    }


REBASED = "not_timed_rebased"   # reason_key: the page prints the reason text; it never matches on it
REBASED_TEXT = ("not timed on a run for a past day: a split or dividend dated after the day was found, and the "
                "provider's 5-minute bars for a past day may be on another basis than the stored close")


def for_card(card: dict, day, sessions: dict[str, dict], returns: dict[str, float], typical: dict[str, float],
             rules: Rules = RULES, untimed: dict[str, str] | None = None) -> dict:
    """The `timing` block for one card. `sessions[t]` holds the day's bars and daily open and close (raw),
    `returns[t]` the day's adjusted return, `typical[t]` a typical day's absolute move. `untimed` names a
    run for a past day re-based (pipeline.time_cards): never timed, reason_key REBASED."""
    chk, t = card.get("check"), card.get("ticker")
    if chk not in TIMED_CHECKS or not t:
        return {"applicable": False, "reason": NOT_TIMED.get(chk, MARKET_WIDE)}
    o, c = clock.session(day)
    base = {"zone": clock.EASTERN,
            "session": {"open": clock.iso(o), "close": clock.iso(c), "half_day": clock.is_half_day(day)}}
    untimed = untimed or {}
    if t in untimed:
        return _unavailable(f"{t}: {REBASED_TEXT}", reason_key=REBASED, **base)
    path, why, nbars = _path(day, sessions.get(t), returns.get(t), rules)
    if path is None:
        return _unavailable(f"{t}: {why}", **base)
    measure = "today's move"
    if chk == "streak":
        measure = "today's move (the latest day of the run)"
    if chk == "own_way":
        det = (card.get("lead") or {}).get("detail") or {}
        drv, beta = det.get("driver"), det.get("beta")
        if not drv or beta is None:
            return _unavailable("no driver or beta on the card", **base)
        if drv in untimed:
            return _unavailable(f"driver {drv}: {REBASED_TEXT}", reason_key=REBASED, **base)
        dpath, why, _ = _path(day, sessions.get(drv), returns.get(drv), rules)
        if dpath is None:
            return _unavailable(f"driver {drv}: {why}", **base)
        both = pd.concat([path, dpath], axis=1, join="inner")
        path = both.iloc[:, 0] - beta * both.iloc[:, 1]
        measure = f"today's move beyond what {drv} predicts"
    move = float(path.iloc[-1])
    floor = max(rules.min_move, rules.min_move_vs_typical * (typical.get(t) or 0))
    if abs(move) < floor:
        return {"applicable": True, "status": "small_move", "measure": measure, "move": move,
                "reason": f"a move of {move:+.2%} is too small to time", **base}
    out = summarise(day, path, rules)
    sh = out.pop("series")
    rng = float(max(path.max(), 0.0) - min(path.min(), 0.0))  # the prior close (0) is on the path too
    if abs(move) < rules.min_move_vs_range * rng:
        # Shares of a small net move on a wide-ranging day are noise; the path's shape is not.
        return {"applicable": True, "status": "small_move", "measure": measure, "move": move, "range": rng,
                "path": out["path"],
                "reason": f"a net move of {move:+.2%} is under {rules.min_move_vs_range:.0%} of the day's "
                          f"{rng:.2%} range, so the timing of the net move would be noise", **base}
    # The share in place at the open and at each bar's end, for the cause-fit rule; not for prose.
    out["curve"] = {"times": [f"{t:%H:%M}" for t in sh.index], "share": [round(float(v), 4) for v in sh]}
    return {"applicable": True, "status": "ok", "measure": measure, **out, "bars": nbars,
            "bars_expected": int((c - o) / pd.Timedelta(minutes=rules.bar_minutes)), **base}

