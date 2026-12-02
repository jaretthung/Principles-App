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
  z:<TICKER>              one-day return in robust-z units (usual daily swings)
  macro:<SERIES>          level of a macro series (e.g. macro:VIXCLS)
  macro_chg_bp:<SERIES>   one-day change in basis points (yields, spreads)

Brief labels (counted labels only, as mca causes counts them: from briefs the
model wrote before the next session opened). Each is 2 on a day with a strong
label (a reported cause whose timing fits, or no cause found), 1 with a weak
one, 0 on a day with a counted brief but no such label, and empty (no case,
never "no") on a day with no counted brief. So `>= 2` is strong labels only,
`>= 1` includes weak ones:
  cause:<cause_type>              the day's cause is of this kind
  via:<path>                      the day's cause travelled by this path
  card_cause:<TICKER>:<cause_type>  a card on TICKER has a cause of this kind
  relation:<TICKER>:<relation>    a card on TICKER moved with_day, against_day, ...
  surprise:<EVENT>                not yet: needs the surprise table

Library extensions (the standard principles library, library.toml; analyst/schema/library_and_sectors.md). Only
with extended=True; the owner's principles (learn) never see them, and run()'s output for any spec it already
accepted is unchanged (tests/golden):
  surprise:<SERIES>         a release's size in typical surprises on its release session (first print against
                            the naive proxy, point-in-time, as surprises.py scores it); empty on other days
  macro_chg_<N>d_bp:<SERIES>  N-session change in basis points
  ratio:<A>/<B>             ratio of two adjusted closes
  ratio_chg_<N>d:<A>/<B>    N-session change of that ratio, a fraction (like return_<N>d)
  macro:POLICY_PATH         DGS2 minus the fed funds target mid (DFEDTAR before 2008-12-16), in %
  target "macro:<SERIES>"   judged by its change in basis points over the window; expect up or down, no benchmark
  window_from               "close" (default) or "prior_close": the window starts at the close before the
                            trigger session, so it includes the release day. Only with surprise: conditions,
                            which are known before the move they are tested against.
