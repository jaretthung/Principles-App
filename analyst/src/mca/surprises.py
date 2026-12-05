"""The surprise table: how far each of the day's releases landed from a naive proxy, in typical surprises.

A pack section beside the day's events and their stored reactions (no model, not scored). For each tracked
release on the day:
- First print: the value as published that day, read from ALFRED's vintage dated the release day. A change
  (payrolls, m/m %) is taken against the prior period as published that same day, so it is the number the
  release reported, not a later revision.
- Proxy: a naive stand-in for what was expected, labelled so: the previous first print for a level release
  (unemployment, claims, openings, housing starts, GDP's annualised rate), the mean of the last 3 first prints
  for a change release. It is not a consensus forecast.
- Size: (first print - proxy) / the median absolute surprise over earlier releases only (at least MIN_HISTORY),
  so it reads "1.8 typical surprises". Its sign reads only as above or below the proxy, never good or bad.

One ALFRED request per series, over YEARS of vintages, for the table; when the page's history is wanted, a second,
separate request over FETCH_YEARS, used for the history only. The ALFRED probe (run 46466596997) found FRED adds the
vintage on the release day for each series here; when it has not (GDP once in twelve), the release is listed
as missing, never filled from a later vintage. UMICH_SENTIMENT is left out: FRED does not always carry the
preliminary print on its day.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
import pandas as pd

from .conditions import as_of, vintages

# The comparison figure's name wherever a page or a model reads it (the planner, 2026-12-03). Never "forecast":
# brief/consensus.py's expectation words include it, so a writer naming the figure would be refused.
STAND_IN = "simple stand-in"
LABEL = f"Release surprises against a {STAND_IN}"
VERSION = "surprises/2"
YEARS = 8
MIN_HISTORY = 12
TREND_N = 3
HISTORY_N = 24            # the page's history: the last 24 releases of a series (display.surprise_history)
FETCH_YEARS = 2 * YEARS   # the history's read, one length for every series: YEARS behind the oldest of the 24 rows
                          # for the slowest tracked series (quarterly: 24 releases span ~6 years), with ~2 to spare
OBS_BACK = 1              # years of observations read before a read's start (its realtime start is not moved), so a
                          # release inside the window whose period began before it is in the read, as it is in the
                          # stored first prints that surprises.sizes reads (the planner, 2026-12-03)
PRINT_DP = 4              # decimals a first print is kept to under P2 (rounded once, where a first print is derived
                          # and where a stored one is read); first-prints-freeze-check --rounding measures it
ROUND_SURPRISE = True     # P2b' (the planner, 2026-12-05, a defect fix): each surprise kept to PRINT_DP decimals too,
                          # its typical the median of those, so float residue is never a surprise and a ratio against
                          # a residue typical is never a size (sized); first-prints-freeze-check --rounding measures it
                          # both ways
RESIDUE = 1e-9            # an unrounded surprise or typical below this is float residue, not a quantity
PROXY_NOTE = f"{STAND_IN}, not a consensus forecast"
RULE = ("First print as published on the release day (ALFRED); stand-in: the previous first print for a level, the "
        "mean of the last 3 for a change; size: the surprise over the median absolute surprise of earlier releases.")

# event_key -> [(series, name, units, stat)]; stat: level, change (in units), mom (% m/m)
RELEASES = {
    "JOBS": [("PAYEMS", "Payrolls, monthly change", "thousands", "change"),
             ("UNRATE", "Unemployment rate", "%", "level")],
    "CPI": [("CPIAUCSL", "CPI, m/m", "%", "mom"), ("CPILFESL", "Core CPI, m/m", "%", "mom")],
    "PPI": [("PPIFIS", "PPI final demand, m/m", "%", "mom")],
    "GDP": [("A191RL1Q225SBEA", "Real GDP, q/q annualised", "%", "level")],
    "PCE": [("PCEPILFE", "Core PCE prices, m/m", "%", "mom")],
    "RETAIL_SALES": [("RSAFS", "Retail sales, m/m", "%", "mom")],
    "JOBLESS_CLAIMS": [("ICSA", "Initial jobless claims", "claims", "level")],
    "JOLTS": [("JTSJOL", "Job openings", "thousands", "level")],
    "INDUSTRIAL_PRODUCTION": [("INDPRO", "Industrial production, m/m", "%", "mom")],
    "HOUSING_STARTS": [("HOUST", "Housing starts", "thousands, annual rate", "level")],
}

Fetch = Callable[[str, pd.Timestamp], list[dict]]


def surprise_units(units: str) -> str:
    """The unit a surprise is in: a difference of percentages is percentage points; any other unit is its own."""
    return "% points" if units == "%" else units


# A missing row's `kind`, so the page tells reasons apart without reading them (the planner, 2026-12-03). The
# reason is plain words, never the exception (logged; the planner, 2026-12-05); it keeps the "fetch failed" prefix
# a pack stored before then also has, and code selects on `kind`.
NOT_FETCHED = "not fetched (stored data only)"
FETCH_FAILED = "fetch failed tonight"
NO_VINTAGE = "no vintage dated the release day"
NO_PROXY = "too few earlier prints for the stand-in"
KINDS = {NOT_FETCHED: "not_fetched", FETCH_FAILED: "fetch_failed", NO_VINTAGE: "no_release_vintage",
         NO_PROXY: "no_proxy"}


def missing_kind(reason: str) -> str:
    """not_fetched | fetch_failed | no_release_vintage | no_proxy, from a missing row's reason; "other" for a reason
    not listed in KINDS, so a new reason is a gap in the table, never a failed section (the reviewer, 2026-12-03)."""
    return KINDS.get(reason, "other")


def _stat(v: pd.DataFrame, stat: str) -> float | None:
    """The release's headline from one vintage (rows date, value sorted by date)."""
    if v.empty:
        return None
    x = float(v["value"].iloc[-1])
    if stat == "level":
        return x
    if len(v) < 2:
        return None
    prev = float(v["value"].iloc[-2])
    if stat == "change":
        return x - prev
    return (x / prev - 1) * 100 if prev else None


