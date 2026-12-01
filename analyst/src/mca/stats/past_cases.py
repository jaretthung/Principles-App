"""Past cases for each card, and the card's price chart, from stored prices only (no model).

A past case is an earlier day when the card's own instrument, or a peer, moved about as far as the card did
today, in the same direction. It shows what happened then: the path from five sessions before to twenty after,
beside the benchmark's. Why it happened is researched later, once per (ticker, date), with hindsight
(casestudies.py, migration 0700); until then `cause` is null and the page says "not researched yet".

Selection, as of the pack's day:
- Size: the similar-move rule (analogs.move_cut): same direction, at least about 0.8x today's move in usual
  daily swings; asked only when today's move is at least MIN_TODAY swings.
- Own days first (up to OWN_MAX), then peers' (up to PEER_MAX; peers as in candidates.peers), either side
  filling the other's empty slots, at most TOTAL. Every case at least GAP sessions from every other one, own or
  peer, so one market-wide day is not shown four times.
- Within a side: a day with a stored event on that ticker first (earnings; a scheduled release for a fund or an
  index), then the larger move; a first pass skips an event type already listed, a second fills what is left.
  Events are stored for about two years back: an older day's event is not known, which is not "no event".
- A day SPY itself moved MARKET_Z swings or more is a market day: the case carries the move net of its
  benchmark beside the raw move, because a peer's "similar move" may just be the market's.

These are single cases. Nothing here is a rate, and nothing is counted in `mca causes` (stats/causes.py never
reads them). Windows use only closes on or before the pack's day: a case younger than AFTER sessions has a
shorter window, marked incomplete, and later days' packs carry the longer one; no saved pack is rewritten.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..panel import Panel
from . import robust
from .analogs import move_cut
from .causes import MAIN_H, followed, gave_back

LABEL = "Past case, researched later with hindsight"
# The releases that make a fund or index day an event day (the planner, 2026-11-30). Single stocks: their own.
FUND_EVENTS = ("JOBS", "CPI", "FOMC", "PCE", "GDP", "RETAIL_SALES")
NOT_RESEARCHED = "not researched yet"
OWN_MAX, PEER_MAX, TOTAL = 3, 3, 6
GAP = 20          # sessions between any two cases
MIN_TODAY = 2.0   # today's |z| below this: no similar-move base (analogs.similar_move's min_today)
MARKET_Z = 2.0    # SPY's |z| on a case day at or above this: a market day
BEFORE, AFTER = 5, 20
OUTCOME_H = (1, 5, 20)
CHART_SESSIONS = 504   # about two years of closes on the card's chart
UNITS = {"window": "cumulative % from the prior close of the case day (benchmark_pct: the benchmark on the same "
                    "sessions); swings: that % divided by the case day's usual daily swing, not adjusted for horizon",
         "outcome": "swings_h: the move from the case day's close to h sessions later, in its usual daily swings",
         "chart": "adjusted closes"}
RULE = ("Earlier days when the instrument, or a same-industry peer, moved at least about as far in the same "
        "direction, measured in its usual daily swings; its own days first, then peers', at least 20 sessions "
        "apart, days with a stored event first. One case each: not a rate and not a forecast.")


def _sig(x: float, n: int = 4) -> float:
    return float(f"{x:.{n}g}")


def _r2(x) -> float | None:
    return None if x is None or not np.isfinite(x) else round(float(x), 2)


class _Series:
    """One instrument's closes, returns, robust z and usual swing, computed once per pack."""

    def __init__(self, close: pd.Series):
        self.close = close.dropna()
        self.rets = self.close.pct_change().dropna()
        self.z = robust.rolling_robust_z(self.rets)
        self.scale = robust.rolling_scale(self.rets)
        self.pos = {d: i for i, d in enumerate(self.close.index)}


class Cache:
    """Per-pack cache of _Series, shared by every card."""

    def __init__(self, p: Panel):
        self.p = p
        self._s: dict[str, _Series | None] = {}

    def get(self, t: str | None) -> _Series | None:
        if not t:
            return None
        if t not in self._s:
            self._s[t] = _Series(self.p.close[t]) if self.p.has(t) else None
        return self._s[t]


def _benchmark(p: Panel, t: str) -> str | None:
    from .checks import driver_for

    b = driver_for(p, t)
    return b if b and p.has(b) else None


