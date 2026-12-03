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
  How far back events reach differs by name and source (company results are backfilled per name, data/earnhist.py
  and earnbackfill.py): a day with no stored event is not known to have had none. A stored company result whose
  report date is not confirmed (store.unconfirmed_earnings_mask: dated on or before the quarter end it reports) is
  never a case's event; each pack logs how many such rows it left out.
- A day SPY itself moved MARKET_Z swings or more is a market day: the case carries the move net of its
  benchmark beside the raw move, because a peer's "similar move" may just be the market's.

Two warnings on a case, never a change to which cases are picked:
- `swing_note`: the usual daily swing on the case day was below the instrument's SWING_PCTILE-th percentile of
  its usual swings up to the pack's day (a calm stretch, e.g. a stock pinned by a pending merger), so the move's
  size in swings overstates it. Needs SWING_MIN days of usual swings, else null.
- `benchmark_check`: when the case's benchmark is a fund with an index twin (benchmark.TWINS), the fund against
  its index on the case day and every day of its window, as the day page's benchmark check does (SPY: the index
  rebuilt from its members on the panel cut at the pack's day, else FRED's level; QQQ and DIA: FRED's level). On a day the fund traded away from its
  holdings (2026-06-26: SPY -0.72%, the S&P 500 -0.05%) the net-of-benchmark move is off by the gap, so a case
  day that is a gap day also carries the move net of the index itself (`move.net_of_index`), and
  `benchmark_gap` is true when any day of the window is one. Null for other benchmarks: nothing is compared.

These are single cases. Nothing here is a rate, and nothing is counted in `mca causes` (stats/causes.py never
reads them). Windows use only closes on or before the pack's day: a case younger than AFTER sessions has a
shorter window, marked incomplete, and later days' packs carry the longer one; no saved pack is rewritten.
"""

from __future__ import annotations

import logging

import numpy as np
import pandas as pd

from ..panel import Panel
from ..store import unconfirmed_earnings_mask
from . import earnings as eps
from . import quality, robust
from .analogs import move_cut
from .benchmark import TWINS, _line
from .causes import MAIN_H, followed, gave_back

log = logging.getLogger(__name__)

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
HISTORY_FREQ = "W-FRI"  # the long chart: the whole stored history, one close a week
SWING_PCTILE, SWING_MIN = 10, 250
SWING_NOTE = "unusually calm before this day, so the size in swings overstates it"
BENCH_TOL = 0.005      # as benchmark.check: a fund more than this away from its index that day is a gap day
UNITS = {"window": "cumulative % from the prior close of the case day (benchmark_pct: the benchmark on the same "
                    "sessions); swings: that % divided by the case day's usual daily swing, not adjusted for horizon",
         "outcome": "swings_h: the move from the case day's close to h sessions later, in its usual daily swings",
         "chart": "adjusted closes",
         "history": "adjusted closes, each week's last close; markers: every earlier day the instrument moved at "
                    "least about as far in the same direction (point: the week's date on the line)"}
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
        raw = close
        self.close = raw.dropna()
        # On the panel's sessions: the day after a missing close has no return (not a two-day one), as in the
        # daily checks (quality.py) (the reviewer's B3, 2026-12-02).
        self.rets = raw.pct_change(fill_method=None).dropna()
        self.z = robust.rolling_robust_z(self.rets)
        self.scale = robust.rolling_scale(self.rets)
        self.pos = {d: i for i, d in enumerate(self.close.index)}


class Cache:
    """Per-pack cache of _Series, shared by every card.

    The member rebuild runs on `p`, the panel cut at the pack's day, never on a longer one: it places each
    member's weight with its last close, so a longer panel would let later prices move a gap verdict (look-ahead).
    On the live run `p` ends on the weights' date anyway; on a replay, today's weights placed by that day's
    prices are off only through share and membership changes, far inside BENCH_TOL for one day's return.
    """

    def __init__(self, p: Panel):
        self.p = p
        self._s: dict[str, _Series | None] = {}
        self._calm: dict[tuple, float | None] = {}
        self._ix: dict[str, list] = {}
        # Stored company results whose report date is not confirmed: never a case's event.
        self.unconfirmed = unconfirmed_earnings_mask(p.events)

    def get(self, t: str | None) -> _Series | None:
        if not t:
            return None
        if t not in self._s:
            self._s[t] = _Series(self.p.close[t]) if self.p.has(t) else None
        return self._s[t]

    def unconfirmed_for(self, p: Panel) -> np.ndarray:
        """Cache.unconfirmed when `p` carries the events this cache was built on, else computed for `p`."""
        return self.unconfirmed if p.events is self.p.events else unconfirmed_earnings_mask(p.events)

    def calm_cut(self, t: str, asof: pd.Timestamp) -> float | None:
        """The SWING_PCTILE-th percentile of `t`'s usual daily swing on days up to `asof`."""
        if (t, asof) not in self._calm:
            s = self.get(t)
            sc = s.scale.loc[:asof].dropna() if s is not None else pd.Series(dtype=float)
            self._calm[(t, asof)] = float(np.percentile(sc, SWING_PCTILE)) if len(sc) >= SWING_MIN else None
        return self._calm[(t, asof)]

    def index_sources(self, fund: str) -> list[dict]:
        """The fund's index return series, first choice first: [{against, index, ret, covered}]."""
        if fund not in self._ix:
            out = []
            if fund in TWINS:
                series, name = TWINS[fund]
                if fund == "SPY":
                    out.append({"against": "members", "index": name, "ret": quality.index_from_members(self.p),
                                "covered": quality.member_coverage(self.p)})
                lvl = self.p.macro_series(series)
                if not lvl.empty and self.p.has(fund):
                    px = self.p.close[fund].dropna()
                    out.append({"against": series, "index": name, "covered": None,
                                "ret": lvl.reindex(px.index).pct_change(fill_method=None)})
            self._ix[fund] = out
        return self._ix[fund]


