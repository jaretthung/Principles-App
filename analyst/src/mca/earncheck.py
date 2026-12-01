"""Read-only checks of Alpha Vantage's earnings history before any of it is stored (`mca earnbackfill --compare`).

Stored rows are never rewritten, and a wrong before-open / after-close label would tie a past case to the wrong
session. So before --write, two checks:

1. Against Finnhub (`compare_finnhub`): for each Alpha Vantage report within WINDOW_DAYS of a stored Finnhub row
   for the same name, do the two agree on the date, the timing (bmo/amc), the actual EPS and the estimate?
   Finnhub's calendar is free for about a month, so only recent reports can be matched.
2. Against prices (`timing_check`), over the whole history: the first session that could react to a report
   (before the open: the report date; after the close: the next session) should usually move more, net of SPY,
   than the session before it. For each name and decade: the share of reports where the session the stated
   timing implies moves more than the session before it, and the same share with the timing flipped. Real
   timings should win clearly; timings filled in by default look like a coin flip. A report dated on a day with
   no session (a weekend, a holiday) points both timings at the same sessions, so it is counted as `non_session`
   and left out of both shares.

Neither check writes anything. `timing_from` supports storing timing only from a year the check supports:
earlier rows keep their EPS and estimate, and their time becomes "not known".
"""

from __future__ import annotations

import pandas as pd

from .earnbackfill import WINDOW_DAYS

EPS_TOL = 0.005               # EPS equal to the half cent, as stats/earnings.EPS_INLINE
BENCH = "SPY"


def _num(x):
    v = pd.to_numeric(x, errors="coerce")
    return None if pd.isna(v) else float(v)


def _time(x):
    return x if isinstance(x, str) and x else None


def compare_finnhub(fetched: pd.DataFrame, stored: pd.DataFrame | None, window_days: int = WINDOW_DAYS) -> dict:
    """Per matched report (nearest stored Finnhub row of the same name within the window), agree or differ on
    date, timing, actual and estimate. Counts, and every row that differs on anything."""
    out = {"matched": 0, "fields": {f: {"agree": 0, "differ": 0, "missing": 0}
                                    for f in ("date", "time_et", "actual", "expected")}, "differing": []}
    if fetched is None or fetched.empty or stored is None or stored.empty:
        return out
    if "source" not in stored.columns:
        return out
    fin = stored[stored["source"].astype(str).eq("finnhub")
                 & stored["event_key"].astype(str).str.startswith("EARNINGS:")].copy()
    if fin.empty:
        return out
    fin["date"] = pd.to_datetime(fin["date"]).dt.normalize()
    win = pd.Timedelta(days=window_days)
    for _, r in fetched.iterrows():
        d = pd.Timestamp(r["date"]).normalize()
        cand = fin[(fin["event_key"] == r["event_key"]) & ((fin["date"] - d).abs() <= win)]
        if cand.empty:
            continue
        f = cand.loc[(cand["date"] - d).abs().idxmin()]
        out["matched"] += 1
        row = {"ticker": r["ticker"], "av_date": str(d.date()), "finnhub_date": str(f["date"].date())}
        diff = False
        pairs = {"date": (d, f["date"]), "time_et": (_time(r.get("time_et")), _time(f.get("time_et"))),
                 "actual": (_num(r.get("actual")), _num(f.get("actual"))),
                 "expected": (_num(r.get("expected")), _num(f.get("expected")))}
        for k, (a, b) in pairs.items():
            if a is None or b is None:
                out["fields"][k]["missing"] += 1
                continue
            same = abs(a - b) < EPS_TOL if k in ("actual", "expected") else a == b
            out["fields"][k]["agree" if same else "differ"] += 1
            if not same:
                diff = True
                row[f"av_{k}"], row[f"finnhub_{k}"] = (str(a.date()), str(b.date())) if k == "date" else (a, b)
        if diff:
            out["differing"].append(row)
    return out


def _reaction(sessions: pd.DatetimeIndex, day: pd.Timestamp, timing: str) -> tuple | None:
    """(first session that could react, the session before it) for a report on `day` with `timing`."""
    i = sessions.searchsorted(day, side="left" if timing == "bmo" else "right")
    if i <= 0 or i >= len(sessions):
        return None
    return sessions[i], sessions[i - 1]