def _event_on(p: Panel, t: str, day: pd.Timestamp, prev: pd.Timestamp | None, own_releases: bool) -> dict | None:
    """A stored event on `t` that could bear on `day`'s move (that day, or after the prior close), or for a fund
    or an index (`own_releases`) one of FUND_EVENTS that day. Other releases do not count: weekly claims fall
    on one session in five, and consumer sentiment twice a month, so neither sets a day apart."""
    ev = p.events
    if ev is None or ev.empty or "event_key" not in ev.columns:
        return None
    d = pd.to_datetime(ev["date"])
    tick = ev["ticker"] if "ticker" in ev.columns else pd.Series(None, index=ev.index)
    t_et = ev["time_et"] if "time_et" in ev.columns else pd.Series(None, index=ev.index)
    when = (d == day) | ((d == prev) & (t_et == "amc")) if prev is not None else (d == day)
    on_t = (tick == t) & when
    if own_releases:
        on_t = on_t | (tick.isna() & (d == day) & ev["event_key"].isin(FUND_EVENTS))
    hit = ev[on_t.fillna(False).to_numpy()]
    if hit.empty:
        return None
    r = hit.iloc[0]
    return {"event_key": r["event_key"], "name": r.get("name"), "date": str(pd.Timestamp(r["date"]).date()),
            "time_et": r.get("time_et") if isinstance(r.get("time_et"), str) else None}


def _etype(e: dict | None) -> str:
    return "none" if not e else str(e["event_key"]).split(":")[0]


def window(s: _Series, day: pd.Timestamp, asof: pd.Timestamp, bench: _Series | None = None,
           before: int = BEFORE, after: int = AFTER) -> dict | None:
    """Cumulative move from the prior close of `day`, offsets -before..+after, closes on or before `asof` only:
    in %, in `day`'s usual daily swings, and the benchmark's % on the same sessions."""
    i = s.pos.get(day)
    if i is None or i < 1:
        return None
    base = float(s.close.iloc[i - 1])
    scale = float(s.scale.get(day, np.nan))
    offs, pct, sw, bpct = [], [], [], []
    bbase = None
    if bench is not None:
        prior = s.close.index[i - 1]
        bbase = float(bench.close[prior]) if prior in bench.pos else None
    for k in range(-before, after + 1):
        j = i + k
        if j < 0 or j >= len(s.close) or s.close.index[j] > asof:
            if k < 0:
                continue
            break
        v = (float(s.close.iloc[j]) / base - 1) * 100
        offs.append(k)
        pct.append(_r2(v))
        sw.append(_r2(v / 100 / scale) if np.isfinite(scale) and scale > 0 else None)
        if bbase:
            dj = s.close.index[j]
            bpct.append(_r2((float(bench.close[dj]) / bbase - 1) * 100) if dj in bench.pos else None)
    known = sum(1 for k in offs if k > 0)
    out = {"offsets": offs, "pct": pct, "swings": sw, "complete": known == after, "sessions_after": known}
    if bbase:
        out["benchmark_pct"] = bpct
    return out


def _outcome(s: _Series, day: pd.Timestamp, asof: pd.Timestamp) -> dict:
    """What followed the case day's close, in its usual daily swings, as in stats/causes.py."""
    i = s.pos[day]
    r0 = float(s.rets[day])
    scale = float(s.scale.get(day, np.nan))
    out: dict = {"pending": True}
    for h in OUTCOME_H:
        j = i + h
        if j < len(s.close) and s.close.index[j] <= asof and np.isfinite(scale) and scale > 0:
            out[f"swings_{h}"] = _r2((float(s.close.iloc[j]) / float(s.close.iloc[i]) - 1) / scale)
        else:
            out[f"swings_{h}"] = None
    f5 = out[f"swings_{MAIN_H}"]
    if f5 is not None and r0 != 0:
        fr = f5 * scale
        out.update(pending=False, follow=followed(fr, r0), give_back=gave_back(fr, r0))
    return out


def _candidates(cache: Cache, t: str, today: float, asof: pd.Timestamp, relation: str, group: str | None) -> list[dict]:
    s = cache.get(t)
    if s is None:
        return []
    z = s.z.loc[:asof].iloc[:-1] if asof in s.z.index else s.z.loc[:asof]
    cut = move_cut(today)
    hits = z[(z <= -cut) if today < 0 else (z >= cut)].dropna()
    return [{"ticker": t, "date": d, "z": float(v), "relation": relation, "group": group} for d, v in hits.items()]