"""

from __future__ import annotations

import operator
import re
from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy import stats as sps

from .. import surprises
from ..panel import Panel
from . import features as feats
from . import robust
from .analogs import forward_returns, outcome_stats, trigger_dates

OPS = {">": operator.gt, ">=": operator.ge, "<": operator.lt, "<=": operator.le}
EXPECT = {"up", "down", "over", "under"}
_RET_N = re.compile(r"^return_(\d{1,3})d$")


class SpecError(ValueError):
    pass


WINDOW_FROM = ("close", "prior_close")
PRIOR_CLOSE_KINDS = ("surprise",)          # event:<KEY> is deferred: the calendar does not mark unscheduled meetings
NO_DISPLAY = frozenset({"PCOPPUSDM"})      # FRED reprint restriction: never a target, condition or display series
POLICY_PATH = "POLICY_PATH"
RANGE_START = pd.Timestamp("2008-12-16")   # the Fed's target became a range (DFEDTARU/DFEDTARL) on this day
_MACRO_CHG_N = re.compile(r"^macro_chg_(\d{1,3})d_bp$")
_RATIO_CHG_N = re.compile(r"^ratio_chg_(\d{1,3})d$")


LABEL_KINDS = ("cause", "via", "card_cause", "relation")


def _label_enums() -> dict[str, list[str]]:
    from ..brief import DRAFT_SCHEMA

    card = DRAFT_SCHEMA["properties"]["cards"]["items"]["properties"]
    return {"cause_type": card["cause_type"]["enum"], "via": card["via"]["items"]["enum"],
            "relation": card["relation_to_day"]["enum"]}


@dataclass
class Resolver:
    panel: Panel
    labels: list[dict] | None = None      # causes.brief_labels output; late ones are dropped here
    _features: pd.DataFrame | None = None
    extended: bool = False                # the library's series kinds (never for the owner's principles)
    first_prints: dict[str, pd.DataFrame] | None = None   # series -> surprises.first_prints-shaped frame

    def macro(self, name: str) -> pd.Series:
        """A stored macro series, or (extended) the derived POLICY_PATH; raw, not reindexed."""
        if self.extended and name == POLICY_PATH:
            return self.policy_path()
        s = self.panel.macro_series(name)
        if s.empty:
            raise SpecError(f"no macro series '{name}'")
        return s

    def policy_path(self) -> pd.Series:
        p = self.panel
        d2 = p.macro_series("DGS2")
        if d2.empty:
            raise SpecError("POLICY_PATH needs DGS2")
        mid = (p.macro_series("DFEDTARU") + p.macro_series("DFEDTARL")) / 2
        old = p.macro_series("DFEDTAR")
        if not old.empty:
            mid = mid.combine_first(old[old.index < RANGE_START])
        mid = mid.dropna().sort_index()
        mid = mid.reindex(mid.index.union(d2.index)).ffill(limit=5).reindex(d2.index)
        return (d2 - mid).dropna()

    def ratio(self, arg: str) -> pd.Series:
        a, sep, b = arg.partition("/")
        if not sep or not a or not b:
            raise SpecError(f"a ratio needs two tickers, e.g. ratio:CPER/GLD (got '{arg}')")
        for t in (a, b):
            if not self.panel.has(t):
                raise SpecError(f"no price history for '{t}'")
        c = self.panel.close
        return (c[a] / c[b]).reindex(self.panel.dates)

    def surprise_series(self, sid: str) -> pd.Series:
        if sid not in surprises.SERIES_STAT:
            raise SpecError(f"unknown surprise series '{sid}'. Known: {', '.join(sorted(surprises.SERIES_STAT))}")
        if self.first_prints is None:
            raise SpecError("'surprise:' needs the stored first prints (release_first_prints)")
        fp = self.first_prints.get(sid)
        if fp is None or fp.empty:
            raise SpecError(f"no first prints stored for '{sid}'")
        idx = self.panel.dates
        out = pd.Series(np.nan, index=idx)
        for day, size in surprises.sizes(fp, surprises.SERIES_STAT[sid]).items():
            pos = int(idx.searchsorted(day))       # the session on or after the release day
            if pos < len(idx) and (idx[pos] - day).days <= 4 and np.isfinite(size):
                out.iloc[pos] = size
        return out

    def _extended(self, kind: str, arg: str) -> pd.Series | None:
        """The library's kinds; None for a kind the base resolver handles."""
        idx = self.panel.dates
        if kind == "surprise":
            return self.surprise_series(arg)
        if kind == "ratio":
            return self.ratio(arg)
        m = _RATIO_CHG_N.match(kind)
        if m:
            n = int(m.group(1))
            if not 1 <= n <= 252:
                raise SpecError("N in ratio_chg_<N>d must be 1 to 252")
            return self.ratio(arg).pct_change(n, fill_method=None)
        m = _MACRO_CHG_N.match(kind)
        if m:
            n = int(m.group(1))
            if not 1 <= n <= 252:
                raise SpecError("N in macro_chg_<N>d_bp must be 1 to 252")
            return self.macro(arg).reindex(idx).ffill(limit=3).diff(n) * 100
        if kind in ("macro", "macro_chg_bp") and arg == POLICY_PATH:
            s = self.macro(arg).reindex(idx).ffill(limit=3)
            return s if kind == "macro" else s.diff() * 100
        return None

    def label_series(self, kind: str, arg: str) -> pd.Series:
        if self.labels is None:
            raise SpecError(f"'{kind}:' needs the stored brief labels; run it through mca history-test")
        enums = _label_enums()
        parts = arg.split(":")
        if kind in ("card_cause", "relation") and len(parts) != 2:
            raise SpecError(f"'{kind}:' needs a ticker and a value, e.g. {kind}:NVDA:...")
        value = parts[-1]
        allowed = enums["via"] if kind == "via" else enums["relation"] if kind == "relation" else enums["cause_type"]
        if value not in allowed:
            raise SpecError(f"unknown {kind} value '{value}'. Known: {', '.join(allowed)}")
        ticker = parts[0] if len(parts) == 2 else None
        counted = [x for x in self.labels if x["source"] == "brief" and not x["late"]]
        out = pd.Series(np.nan, index=self.panel.dates)
        days = pd.DatetimeIndex(sorted({x["date"] for x in counted})).intersection(out.index)
        out[days] = 0.0
        for x in counted:
            day_row = x["relation"] == "day"
            if kind == "cause":
                hit = day_row and x["cause_type"] == value
            elif kind == "via":
                hit = day_row and value in x["via"].split("+")
            elif kind == "card_cause":
                hit = not day_row and x["instrument"] == ticker and x["cause_type"] == value
            else:
                hit = not day_row and x["instrument"] == ticker and x["relation"] == value
            if hit and x["date"] in out.index:
                out[x["date"]] = max(out[x["date"]], 1.0 if x["tier"] == "weak" else 2.0)
        return out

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
        if self.extended:
            got = self._extended(kind, arg)
            if got is not None:
                return got
        if kind in LABEL_KINDS:
            return self.label_series(kind, arg)
        if kind == "surprise":
            raise SpecError("surprise:<EVENT> needs the surprise table (first prints from ALFRED), not built yet")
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