def rounded_print(x) -> float:
    """A first print as P2 keeps it: `x` rounded to PRINT_DP decimals."""
    return round(float(x), PRINT_DP)


def sized(surprise: float, past, round_surprise: bool | None = None) -> tuple[float, float | None, float | None]:
    """(surprise, typical, size) for a release `surprise` away from its stand-in, against the earlier surprises `past`:
    score and sizes both size through here, so they cannot drift. typical is None below MIN_HISTORY earlier surprises.

    Without round_surprise (ROUND_SURPRISE when None): typical is the median absolute earlier surprise and size the
    surprise over it, None when typical is 0. With it (P2b', the planner and the reviewer, 2026-12-05): the surprise
    and every earlier one are kept to PRINT_DP decimals and typical is the median of their absolute values, not
    rounded again (it is then 0 exactly when the middle surprises are; rounding it would make a new edge, a median
    of 0.00005); a surprise of 0 is size 0.0 whatever the typical (at the stand-in), and a typical of 0 gives no
    size."""
    rs = ROUND_SURPRISE if round_surprise is None else round_surprise
    if rs:
        surprise = round(float(surprise), PRINT_DP) + 0.0           # + 0.0: never -0.0
        past = [round(float(x), PRINT_DP) for x in past]
    if len(past) < MIN_HISTORY:
        return surprise, None, None
    typical = float(np.median(np.abs(past)))
    if rs and surprise == 0:
        return 0.0, typical, 0.0
    return surprise, typical, (round(surprise / typical, 2) if typical else None)


def first_prints(rows: list[dict], stat: str, window_start: pd.Timestamp) -> pd.DataFrame:
    """One row per observation: the day it was first published (`released`) and its headline then, rounded to
    PRINT_DP decimals (P2: as a stored first print is read, store._first_print_frames).

    A vintage that adds no new observation (a revision only) is skipped. Vintages starting on `window_start`
    are not releases: ALFRED clips earlier vintage periods to the query's start. What was published by then (the
    vintage live at `window_start`) counts as already released, so a revision-only vintage just after the start
    (an annual benchmark, a quarter's second estimate) is not taken for the release of an observation the read
    reaches back to (OBS_BACK)."""
    df = vintages(rows)
    if df.empty:
        return pd.DataFrame(columns=["observed", "released", "value"])
    starts = sorted(set(df["rs"]) - {window_start})
    live = as_of(df, window_start)
    out, latest = [], (live["date"].max() if not live.empty else None)
    for r in starts:
        v = as_of(df, r)
        if v.empty:
            continue
        v = v.sort_values("date")
        t = v["date"].iloc[-1]
        if latest is not None and t <= latest:
            continue
        latest = t
        s = _stat(v, stat)
        if s is not None and np.isfinite(s):
            out.append({"observed": t, "released": r, "value": rounded_print(s)})   # P2: rounded once, here
    return pd.DataFrame(out, columns=["observed", "released", "value"])