def select(p: Panel, card: dict, asof, cache: Cache, exclude=()) -> list[dict]:
    """The card's past cases (dicts with ticker, date, z, relation, group, event), in display order."""
    from .candidates import peers

    asof = pd.Timestamp(asof).normalize()
    t = card.get("ticker")
    s = cache.get(t)
    if s is None or asof not in s.z.index:
        return []
    today = float(s.z[asof])
    if not np.isfinite(today) or abs(today) < MIN_TODAY:
        return []
    group, by, name = peers(p, card, exclude)
    rel = {"industry": "industry_peer", "sector": "sector_peer", "fund_industry": "fund_stand_in",
           "fund_sector": "fund_stand_in"}.get(by or "", "peer")
    own = _candidates(cache, t, today, asof, "own", None)
    peer = [c for g in group for c in _candidates(cache, g, today, asof, rel, name)]
    pos = {d: i for i, d in enumerate(p.dates)}
    fund_or_index = p.asset_class(t) != "stock"
    for c in own + peer:
        i = pos.get(c["date"])
        prev = p.dates[i - 1] if i else None
        c["event"] = _event_on(p, c["ticker"], c["date"], prev, fund_or_index and c["relation"] == "own")

    def rank(cs):
        return sorted(cs, key=lambda c: (c["event"] is None, -abs(c["z"]), c["date"]))

    picked: list[dict] = []

    def far(c) -> bool:
        i = pos.get(c["date"])
        return i is not None and all(abs(i - pos[x["date"]]) >= GAP for x in picked)

    def take(cs, limit, spread):
        n = 0
        for c in cs:
            if n >= limit or len(picked) >= TOTAL:
                break
            if c in picked or not far(c):
                continue
            if spread and _etype(c["event"]) in {_etype(x["event"]) for x in picked}:
                continue
            picked.append(c)
            n += 1
        return n

    own_r, peer_r = rank(own), rank(peer)
    n_own = take(own_r, OWN_MAX, True)
    n_own += take(own_r, OWN_MAX - n_own, False)
    n_peer = take(peer_r, PEER_MAX, True)
    n_peer += take(peer_r, PEER_MAX - n_peer, False)
    take(own_r, TOTAL, False)     # either side fills the other's empty slots
    take(peer_r, TOTAL, False)
    return sorted(picked, key=lambda c: (c["relation"] != "own", -abs(c["z"])))


def _case(cache: Cache, p: Panel, c: dict, asof: pd.Timestamp, spy: _Series | None) -> dict:
    s = cache.get(c["ticker"])
    b = _benchmark(p, c["ticker"])
    bs = cache.get(b)
    d = c["date"]
    r = float(s.rets[d])
    br = float(bs.rets[d]) if bs is not None and d in bs.rets.index else None
    spy_z = float(spy.z[d]) if spy is not None and d in spy.z.index and np.isfinite(spy.z[d]) else None
    return {"label": LABEL, "ticker": c["ticker"], "relation": c["relation"], "group": c["group"],
            "date": str(d.date()),
            "move": {"return": r, "z": c["z"], "benchmark": b, "benchmark_return": br,
                     "net_return": (r - br) if br is not None else None},
            "market_day": spy_z is not None and abs(spy_z) >= MARKET_Z, "spy_z": spy_z,
            "event": c["event"], "outcome": _outcome(s, d, asof),
            "window": window(s, d, asof, bs), "cause": None, "cause_status": NOT_RESEARCHED}


def chart(s: _Series, asof: pd.Timestamp, markers: list[str], n: int = CHART_SESSIONS) -> dict:
    c = s.close.loc[:asof].iloc[-n:]
    return {"dates": [str(d.date()) for d in c.index], "closes": [_sig(v) for v in c.to_numpy()],
            "markers": [m for m in markers if m >= str(c.index[0].date())]}


def for_card(p: Panel, card: dict, asof, cache: Cache, exclude=()) -> tuple[dict | None, dict | None]:
    """(past_cases, chart) for one card; (None, None) when the card is not about one stored instrument."""
    asof = pd.Timestamp(asof).normalize()
    t = card.get("ticker")
    s = cache.get(t)
    if s is None or asof not in s.pos:
        return None, None
    cases = [_case(cache, p, c, asof, cache.get("SPY")) for c in select(p, card, asof, cache, exclude)]
    b = _benchmark(p, t)
    today = window(s, asof, asof, cache.get(b), after=0)
    zt = float(s.z.get(asof, np.nan))
    note = None
    if not cases:
        note = (f"today's move is under {MIN_TODAY:g} usual daily swings: no similar-move base"
                if not np.isfinite(zt) or abs(zt) < MIN_TODAY else "no earlier day moved as far in the same direction")
    past = {"label": LABEL, "rule": RULE, "units": UNITS, "items": cases, "today": today, "note": note}
    own_dates = [x["date"] for x in cases if x["relation"] == "own"]
    return past, chart(s, asof, own_dates)


def attach(cards: list[dict], p: Panel, asof, exclude=()) -> None:
    """Put `past_cases` and `chart` on each card about one stored instrument."""
    cache = Cache(p)
    for c in cards:
        past, ch = for_card(p, c, asof, cache, exclude)
        if past is not None:
            c["past_cases"] = past
            c["chart"] = ch