def _benchmark(p: Panel, t: str) -> str | None:
    from .checks import driver_for

    b = driver_for(p, t)
    return b if b and p.has(b) else None


def _event_on(p: Panel, t: str, day: pd.Timestamp, prev: pd.Timestamp | None, own_releases: bool,
              skip: np.ndarray | None = None) -> dict | None:
    """A stored event on `t` that could bear on `day`'s move (that day, or after the prior close), or for a fund
    or an index (`own_releases`) one of FUND_EVENTS that day. Other releases do not count: weekly claims fall
    on one session in five, and consumer sentiment twice a month, so neither sets a day apart. `skip`: rows of
    p.events never used (Cache.unconfirmed). A row dated on a weekend or holiday is never `day` or `prev`, which
    are sessions, so it never attaches."""
    ev = p.events
    if ev is None or ev.empty or "event_key" not in ev.columns:
        return None
    if skip is not None and skip.any():
        ev = ev[~skip]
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
    out = {"event_key": r["event_key"], "name": r.get("name"), "date": str(pd.Timestamp(r["date"]).date()),
           "time_et": r.get("time_et") if isinstance(r.get("time_et"), str) else None}
    if str(r["event_key"]).startswith("EARNINGS"):
        out["earnings"] = _eps(r)
    return out


def _eps(r) -> dict:
    """The stored EPS against its own source's estimate for an earnings event (no model)."""
    act, est = eps.num(r.get("actual")), eps.num(r.get("expected"))
    _, word = eps.direction(act, est)
    missing = ("no EPS stored for this report" if act is None else
               "no estimate stored for this report" if est is None else None)
    src = eps.source_info(r.get("source"))
    return {"eps_actual": act, "eps_estimate": est, "direction": word, "label": src["labels"][word],
            "threshold": eps.THRESHOLD, "source": src["label"], "source_url": src["url"],
            "estimate_note": src["estimate_note"], "eps_note": src["eps_note"], "missing": missing}


UNTIMED_NOTE = "reported that day, time not stored: this day or the next session was the first that could react"


