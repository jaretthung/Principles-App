"""What followed each stored cause: the counts for learning cause and effect. Read-only.

Labels come from two places, kept apart:
- brief labels: the day cause and each card's cause_type, via and
  relation_to_day from a brief the model wrote. A label counts only if every
  model run for that day finished before the next session opened; a brief
  written later could have seen what followed, so it is listed as "written
  after the fact, not counted".
- release labels: the scheduled releases in calendar_events (KEY_RELEASES and
  FOMC), labelled by code, for RELEASE_INSTRUMENTS.

For each label (a day and an instrument), code measures from stored closes:
- the move 1, 5 and 20 sessions after the close, in the instrument's usual
  daily swings on the day;
- follow-through: the 5-session move continued the day's direction;
- give-back: more than half of the day's move came back within 5 sessions.

The base rate for a label is the same instrument's earlier days that moved
the same way by at least about 80% of the size (analogs.similar_move, which
also keeps its days 20 sessions apart), whatever their cause, with outcomes
known by the label's day. similar_move asks only when the day moved at least
2 usual daily swings, so smaller moves are counted in their own "small" rows,
with no base.

Labels in one cell within CLUSTER_GAP sessions of each other count as one
case: their windows overlap, so they are not separate evidence. A cell's rate
is the mean over its clusters (each cluster the mean of its members), and the
95% interval is Wilson's with n = clusters. The base is many days, so it is
treated as fixed: the interval on the difference is the rate's interval minus
the base. A cell shows a rate only with at least MIN_N clusters.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .. import clock
from . import robust
from .analogs import forward_returns, similar_move_z

HORIZONS = (1, 5, 20)
MAIN_H = 5
CLUSTER_GAP = 5
MIN_N = 10
Z95 = 1.959964
RELEASE_KEYS = ("JOBS", "CPI", "PPI", "GDP", "PCE", "RETAIL_SALES", "FOMC")
RELEASE_INSTRUMENTS = ("SPY", "TLT")
NO_CAUSE = {"none_found", None}
BIG = 2.0   # similar_move's min_today: below it there is no same-size base


def tier(basis: str | None, cause_type: str | None, verdict: str | None) -> str:
    """strong: a reported cause whose timing fits the move; none: no cause found; weak: the rest."""
    if basis == "unexplained" or cause_type in NO_CAUSE:
        return "none"
    return "strong" if basis == "reported" and verdict == "fits" else "weak"


def next_open(day) -> pd.Timestamp:
    """The next session's open after `day`, in New York time."""
    d = pd.Timestamp(day).normalize() + pd.Timedelta(days=1)
    while not clock.is_trading_day(d):
        d += pd.Timedelta(days=1)
    return clock.eastern(clock.session(d)[0])


RUN_BOUND = pd.Timedelta(hours=2)   # the longest workflow timeout: a run started at `at` ended by at + this


def _finished(u: dict) -> pd.Timestamp | None:
    """When a run's model calls ended: finished_at, or for an entry written before it was stored, the latest
    it can have ended (`at`, the run's start, plus the workflow timeout)."""
    if u.get("finished_at"):
        return pd.Timestamp(u["finished_at"])
    return pd.Timestamp(u["at"]) + RUN_BOUND if u.get("at") else None


def written_in_time(day, usage: list[dict] | None) -> bool | None:
    """True if every model run for `day` had finished before the next open; None if the model never wrote it."""
    runs = [u for u in usage or [] if u.get("written_by") == "model"]
    if not runs:
        return None
    cutoff = next_open(day)
    return all((t := _finished(u)) is not None and t < cutoff for u in runs)


def brief_labels(briefs) -> tuple[list[dict], dict]:
    """One label for the day cause (on SPY) and one per card with a ticker, from model-written briefs."""
    labels, seen = [], {"days": 0, "code_written": 0, "late_days": 0, "cards_without_ticker": 0}
    for b in briefs:
        r = b.get("rendered") or {}
        day = pd.Timestamp(b["date"]).normalize()
        seen["days"] += 1
        in_time = written_in_time(day, b.get("usage"))
        if r.get("written_by") != "model" or in_time is None:
            seen["code_written"] += 1
            continue
        late = not in_time
        seen["late_days"] += late
        version = r.get("version")
        dc = r.get("day_cause") or {}
        rows = [("SPY", dc, "day")]
        for c in r.get("cards") or []:
            if not c.get("ticker"):
                seen["cards_without_ticker"] += 1
                continue
            rows.append((c["ticker"], c, c.get("relation_to_day")))
        for ticker, c, rel in rows:
            fit = c.get("cause_fit") or {}
            labels.append({
                "source": "brief", "date": day, "instrument": ticker, "version": version,
                "cause_type": c.get("cause_type"), "via": "+".join(sorted(c.get("via") or [])) or "-",
                "relation": rel, "basis": c.get("basis"),
                "tier": tier(c.get("basis"), c.get("cause_type"), fit.get("verdict")), "late": late})
    return labels, seen