def _tokens(name: str) -> set[str]:
    """Every series or ticker a series name refers to (for the NO_DISPLAY deny-list)."""
    arg = name.split(":", 1)[-1]
    return {t for part in arg.split("/") for t in part.split(":")}


def validate(spec: dict, extended: bool = False) -> dict:
    if not isinstance(spec, dict):
        raise SpecError("spec must be an object")
    allowed = {"conditions", "target", "benchmark", "horizon", "expect", "start", "min_gap"}
    if extended:
        allowed = allowed | {"window_from"}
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
    if extended:
        _validate_extended(spec)
    return spec


def _validate_extended(spec: dict) -> None:
    names = [str(c.get("series", "")) for c in spec["conditions"]]
    if spec.get("window_from", "close") not in WINDOW_FROM:
        raise SpecError(f"window_from must be one of {list(WINDOW_FROM)}")
    if spec.get("window_from") == "prior_close":
        bad = [n for n in names if n.split(":", 1)[0] not in PRIOR_CLOSE_KINDS]
        if bad:
            raise SpecError(f"window_from prior_close needs every condition known before the move "
                            f"({', '.join(PRIOR_CLOSE_KINDS)}:); not {bad}")
    if spec["target"].startswith("macro:"):
        if spec.get("benchmark"):
            raise SpecError("a macro: target takes no benchmark")
        if spec["expect"] not in ("up", "down"):
            raise SpecError("a macro: target is judged up or down")
    used = set().union(*(_tokens(n) for n in names + [spec["target"], str(spec.get("benchmark") or "")]))
    if used & NO_DISPLAY:
        raise SpecError(f"not allowed (licence): {sorted(used & NO_DISPLAY)}")


def uses_labels(spec: dict) -> bool:
    return any(str(c.get("series", "")).split(":", 1)[0] in LABEL_KINDS for c in spec.get("conditions") or [])


@dataclass
class Cases:
    """What run() computes before it summarises: the library reads these directly."""
    panel: Panel
    spec: dict
    res: Resolver
    mask: pd.Series          # every condition held at the trigger close
    evaluable: pd.Series     # every condition series has a value
    outcome: pd.Series       # the target's move over the window, by trigger date (NaN while open or missing)
    known: pd.Series
    dates: pd.DatetimeIndex  # triggers kept after min_gap, window closed
    pending: pd.DatetimeIndex
    stretched: dict | None = None   # extended only: trigger -> reason, a window over more than h + 2 sessions