def timing_check(fetched: pd.DataFrame, closes: pd.DataFrame, bench: str = BENCH) -> dict:
    """Per name and decade, and per decade over all names: reports with a timing and prices on both sessions,
    the share where the implied session moves more (net of `bench`) than the session before it, and that
    share with the timing flipped. `closes`: adjusted closes, dates x tickers, including `bench`."""
    flip = {"bmo": "amc", "amc": "bmo"}
    empty = {"names": {}, "decades": {}, "untimed": 0, "no_prices": 0}
    if fetched is None or fetched.empty or closes is None or closes.empty or bench not in closes.columns:
        return {**empty, "untimed": 0 if fetched is None else len(fetched)}
    rets = closes.sort_index().pct_change(fill_method=None)
    rows, untimed, no_prices = [], 0, 0
    for _, r in fetched.iterrows():
        t, timing, d = r["ticker"], _time(r.get("time_et")), pd.Timestamp(r["date"]).normalize()
        if timing not in flip:
            untimed += 1
            continue
        if t not in rets.columns:
            no_prices += 1
            continue
        net = (rets[t] - rets[bench]).dropna()
        if d not in net.index:
            # Not a session (a weekend or holiday, or no price that day): before the open and after the close
            # point at the same pair of sessions, so the report cannot tell the two timings apart.
            if len(net) and net.index[0] < d < net.index[-1]:
                rows.append({"ticker": t, "decade": f"{d.year // 10 * 10}s", "non_session": True})
            else:
                no_prices += 1
            continue
        res = {}
        for name, tm in (("implied", timing), ("flipped", flip[timing])):
            pair = _reaction(net.index, d, tm)
            res[name] = None if pair is None else abs(net[pair[0]]) > abs(net[pair[1]])
        if res["implied"] is None or res["flipped"] is None:
            no_prices += 1
            continue
        rows.append({"ticker": t, "decade": f"{d.year // 10 * 10}s", "non_session": False, **res})
    if not rows:
        return {**empty, "untimed": untimed, "no_prices": no_prices}
    df = pd.DataFrame(rows)

    def share(g):
        ok = g[~g["non_session"]]
        return {"reports": len(ok), "non_session": int(g["non_session"].sum()),
                "implied_wins": round(float(ok["implied"].mean()), 3) if len(ok) else None,
                "flipped_wins": round(float(ok["flipped"].mean()), 3) if len(ok) else None}

    names = {t: {dec: share(gd) for dec, gd in g.groupby("decade")} for t, g in df.groupby("ticker")}
    decades = {dec: share(g) for dec, g in df.groupby("decade")}
    return {"names": names, "decades": decades, "untimed": untimed, "no_prices": no_prices}


def timing_from(add: pd.DataFrame, year: int | None) -> pd.DataFrame:
    """Rows before `year` keep their date, EPS and estimate; their time becomes not known (None)."""
    if year is None or add is None or add.empty:
        return add
    x = add.copy()
    early = pd.to_datetime(x["date"]).dt.year < int(year)
    x["time_et"] = x["time_et"].astype(object).where(~early, None)
    return x


MIN_REPORTS = 10              # a name-decade needs this many reports with prices to claim a session
MIN_GAP = 0.15                # implied_wins - flipped_wins at or above this keeps the decade's timings
MIN_IMPLIED = 0.6             # and the implied session must move more in at least this share of reports


def _decade(d) -> str:
    return f"{pd.Timestamp(d).year // 10 * 10}s"


def timing_rule(add: pd.DataFrame, fetched: pd.DataFrame, closes: pd.DataFrame | None, year: int | None,
                min_reports: int = MIN_REPORTS, min_gap: float = MIN_GAP,
                min_implied: float = MIN_IMPLIED) -> tuple[pd.DataFrame, dict]:
    """Keep a row's timing (bmo/amc) only where the prices support it; the date, EPS and estimate stay.

    Per name and decade, from every report fetched for that name (`fetched`, not only the rows to add):
    - a report before `year` (--timing-from) has its timing left not known, whatever the evidence;
    - a name with no price history: every timing not known;
    - a decade with fewer than `min_reports` reports that prices can judge: not known (not enough evidence);
    - a decade where implied_wins - flipped_wins < `min_gap`: not known (the timing does not pick the session
      that moved);
    - a decade where implied_wins < `min_implied`: not known (the implied session is not usually the one that
      moved, even if the flipped one is worse; e.g. a company reporting outside US hours);
    - otherwise kept.
    Returns (rows with time_et nulled where not kept, per name {decade: {kept, reason, reports, implied_wins,
    flipped_wins}}). Nothing is fetched and nothing is written here."""
    if add is None or add.empty:
        return add, {}
    no_bench = closes is None or closes.empty or BENCH not in closes.columns
    check = {"names": {}} if no_bench else timing_check(fetched, closes)
    x = add.copy()
    x["time_et"] = x["time_et"].astype(object)
    decisions: dict = {}
    for t in sorted(x["ticker"].unique()):
        rows = x["ticker"] == t
        per = check["names"].get(t)
        out: dict = {}
        for dec in sorted({_decade(d) for d in x.loc[rows, "date"]}):
            start = int(dec[:4])
            s = (per or {}).get(dec) or {}
            info = {"reports": s.get("reports", 0), "implied_wins": s.get("implied_wins"),
                    "flipped_wins": s.get("flipped_wins")}
            if year is not None and start + 9 < int(year):
                kept, why = False, f"before --timing-from {year}"
            elif no_bench:
                kept, why = False, f"no {BENCH} prices to measure the move against"
            elif per is None:
                kept, why = False, "no price history for this name"
            elif info["reports"] < min_reports:
                kept, why = False, f"fewer than {min_reports} reports with prices ({info['reports']})"
            elif info["implied_wins"] - info["flipped_wins"] < min_gap:
                kept, why = False, (f"timing does not pick the session that moved (implied {info['implied_wins']} "
                                    f"vs flipped {info['flipped_wins']}, gap under {min_gap})")
            elif info["implied_wins"] < min_implied:
                kept, why = False, (f"the implied session moved more in only {info['implied_wins']} of reports "
                                    f"(under {min_implied})")
            else:
                kept, why = True, (f"implied {info['implied_wins']} vs flipped {info['flipped_wins']} "
                                   f"over {info['reports']} reports")
            out[dec] = {"kept": kept, "reason": why, **info}
            if not kept:
                x.loc[rows & (x["date"].map(_decade) == dec), "time_et"] = None
        decisions[t] = out
    if year is not None:                       # a decade straddling the year: rows before it are not known too
        x.loc[pd.to_datetime(x["date"]).dt.year < int(year), "time_et"] = None
    return x, decisions