def release_labels(events: pd.DataFrame, instruments=RELEASE_INSTRUMENTS) -> list[dict]:
    if events is None or events.empty:
        return []
    ev = events[events["event_key"].isin(RELEASE_KEYS)]
    return [{"source": "release", "date": pd.Timestamp(d).normalize(), "instrument": t, "version": None,
             "cause_type": k, "via": "-", "relation": "release", "basis": "scheduled", "tier": "code",
             "late": False}
            for k, d in zip(ev["event_key"], ev["date"]) for t in instruments]


def followed(fr: float, r0: float) -> bool:
    """The move `MAIN_H` sessions on (fr) kept the day's direction (r0)."""
    return bool(np.sign(fr) == np.sign(r0))


def gave_back(fr: float, r0: float) -> bool:
    """More than half of the day's move (r0) came back by `MAIN_H` sessions on (fr)."""
    return bool(np.sign(fr) == -np.sign(r0) and abs(fr) > 0.5 * abs(r0))


@dataclass
class Series:
    """One instrument's daily returns, robust z, usual swing and forward returns, computed once."""
    close: pd.Series
    rets: pd.Series = field(init=False)
    z: pd.Series = field(init=False)
    scale: pd.Series = field(init=False)
    fwd: dict = field(init=False)

    def __post_init__(self):
        raw = self.close
        self.close = raw.dropna()
        # On the panel's sessions: the day after a missing close has no return (not a two-day one), as in the
        # daily checks (quality.py) (the reviewer's B3, 2026-12-02).
        self.rets = raw.pct_change(fill_method=None).dropna()
        self.z = robust.rolling_robust_z(self.rets)
        self.scale = robust.rolling_scale(self.rets)
        self.fwd = {h: forward_returns(self.close, h) for h in HORIZONS}

    def outcome(self, day: pd.Timestamp, asof: pd.Timestamp) -> dict | None:
        """What followed `day`, knowable by `asof`; None if the instrument has no return that day."""
        if day not in self.rets.index or not np.isfinite(self.scale.get(day, np.nan)):
            return None
        r0, s = float(self.rets[day]), float(self.scale[day])
        last = self.close.index[self.close.index <= asof]
        pos = self.close.index.get_loc(day)
        out = {"r0": r0, "z0": float(self.z[day]), "pending": True}
        for h in HORIZONS:
            known = pos + h < len(self.close) and self.close.index[pos + h] <= last[-1]
            f = float(self.fwd[h][day]) if known else np.nan
            out[f"swings_{h}"] = f / s if np.isfinite(f) else None
        f5 = out[f"swings_{MAIN_H}"]
        if f5 is not None and r0 != 0:
            fr = f5 * s
            out.update(pending=False, follow=followed(fr, r0), give_back=gave_back(fr, r0))
        out["base"] = self.base(day)
        return out

    def base(self, day: pd.Timestamp) -> dict | None:
        """Earlier same-direction moves of at least about 80% of the size, with outcomes known by `day`."""
        dates, rule = similar_move_z(self.z, day)
        if not rule:
            return None
        pos = self.close.index.get_loc(day)
        known_by = self.close.index[max(pos, 0)]
        rows = []
        for b in dates:
            p = self.close.index.get_loc(b)
            if p + MAIN_H >= len(self.close) or self.close.index[p + MAIN_H] > known_by:
                continue
            fr, r0 = float(self.fwd[MAIN_H][b]), float(self.rets[b])
            rows.append((followed(fr, r0), gave_back(fr, r0),
                         fr / float(self.scale[b]), abs(float(self.z[b]))))
        if not rows:
            return None
        a = np.array(rows, dtype=float)
        return {"rule": rule, "n": len(rows), "follow": float(a[:, 0].mean()), "give_back": float(a[:, 1].mean()),
                "median_swings_5": float(np.median(a[:, 2])), "median_size": float(np.median(a[:, 3]))}