def _proxy(prior: pd.Series, stat: str) -> float | None:
    n = 1 if stat == "level" else TREND_N
    return float(prior.iloc[-n:].mean()) if len(prior) >= n else None


def score(fp: pd.DataFrame, day: pd.Timestamp, stat: str) -> dict:
    """The release on `day` against its proxy, sized by earlier surprises only."""
    today = fp[fp["released"] == day]
    if today.empty:
        return {"missing": NO_VINTAGE}
    i = int(today.index[-1])
    vals = fp["value"]
    proxy = _proxy(vals.iloc[:i], stat)
    if proxy is None:
        return {"missing": NO_PROXY}
    past = []
    for k in range(i):
        pk = _proxy(vals.iloc[:k], stat)
        if pk is not None:
            past.append(float(vals.iloc[k]) - pk)
    first = float(vals.iloc[i])
    surprise, typical, size = sized(first - proxy, past)
    previous = float(vals.iloc[i - 1]) if i > 0 else None
    return {"observed": str(fp["observed"].iloc[i].date()), "released": str(day.date()),
            "first_print": round(first, 4), "previous": round(previous, 4) if previous is not None else None,
            "proxy": round(proxy, 4), "surprise": round(surprise, 4),
            "direction": ("above the stand-in" if surprise > 0 else "below the stand-in" if surprise < 0
                          else "at the stand-in"),
            "typical": round(typical, 4) if typical is not None else None,
            "size": size, "n_history": len(past)}


# Printed as stored beside a release read against the stand-in, so it never says "expected" (the planner, 2026-12-03);
# days stored before keep "came in exactly as expected".
TYPICAL_ZERO = ("most earlier releases came in exactly at the stand-in, so there is no typical surprise to measure "
                "this one against")
# For a release score did size: unreachable while the board's surprise series and score agree, but a reason is never
# the bare words "no size" (the reviewer, 2026-12-03).
SIZED_ELSEWHERE = "the stored first prints and the day's surprise table disagree on whether it has a size"
# Stable keys for size_reason (the planner, 2026-12-05): match on the key, never the text; texts stored before keep
# their words.
TOO_FEW_RELEASES, TYPICAL_ZERO_KEY, SIZED_ELSEWHERE_KEY = "too_few_releases", "typical_zero", "sized_elsewhere"


def size_reason(n_history: int | None, typical: float | None) -> str:
    """Why a release scored by `score` has no size, in the reader's words (the planner, 2026-12-03): too few earlier
    surprises, or a typical surprise of 0 (a level printed to one decimal that rarely moves)."""
    n = int(n_history or 0)
    if n < MIN_HISTORY:
        return f"{n} earlier release{'' if n == 1 else 's'}, {MIN_HISTORY} needed"
    return TYPICAL_ZERO if not typical else SIZED_ELSEWHERE


def size_reason_key(n_history: int | None, typical: float | None) -> str:
    """size_reason's stable key: too_few_releases, typical_zero or sized_elsewhere."""
    if int(n_history or 0) < MIN_HISTORY:
        return TOO_FEW_RELEASES
    return TYPICAL_ZERO_KEY if not typical else SIZED_ELSEWHERE_KEY


SERIES_STAT = {sid: stat for rels in RELEASES.values() for sid, _name, _units, stat in rels}


def sizes(fp: pd.DataFrame, stat: str, years: int = YEARS, round_surprise: bool | None = None) -> pd.Series:
    """Every release's size in typical surprises, point-in-time: each one scored as `score` scores it on its own
    release day, from the first prints released in the `years` before it only (a trailing window, at least
    MIN_HISTORY earlier surprises), so a library value equals the pack's for the same day. Indexed by release
    date; NaN where `score` would give no size. `fp` has the columns `first_prints` returns."""
    return size_table(fp, stat, years, round_surprise)["size"]


