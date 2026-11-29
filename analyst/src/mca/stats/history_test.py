"""The fixed, tested function that scores a principle against history.

The agent never does its own math. It translates a principle's conditions
and prediction into a small structured spec; this function runs it and
returns the number of cases, the hit rate, and the rate on ordinary days.

Spec (JSON):
{
  "conditions": [{"series": "macro_chg_bp:DGS10", "op": ">", "value": 10}],
  "target": "SOXX",
  "benchmark": "SPY",          # optional: judge target minus benchmark
  "horizon": 5,                # trading days after the trigger day's close
  "expect": "under",           # up | down | over | under (over/under need a benchmark)
  "start": "2000-01-01",       # optional
  "min_gap": 5                 # optional, default = horizon (keeps cases independent)
}

Series names:
  feature:<name>          any column of features.FEATURES
  return:<TICKER>         one-day return of a ticker
  return_<N>d:<TICKER>    N-day return (e.g. return_5d:SPY)
  z:<TICKER>              one-day return in robust-z units (typical daily moves)
  macro:<SERIES>          level of a macro series (e.g. macro:VIXCLS)
  macro_chg_bp:<SERIES>   one-day change in basis points (yields, spreads)
"""

from __future__ import annotations

import operator
import re
from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy import stats as sps

from ..panel import Panel
from . import features as feats
from . import robust
from .analogs import forward_returns, outcome_stats, trigger_dates

OPS = {">": operator.gt, ">=": operator.ge, "<": operator.lt, "<=": operator.le}
EXPECT = {"up", "down", "over", "under"}
_RET_N = re.compile(r"^return_(\d{1,3})d$")


class SpecError(ValueError):
    pass


@dataclass
class Resolver:
    panel: Panel
    _features: pd.DataFrame | None = None

    def features(self) -> pd.DataFrame:
        if self._features is None:
            self._features = feats.compute(self.panel)
        return self._features

    def series(self, name: str) -> pd.Series:
        if ":" not in name:
            raise SpecError(f"series '{name}' needs a kind prefix, e.g. 'return:SPY'")
        kind, arg = name.split(":", 1)
        p = self.panel
        idx = p.dates
        if kind == "feature":
            f = self.features()
            if arg not in f.columns:
                raise SpecError(f"unknown feature '{arg}'. Known: {', '.join(f.columns)}")
            return f[arg]
        if kind in ("return", "z") or _RET_N.match(kind):
            if not p.has(arg):
                raise SpecError(f"no price history for '{arg}'")
            c = p.close[arg]
            if kind == "return":
                return c.pct_change(fill_method=None)
            if kind == "z":
                return robust.rolling_robust_z(c.pct_change(fill_method=None))
            n = int(_RET_N.match(kind).group(1))
            return c.pct_change(n, fill_method=None)
        if kind in ("macro", "macro_chg_bp"):
            s = p.macro_series(arg)
            if s.empty:
                raise SpecError(f"no macro series '{arg}'")
            s = s.reindex(idx).ffill(limit=3)
            return s if kind == "macro" else s.diff() * 100
        raise SpecError(f"unknown series kind '{kind}'")


def validate(spec: dict) -> dict:
    if not isinstance(spec, dict):
        raise SpecError("spec must be an object")
    allowed = {"conditions", "target", "benchmark", "horizon", "expect", "start", "min_gap"}
    extra = set(spec) - allowed
    if extra:
        raise SpecError(f"unknown keys: {sorted(extra)}")
    conds = spec.get("conditions")
    if not conds or not isinstance(conds, list):
        raise SpecError("conditions must be a non-empty list")
    for c in conds:
        if set(c) - {"series", "op", "value"} or c.get("op") not in OPS:
            raise SpecError(f"bad condition {c}; op must be one of {list(OPS)}")
        if not isinstance(c.get("value"), (int, float)):
            raise SpecError(f"condition value must be a number: {c}")
    h = spec.get("horizon")
    if not isinstance(h, int) or not 1 <= h <= 252:
        raise SpecError("horizon must be an integer from 1 to 252 trading days")
    if spec.get("expect") not in EXPECT:
        raise SpecError(f"expect must be one of {sorted(EXPECT)}")
    if spec["expect"] in ("over", "under") and not spec.get("benchmark"):
        raise SpecError("expect over/under needs a benchmark")
    if not isinstance(spec.get("target"), str):
        raise SpecError("target must be a ticker")
    return spec


def run(panel: Panel, spec: dict, asof=None, list_dates: int = 200) -> dict:
    """Run a history test. Only data up to `asof` (default: latest) is used."""
    spec = validate(dict(spec))
    p = panel.asof(asof) if asof is not None else panel
    res = Resolver(p)
    mask = pd.Series(True, index=p.dates)
    for c in spec["conditions"]:
        s = res.series(c["series"]).reindex(p.dates)
        mask &= OPS[c["op"]](s, c["value"]).fillna(False)
    if spec.get("start"):
        mask &= p.dates >= pd.Timestamp(spec["start"])

    h = spec["horizon"]
    tgt = spec["target"]
    if not p.has(tgt):
        raise SpecError(f"no price history for target '{tgt}'")
    fr = forward_returns(p.close[tgt], h)
    bench = spec.get("benchmark")
    if bench:
        if not p.has(bench):
            raise SpecError(f"no price history for benchmark '{bench}'")
        fr = fr - forward_returns(p.close[bench], h)
    fr = fr.reindex(p.dates)
    known = fr.notna()
    if spec.get("start"):
        known &= p.dates >= pd.Timestamp(spec["start"])

    dates = trigger_dates(mask & known, spec.get("min_gap", h))
    pending = trigger_dates(mask & ~known & (p.dates >= p.dates[max(0, len(p.dates) - h)]), 1)

    hit = {"up": lambda v: v > 0, "over": lambda v: v > 0, "down": lambda v: v < 0, "under": lambda v: v < 0}[spec["expect"]]
    case_vals = fr.reindex(dates)
    base_vals = fr[known]
    hits = int(hit(case_vals).sum())
    n = int(case_vals.notna().sum())
    base_rate = float(hit(base_vals).mean()) if len(base_vals) else np.nan
    p_value = float(sps.binomtest(hits, n, base_rate, alternative="greater").pvalue) if n and 0 < base_rate < 1 else None

    return {
        "spec": spec,
        "asof": p.last_date().date().isoformat(),
        "n": n,
        "hits": hits,
        "hit_rate": hits / n if n else None,
        "ordinary_hit_rate": base_rate,
        "ordinary_n": int(len(base_vals)),
        "p_value_vs_ordinary": p_value,
        "cases": outcome_stats(case_vals),
        "ordinary": outcome_stats(base_vals),
        "first_case": dates[0].date().isoformat() if n else None,
        "last_case": dates[-1].date().isoformat() if n else None,
        "dates": [d.date().isoformat() for d in dates[-list_dates:]],
        "pending": [d.date().isoformat() for d in pending],  # triggered, window not closed yet
        "note": ("Fewer than 20 cases: treat the hit rate as a rough guide." if n < 20 else None),
    }