def wilson(p: float, n: int, z: float = Z95) -> tuple[float, float]:
    """Wilson score interval for a rate p over n cases (p may be a mean of cluster fractions)."""
    if n <= 0:
        return (float("nan"), float("nan"))
    d = 1 + z * z / n
    mid = (p + z * z / (2 * n)) / d
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    # At p = 0 or 1 the bound is exactly 0 or 1; floating error must not make a zero difference look clear.
    return (0.0 if p <= 0 else max(0.0, mid - half), 1.0 if p >= 1 else min(1.0, mid + half))


def clusters(rows: list[dict], sessions: pd.DatetimeIndex, gap: int = CLUSTER_GAP) -> list[list[dict]]:
    """Group rows whose days are within `gap` sessions of the cluster's first day."""
    pos = {d: i for i, d in enumerate(sessions)}
    out: list[list[dict]] = []
    start = None
    for r in sorted(rows, key=lambda r: r["date"]):
        p = pos.get(r["date"])
        if out and p is not None and start is not None and p - start <= gap:
            out[-1].append(r)
        else:
            out.append([r])
            start = p
    return out


def summarize(rows: list[dict], sessions: pd.DatetimeIndex) -> dict:
    """Rates over clusters for rows with a known 5-session outcome, against their base."""
    done = [r for r in rows if not r["outcome"]["pending"]]
    cl = clusters(done, sessions)
    out = {"labels": len(rows), "pending": len(rows) - len(done), "clusters": len(cl)}
    if not cl:
        return out
    for k in ("follow", "give_back"):
        p = float(np.mean([np.mean([r["outcome"][k] for r in c]) for c in cl]))
        out[k] = p
        out[f"{k}_ci"] = wilson(p, len(cl))
    out["median_swings_5"] = float(np.median([r["outcome"][f"swings_{MAIN_H}"] for r in done]))
    out["median_size"] = float(np.median([abs(r["outcome"]["z0"]) for r in done]))
    # The difference compares like with like: only cases with a base (an earlier same-size move with a
    # known outcome), the rate over those cases against the mean of their bases.
    based = [c for c in ([r for r in c if r["outcome"]["base"]] for c in cl) if c]
    out["based"] = len(based)
    if based:
        for k in ("follow", "give_back", "median_swings_5", "median_size"):
            out[f"base_{k}"] = float(np.mean([np.mean([r["outcome"]["base"][k] for r in c]) for c in based]))
        for k in ("follow", "give_back"):
            p = float(np.mean([np.mean([r["outcome"][k] for r in c]) for c in based]))
            lo, hi = wilson(p, len(based))
            out[f"{k}_diff"] = p - out[f"base_{k}"]
            out[f"{k}_diff_ci"] = (lo - out[f"base_{k}"], hi - out[f"base_{k}"])
    return out


def cell_key(r: dict) -> tuple:
    """Brief cards pool across tickers (the pattern is the cause type); a release is read per instrument."""
    o = r["outcome"]
    on = "cards" if r["source"] == "brief" and r["relation"] != "day" else r["instrument"]
    return (r["source"], r["version"] or "-", r["cause_type"] or "-", r["via"], r["relation"] or "-", on,
            "up" if o["r0"] > 0 else "down" if o["r0"] < 0 else "flat",
            "big" if abs(o["z0"]) >= BIG else "small")


def table(labels: list[dict], panel, asof=None) -> dict:
    """The what-followed table: cells with main (strong, or no-cause, or code) and weak columns, the late list."""
    asof = pd.Timestamp(asof or panel.close.index[-1]).normalize()
    series: dict[str, Series] = {}
    rows, missing = [], 0
    for lab in labels:
        t = lab["instrument"]
        if t not in panel.close.columns:
            missing += 1
            continue
        if t not in series:
            series[t] = Series(panel.close[t])
        o = series[t].outcome(lab["date"], asof)
        if o is None:
            missing += 1
            continue
        rows.append({**lab, "outcome": o})
    sessions = panel.close.index
    counted = [r for r in rows if not r["late"]]
    cells: dict[tuple, dict] = {}
    for key in sorted({cell_key(r) for r in counted}):
        members = [r for r in counted if cell_key(r) == key]
        main = [r for r in members if r["tier"] != "weak"]
        weak = [r for r in members if r["tier"] == "weak"]
        cells[key] = {"main": summarize(main, sessions), "weak": summarize(weak, sessions),
                      "strong": sum(r["tier"] == "strong" for r in members)}
    tested = [c["main"] for c in cells.values() if c["main"].get("based", 0) >= MIN_N]
    clear = sum(1 for m in tested for k in ("follow", "give_back")
                if m[f"{k}_diff_ci"][0] > 0 or m[f"{k}_diff_ci"][1] < 0)
    return {"asof": asof.date().isoformat(), "cells": cells, "late": [r for r in rows if r["late"]],
            "labels": len(labels), "unmeasured": missing,
            "chance": {"cells_tested": len(tested), "comparisons": 2 * len(tested),
                       "expected_by_chance": round(0.05 * 2 * len(tested), 1), "clear": clear}}