def size_table(fp: pd.DataFrame, stat: str, years: int = YEARS, round_surprise: bool | None = None) -> pd.DataFrame:
    """sizes with its operands: one row per release date (the last release of a date), columns surprise, typical
    and size as `sized` gives them (NaN where none); a release with no stand-in in its window is all NaN."""
    cols = ["surprise", "typical", "size"]
    if fp.empty:
        return pd.DataFrame(columns=cols, index=pd.DatetimeIndex([]), dtype=float)
    fp = fp.sort_values("released", kind="stable").reset_index(drop=True)
    rel = pd.to_datetime(fp["released"]).dt.normalize()
    v = fp["value"].to_numpy(dtype=float)
    n = 1 if stat == "level" else TREND_N
    surprise = np.full(len(v), np.nan)
    for j in range(n, len(v)):
        surprise[j] = v[j] - float(np.mean(v[j - n:j]))
    out = pd.DataFrame(np.nan, index=pd.DatetimeIndex(rel), columns=cols)
    for i in range(len(v)):
        lo = int(np.searchsorted(rel.to_numpy(), np.datetime64(rel.iloc[i] - pd.DateOffset(years=years)), side="right"))
        if i < lo + n:
            continue                                   # no proxy inside the window
        s, typical, size = sized(surprise[i], surprise[lo + n:i], round_surprise)
        out.iloc[i] = [s, np.nan if typical is None else typical, np.nan if size is None else size]
    return out[~out.index.duplicated(keep="last")]


def observation_start(start) -> pd.Timestamp:
    """The first observation a read starting at `start` asks for: OBS_BACK years before it. alfred_fetch and `window`
    both use it, so the table's read and the history's copy of it never differ."""
    return pd.Timestamp((pd.Timestamp(start) - pd.DateOffset(years=OBS_BACK)).date())


def window(rows: list[dict], start: pd.Timestamp, end: pd.Timestamp) -> list[dict]:
    """`rows` as ALFRED returns a read from `start` to `end` (observation_start = observation_start(start),
    realtime_start = start, realtime_end = end): observations before observation_start(start) and value periods that
    began after `end` or ended before `start` are dropped, and a period live at `start` begins there (ALFRED clips it
    to the query's start).

    A release inside the window whose period began before `start` (a quarter, or the month before a monthly
    release) is in the read, and so is the period before the window's first one, which a change needs: the
    first prints are then those surprises.sizes reads from the stored table for the same window. The table's read
    (alfred_fetch) and the history here use the same observation_start; do not change one side alone."""
    o = str(observation_start(start).date())
    s, e = str(pd.Timestamp(start).date()), str(pd.Timestamp(end).date())
    return [r | {"realtime_start": max(r["realtime_start"], s)} for r in rows
            if r["date"] >= o and r["realtime_start"] <= e and r["realtime_end"] >= s]


def history(rows: list[dict], stat: str, day, since: pd.Timestamp, years: int = YEARS,
            last: int = HISTORY_N) -> list[dict]:
    """The last `last` releases of a series up to `day`, each as the table scored it on its own release day:
    `score` over the first prints of the `years` before that day, read from `rows` as ALFRED returned that day's
    read (`window`). `rows` is one read from `since`, which must reach `years` behind the oldest of them
    (the history's read is FETCH_YEARS; a series that does not go back that far is sized on what exists, and
    `n_earlier` says so). `size` and `typical` are None while fewer than MIN_HISTORY earlier surprises
    exist, and `n_earlier` says how many there were; `proxy` and `surprise` are None for the first releases,
    which have no proxy."""
    day = pd.Timestamp(day).normalize()
    fp = first_prints(rows, stat, since)
    out = []
    for d in [pd.Timestamp(r) for r in fp["released"] if r <= day][-last:]:
        start = pd.Timestamp((d - pd.DateOffset(years=years)).date())
        own = first_prints(window(rows, start, d), stat, start)
        got = score(own, d, stat)
        if got.get("missing") == NO_PROXY:
            first = own[own["released"] == d].iloc[-1]
            got = {"observed": str(first["observed"].date()), "released": str(d.date()),
                   "first_print": round(float(first["value"]), 4), "proxy": None, "surprise": None,
                   "typical": None, "size": None, "n_history": 0}
        elif "missing" in got:
            raise ValueError(f"{d.date()}: {got['missing']}")
        out.append({k: got[k] for k in ("released", "observed", "first_print", "proxy", "surprise", "typical",
                                         "size")} | {"n_earlier": got["n_history"]})
    return out