def _cases(panel: Panel, spec: dict, asof=None, labels: list[dict] | None = None, extended: bool = False,
           first_prints: dict[str, pd.DataFrame] | None = None) -> Cases:
    """`spec` is already validated (with the same `extended`)."""
    p = panel.asof(asof) if asof is not None else panel
    mask, res, evaluable = _conditions(p, spec, labels, extended, first_prints)
    if spec.get("start"):
        mask &= p.dates >= pd.Timestamp(spec["start"])

    h = spec["horizon"]
    tgt = spec["target"]
    prior = spec.get("window_from", "close") == "prior_close"
    if extended and tgt.startswith("macro:"):
        # No forward fill: a missing or stale value at either end is never scored.
        lvl = res.macro(tgt.split(":", 1)[1]).reindex(p.dates)
        fr = (lvl.shift(-(h - 1)) - lvl.shift(1)) * 100 if prior else (lvl.shift(-h) - lvl) * 100
    elif prior:
        fr = None
        for t, sign in ((tgt, 1), (spec.get("benchmark"), -1)):
            if not t:
                continue
            if not p.has(t):
                raise SpecError(f"no price history for {'target' if sign == 1 else 'benchmark'} '{t}'")
            c = p.close[t].reindex(p.dates)
            r = c.shift(-(h - 1)) / c.shift(1) - 1
            fr = r if fr is None else fr - r
    else:
        if not p.has(tgt):
            raise SpecError(f"no price history for target '{tgt}'")
        fr = forward_returns(p.close[tgt], h)
        bench = spec.get("benchmark")
        if bench:
            if not p.has(bench):
                raise SpecError(f"no price history for benchmark '{bench}'")
            fr = fr - forward_returns(p.close[bench], h)
        fr = fr.reindex(p.dates)
        if extended:
            # A window counted over a fund's own closes stretches past a missing one. One missing close is
            # tolerated; a window over more than h + 2 sessions (a halt or a hole in the provider's closes) is
            # not scored (the reviewer, 2026-12-02). run() keeps its rule.
            stretched = {}
            for t in [tgt] + ([bench] if bench else []):
                pos = pd.Series(np.arange(len(p.dates)), index=p.dates)[p.close[t].reindex(p.dates).notna()]
                span = pos.shift(-h) - pos
                for d, n in span[span > h + 2].items():
                    stretched.setdefault(d, f"the {t} window covers {int(n)} sessions for {h} closes (a halt or "
                                            "a gap in the provider's closes)")
            fr[list(stretched)] = np.nan
    known = fr.notna()
    if spec.get("start"):
        known &= p.dates >= pd.Timestamp(spec["start"])

    dates = trigger_dates(mask & known, spec.get("min_gap", h))
    end = h - 1 if prior else h
    pending = trigger_dates(mask & ~known & (p.dates >= p.dates[max(0, len(p.dates) - max(end, 1))]), 1)
    return Cases(p, spec, res, mask, evaluable, fr, known, dates, pending,
                 stretched if extended and not prior and not tgt.startswith("macro:") else None)


def cases(panel: Panel, spec: dict, asof=None, labels: list[dict] | None = None,
          first_prints: dict[str, pd.DataFrame] | None = None) -> Cases:
    """The library's entry point: the extended spec language, validated here."""
    return _cases(panel, validate(dict(spec), extended=True), asof, labels, True, first_prints)


def run(panel: Panel, spec: dict, asof=None, list_dates: int = 200, labels: list[dict] | None = None) -> dict:
    """Run a history test. Only data up to `asof` (default: latest) is used. `labels` (causes.brief_labels)
    serves the brief-label series."""
    spec = validate(dict(spec))
    c = _cases(panel, spec, asof, labels)
    p, fr, known, dates, pending = c.panel, c.outcome, c.known, c.dates, c.pending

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
        **(_label_note(c.res, p) if uses_labels(spec) else {}),
    }


def _conditions(p: Panel, spec: dict, labels, extended: bool = False,
                first_prints: dict[str, pd.DataFrame] | None = None) -> tuple[pd.Series, Resolver, pd.Series]:
    res = Resolver(p, labels, extended=extended, first_prints=first_prints)
    mask = pd.Series(True, index=p.dates)
    evaluable = pd.Series(True, index=p.dates)
    for c in spec["conditions"]:
        s = res.series(c["series"]).reindex(p.dates)
        mask &= OPS[c["op"]](s, c["value"]).fillna(False)
        evaluable &= s.notna()
    return mask, res, evaluable


def condition_days(panel: Panel, spec: dict, labels: list[dict] | None = None) -> pd.DatetimeIndex:
    """The days on which every condition held at the close (no horizon, no gap): a principle's forward
    triggers are taken from these."""
    mask, _, _ = _conditions(panel, validate(dict(spec)), labels)
    return mask.index[mask.to_numpy(dtype=bool)]


def _label_note(res: Resolver, p: Panel) -> dict:
    """Brief labels start when the writer started: say how few days they cover."""
    days = sorted({x["date"] for x in res.labels or [] if x["source"] == "brief" and not x["late"]
                   and x["date"] in p.dates})
    return {"label_days": len(days), "labels_from": days[0].date().isoformat() if days else None,
            "label_note": (f"Brief labels cover {len(days)} days" + (f" from {days[0].date()}" if days else "")
                           + ": judge this principle on its forward record; the ordinary-day rate is over all "
                             "days, labelled or not.")}