def _reaction(event: dict, case_day: str, move: dict) -> dict:
    """How the stock moved on the session that reacted to the report: the case day itself, unless the report
    came after that day's close (then the case day's move came before it, and the reaction is not this case).
    A report on the case day with no time stored (the planner, 2026-12-03) may have come after the close, so its
    note names this day or the next as the first that could react; the numbers stay the case day's, as stored.
    An untimed report on the prior session is never matched to the case day (_event_on), the conservative side."""
    after_close = event.get("time_et") == "amc"
    if event["date"] == case_day and after_close:
        return {"session": None, "return": None, "net_return": None, "benchmark": move["benchmark"],
                "note": "reported after this day's close: this day's move came before the report"}
    if event["date"] == case_day and not isinstance(event.get("time_et"), str):
        return {"session": case_day, "return": move["return"], "net_return": move["net_return"],
                "benchmark": move["benchmark"],
                "note": UNTIMED_NOTE}
    when = ("reported after the prior close" if event["date"] != case_day else
            "reported before the open" if event.get("time_et") == "bmo" else
            "reported during the session" if ":" in str(event.get("time_et")) else "reported that day")
    return {"session": case_day, "return": move["return"], "net_return": move["net_return"],
            "benchmark": move["benchmark"], "note": f"{when}; this day is the first session that could react"}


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
    skip = cache.unconfirmed_for(p)
    for c in own + peer:
        i = pos.get(c["date"])
        prev = p.dates[i - 1] if i else None
        c["event"] = _event_on(p, c["ticker"], c["date"], prev, fund_or_index and c["relation"] == "own", skip)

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


def _swing_note(cache: Cache, t: str, s: _Series, d: pd.Timestamp, asof: pd.Timestamp) -> str | None:
    cut = cache.calm_cut(t, asof)
    sc = float(s.scale.get(d, np.nan))
    return SWING_NOTE if cut is not None and np.isfinite(sc) and sc < cut else None


def bench_check(cache: Cache, b: str | None, s: _Series, d: pd.Timestamp, asof: pd.Timestamp,
                before: int = BEFORE, after: int = AFTER) -> dict | None:
    """The benchmark fund `b` against its index on the case day `d` and its window's days (on or before `asof`).
    None when `b` has no index twin. state: gap (some day apart by more than BENCH_TOL), ok (the case day
    compared and in line), unchecked (the case day not compared: no member weights or index level for it)."""
    bs = cache.get(b)
    if b not in TWINS or bs is None:
        return None
    sources = cache.index_sources(b)
    i = s.pos[d]
    days = [s.close.index[j] for j in range(max(1, i - before), min(len(s.close), i + after + 1))
            if s.close.index[j] <= asof]
    gaps, lines, compared = [], [], []
    for day in days:
        a = float(bs.rets.get(day, np.nan))
        src = next((x for x in sources if np.isfinite(x["ret"].get(day, np.nan))), None)
        if src is None or not np.isfinite(a):
            continue
        compared.append(day)
        ix = float(src["ret"][day])
        if abs(a - ix) <= BENCH_TOL:
            continue
        ds = str(day.date())
        g = {"date": ds, "offset": s.pos[day] - i, "fund_return": a, "index_return": ix, "gap": a - ix,
             "against": src["against"]}
        cov = src["covered"]
        c = {"fund": b, "index": src["index"], "against": src["against"],
             "weight_covered": {ds: round(float(cov[day]), 4)} if cov is not None and day in cov.index else {}}
        gaps.append(g)
        lines.append(_line(c, g))
    state = "gap" if gaps else ("ok" if d in compared else "unchecked")
    return {"fund": b, "state": state, "days_compared": len(compared), "tolerance": BENCH_TOL,
            "gaps": gaps, "lines": lines}