def previous_now(rows: list[dict], day: pd.Timestamp, stat: str) -> float | None:
    """The prior period's headline as published on `day`: the release's own revision of it."""
    v = as_of(vintages(rows), day)
    if len(v) < 2:
        return None
    s = _stat(v.sort_values("date").iloc[:-1], stat)
    return round(s, 4) if s is not None and np.isfinite(s) else None


def _revision(got: dict, now: float | None) -> dict:
    prev = got.get("previous")
    return {"previous_now": now,
            "revision": round(now - prev, 4) if now is not None and prev is not None else None}


def alfred_fetch(key: str, years: int = YEARS) -> Fetch:
    """One ALFRED request per series: every vintage period from `years` before the day to the day (the table's
    read; the history's is FETCH_YEARS), with observations from OBS_BACK years before that (`observation_start`)."""
    from .data import fred

    def get(sid: str, day: pd.Timestamp) -> list[dict]:
        start = (day - pd.DateOffset(years=years)).date()
        data = fred._get("series/observations", key, series_id=sid,
                         observation_start=str(observation_start(start).date()),
                         realtime_start=str(start), realtime_end=str(day.date()))
        return data.get("observations", [])

    return get


def build(day, events_today: list[dict], fetch: Fetch | None, histories: dict | None = None,
          history_fetch: Fetch | None = None, log_fn: Callable[[str], None] = print) -> dict:
    """The pack's `surprises` section for the tracked releases among `events_today`. `histories`, when given, is
    filled with each fetched series' last HISTORY_N releases (`history`), for the page only, from a second read
    (`history_fetch`, FETCH_YEARS back; without one, the table's own read): it is not in the section, so the section
    is the same with or without it, and a series whose history fails is left out of `histories` (logged)."""
    day = pd.Timestamp(day).normalize()
    start = pd.Timestamp((day - pd.DateOffset(years=YEARS)).date())
    since = pd.Timestamp((day - pd.DateOffset(years=FETCH_YEARS)).date()) if history_fetch else start
    keys = list(dict.fromkeys(e.get("event_key") for e in events_today if e.get("event_key") in RELEASES))
    items, missing = [], []
    for key in keys:
        for sid, name, units, stat in RELEASES[key]:
            base = {"event_key": key, "series": sid, "name": name, "units": units,
                    "surprise_units": surprise_units(units), "stat": stat,
                    "proxy_rule": "previous first print" if stat == "level" else f"mean of the last {TREND_N} first prints"}
            if fetch is None:
                missing.append(base | {"reason": NOT_FETCHED, "kind": "not_fetched"})
                continue
            rows = None
            try:
                rows = fetch(sid, day)
                got = score(first_prints(rows, stat, start), day, stat)
                if "missing" not in got:
                    got |= _revision(got, previous_now(rows, day, stat))
            except Exception as e:  # noqa: BLE001 - one series failing is a gap in the table, not a stop
                log_fn(f"  surprises {sid}: fetch failed: {type(e).__name__}: {e}"[:300])
                got = {"missing": FETCH_FAILED}
            if "missing" in got:
                missing.append(base | {"reason": got["missing"], "kind": missing_kind(got["missing"])})
            else:
                # Every item says why it has no size, in the reader's words; null when sized (the planner,
                # 2026-12-03).
                items.append(base | got | ({"size_reason": None, "size_reason_key": None} if got["size"] is not None
                                           else {"size_reason": size_reason(got["n_history"], got["typical"]),
                                                 "size_reason_key": size_reason_key(got["n_history"],
                                                                                    got["typical"])}))
            if histories is not None and rows is not None:
                try:
                    wide = history_fetch(sid, day) if history_fetch else rows
                    histories[sid] = {"event_key": key, "name": name, "units": units, "stat": stat,
                                      "releases": history(wide, stat, day, since)}
                except Exception as e:  # noqa: BLE001 - the page's history is an aid; the table stands without it
                    log_fn(f"  surprises: no history for {sid} ({type(e).__name__}: {e})"[:200])
    return {"version": VERSION, "label": LABEL, "asof": str(day.date()), "rule": RULE, "proxy_note": PROXY_NOTE,
            "items": items, "missing": missing,
            "note": None if keys else "no tracked release today"}