def _pct(x) -> str:
    return "-" if x is None or (isinstance(x, float) and not np.isfinite(x)) else f"{x:.0%}"


def _rate(m: dict, k: str) -> str:
    if m["clusters"] < MIN_N:
        return f"too few ({m['clusters']})"
    s = f"{_pct(m[k])}"
    if m.get("based", 0) >= MIN_N:
        lo, hi = m[f"{k}_diff_ci"]
        on = "" if m["based"] == m["clusters"] else f" on the {m['based']} cases with one"
        s += f"; base {_pct(m['base_' + k])}{on} (diff {m[k + '_diff']:+.0%}, 95% {lo:+.0%} to {hi:+.0%})"
    return s


def render(t: dict, seen: dict | None = None) -> str:
    lines = [f"WHAT FOLLOWED EACH CAUSE (read-only; stored briefs and closes to {t['asof']})"]
    if seen is not None:
        lines.append(f"Briefs: {seen['days']} days; {seen['code_written']} written by code (no labels); "
                     f"{seen['late_days']} written after the fact (listed below, not counted).")
    lines += [
        (f"Rule: what followed = the move {MAIN_H} sessions after the close, in usual daily swings. "
         f"follow = it kept the day's direction; give-back = more than half of the day's move came back. "
         f"Base = the same instrument's earlier moves in the same direction of at least about 80% of the size "
         f"(any cause; only for moves of 2 usual daily swings or more). Labels in a cell within {CLUSTER_GAP} "
         f"sessions count as one case; rates are over cases. Main column: a reported cause whose timing fits, "
         f"no cause found, or a scheduled release; weak column: other causes. A rate needs {MIN_N} cases."),
        ""]
    for key, c in t["cells"].items():
        src, version, ct, via, rel, on, direction, size = key
        m, w = c["main"], c["weak"]
        head = (f"{src:7} {ct} via {via}, {rel}, on {on}, {direction}, {size}"
                + (f" [{version}]" if version != "-" else ""))
        lines.append(head)
        strong = f", {c['strong']} strong" if src == "brief" else ""
        lines.append(f"  main: {m['clusters']} cases ({m['labels']} labels{strong}, "
                     f"{m['pending']} pending); follow {_rate(m, 'follow')}; give-back {_rate(m, 'give_back')}")
        if "median_size" in m:
            size_s = f"  size: day median {m['median_size']:.1f} swings"
            if "base_median_size" in m:
                size_s += f", base median {m['base_median_size']:.1f}"
            lines.append(size_s + f"; median {MAIN_H}-session move {m.get('median_swings_5', 0):+.1f} swings")
        if w["labels"]:
            lines.append(f"  weak: {w['clusters']} cases ({w['labels']} labels); follow {_rate(w, 'follow')}; "
                         f"give-back {_rate(w, 'give_back')}")
    ch = t["chance"]
    lines += ["", (f"{len(t['cells'])} cells shown; {ch['cells_tested']} have {MIN_N}+ cases with a base, so "
                   f"{ch['comparisons']} differences are tested. By chance alone about {ch['expected_by_chance']} "
                   f"would look this clear at 95%; {ch['clear']} do.")]
    if t["late"]:
        lines += ["", "Written after the fact, not counted:"]
        for r in t["late"]:
            o = r["outcome"]
            f5 = o.get(f"swings_{MAIN_H}")
            lines.append(f"  {r['date'].date()} {r['instrument']} {r['cause_type']} via {r['via']} ({r['relation']}): "
                         f"day {o['z0']:+.1f} swings, then {'pending' if f5 is None else f'{f5:+.1f}'}")
    if t["unmeasured"]:
        lines.append(f"{t['unmeasured']} labels name an instrument or day with no stored closes.")
    return "\n".join(lines)