def _case(cache: Cache, p: Panel, c: dict, asof: pd.Timestamp, spy: _Series | None) -> dict:
    s = cache.get(c["ticker"])
    b = _benchmark(p, c["ticker"])
    bs = cache.get(b)
    d = c["date"]
    r = float(s.rets[d])
    br = float(bs.rets[d]) if bs is not None and d in bs.rets.index else None
    spy_z = float(spy.z[d]) if spy is not None and d in spy.z.index and np.isfinite(spy.z[d]) else None
    bc = bench_check(cache, b, s, d, asof)
    on_day = next((g for g in (bc or {}).get("gaps", []) if g["offset"] == 0), None)
    move = {"return": r, "z": c["z"], "benchmark": b, "benchmark_return": br,
            "net_return": (r - br) if br is not None else None,
            "index_return": on_day["index_return"] if on_day else None,
            "net_of_index": (r - on_day["index_return"]) if on_day else None}
    event = c["event"]
    if event and "earnings" in event:
        event = {**event, "earnings": {**event["earnings"], "reaction": _reaction(event, str(d.date()), move)}}
    return {"label": LABEL, "ticker": c["ticker"], "relation": c["relation"], "group": c["group"],
            "date": str(d.date()),
            "move": move,
            "market_day": spy_z is not None and abs(spy_z) >= MARKET_Z, "spy_z": spy_z,
            "swing_note": _swing_note(cache, c["ticker"], s, d, asof),
            "benchmark_check": bc, "benchmark_gap": bool(bc and bc["state"] == "gap"),
            "event": event, "outcome": _outcome(s, d, asof),
            "window": window(s, d, asof, bs), "cause": None, "cause_status": NOT_RESEARCHED}


def chart(s: _Series, asof: pd.Timestamp, markers: list[str], n: int = CHART_SESSIONS) -> dict:
    c = s.close.loc[:asof].iloc[-n:]
    return {"dates": [str(d.date()) for d in c.index], "closes": [_sig(v) for v in c.to_numpy()],
            "markers": [m for m in markers if m >= str(c.index[0].date())]}


def history(s: _Series, asof: pd.Timestamp, similar: list[dict], shown: set[str], t: str) -> dict:
    """The instrument's whole stored history up to `asof` as weekly closes (each week's last close), with a
    marker on every earlier day it moved as far in the same direction (the similar-move rule), not only the
    cases shown. `case` names a shown past case (ticker:date, the key its research is stored under), else null."""
    c = s.close.loc[:asof]
    w = c.groupby(c.index.to_period(HISTORY_FREQ)).tail(1)
    week = dict(zip(w.index.to_period(HISTORY_FREQ), w.index, strict=True))
    markers = []
    for x in sorted(similar, key=lambda x: x["date"]):
        d = str(x["date"].date())
        markers.append({"date": d, "point": str(week[x["date"].to_period(HISTORY_FREQ)].date()),
                        "z": round(float(x["z"]), 2), "case": f"{t}:{d}" if d in shown else None})
    return {"freq": "weekly", "units": UNITS["history"], "dates": [str(d.date()) for d in w.index],
            "closes": [_sig(v) for v in w.to_numpy()], "markers": markers}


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
    ch = chart(s, asof, own_dates)
    similar = _candidates(cache, t, zt, asof, "own", None) if np.isfinite(zt) and abs(zt) >= MIN_TODAY else []
    ch["history"] = history(s, asof, similar, set(own_dates), t)
    return past, ch


# Whether this process has logged the unconfirmed count (the planner, 2026-12-03): once, not once per day of a replay
# or calibration loop. The count is the stored panel's, not what one pack left out.
_SAID_UNCONFIRMED = False


def _say_unconfirmed(n: int) -> None:
    global _SAID_UNCONFIRMED
    if n and not _SAID_UNCONFIRMED:
        _SAID_UNCONFIRMED = True
        log.warning("%d stored company results are not used as events (report date not confirmed)", n)


def attach(cards: list[dict], p: Panel, asof, exclude=()) -> None:
    """Put `past_cases` and `chart` on each card about one stored instrument."""
    cache = Cache(p)
    _say_unconfirmed(int(cache.unconfirmed.sum()))
    for c in cards:
        past, ch = for_card(p, c, asof, cache, exclude)
        if past is not None:
            c["past_cases"] = past
            c["chart"] = ch
