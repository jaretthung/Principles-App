"""The standard principles library: library.toml's claims, scored by the same engine as the owner's principles.

Design: analyst/schema/library_and_sectors.md (as amended by the planner and the reviewer, 2026-12-02). No model
is called. Two panels per version, never blended:
- history (in-sample): computed once on the panel as of the version's `added` close, then frozen in
  library_versions;
- since added (out of sample): triggers dated after `added`, recomputed nightly into library_board.
A trigger in (added - horizon, added] falls in neither: its window straddles the day the claim was added.
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

import numpy as np
import pandas as pd

from . import clock, explainers, surprises
from .panel import BOARD_ONLY_MACRO, HISTORY_ONLY_SERIES, Panel
from .stats import features as feats
from .stats import history_test
from .stats.analogs import trigger_dates
from .stats.history_test import NO_DISPLAY, Resolver, SpecError

VERSION = "library/1"
PATH = Path(__file__).with_name("library.toml")
MIN_N = 20
KINDS = ("forward", "tracker", "slow")
REGIMES = ("policy", "curve", "credit", "inflation")
POLICY_BAND = 0.25            # POLICY_PATH beyond +/- one standard move (percentage points) is a move priced
BREAKEVEN = 2.5               # 10-year breakeven, %
CREDIT_WINDOW = 250           # HYG/IEF against its trailing median over this many sessions
LAST_N = 5
HISTORY_LABEL = "History — the claim was written knowing this period (in-sample)"
SINCE_LABEL = "Since added (out of sample)"
TRIGGERED_NOTE = "fired (may not count as a new case)"
BUCKETS = {
    "policy": {"hikes_priced": "hikes priced (2-year above the funds target mid by more than 0.25)",
               "flat": "no move priced (2-year within 0.25 of the funds target mid)",
               "cuts_priced": "cuts priced (2-year below the funds target mid by more than 0.25)"},
    "curve": {"inverted": "curve inverted (10-year below 2-year)", "normal": "curve not inverted"},
    "credit": {"credit_tight": "credit tight (HYG/IEF above its 1-year median)",
               "credit_wide": "credit wide (HYG/IEF at or below its 1-year median)"},
    "inflation": {"breakeven_above_2_5": "10-year breakeven above 2.5%",
                  "breakeven_at_or_below_2_5": "10-year breakeven at or below 2.5%"},
}
# The page's short label for each bucket; BUCKETS holds the full definition (shown as `detail`).
BUCKET_LABELS = {"hikes_priced": "hikes priced", "flat": "no move priced", "cuts_priced": "cuts priced",
                 "inverted": "curve inverted", "normal": "curve not inverted",
                 "credit_tight": "credit tight", "credit_wide": "credit wide",
                 "breakeven_above_2_5": "breakeven above 2.5%", "breakeven_at_or_below_2_5": "breakeven 2.5% or below"}
THEMES = {"rates_policy": "Rates and the Fed", "inflation": "Inflation", "dollar_commodities": "Dollar and commodities",
          "credit": "Credit", "equity_leadership": "Equity leadership", "volatility": "Volatility"}
# Plain names for the FRED series the library reads (a fund is shown by its ticker).
SERIES_LABELS = {"DGS2": "2-year Treasury yield", "DGS10": "10-year Treasury yield",
                 "DFII10": "10-year real yield (TIPS)", "T10YIE": "10-year breakeven inflation", "VIXCLS": "VIX",
                 "T10Y3M": "10-year minus 3-month Treasury spread", "T10Y2Y": "10-year minus 2-year Treasury spread",
                 "SAHMREALTIME": "Sahm rule recession indicator"}
# Features a library condition reads: (what, unit, sessions). "log" is a log change, shown as a percent.
FEATURE_WORDS = {"curve_chg_20d_bp": ("the 2s10s curve (10-year minus 2-year)", "bp", 20),
                 "y10_chg_20d_bp": ("the 10-year Treasury yield", "bp", 20),
                 "vix_chg_1d": ("VIX", "log", 1),
                 "stock_bond_corr_60d": ("the 60-session stock-bond correlation", "level", None)}
# The unit of a condition's value, by series kind: the threshold in library.toml is in this unit (test_library).
KIND_UNITS = {"return": "fraction", "ratio_chg": "fraction", "macro_chg": "bp", "surprise": "typical surprises",
              "macro": "level"}
RELEASE_WORDS = {"JOBS": "jobs report", "RETAIL_SALES": "retail sales", "JOBLESS_CLAIMS": "jobless claims",
                 "INDUSTRIAL_PRODUCTION": "industrial production", "HOUSING_STARTS": "housing starts"}
ERRORS = (SpecError, KeyError, TypeError, ValueError)
_ID = re.compile(r"^[a-z0-9_]+$")


class LibraryError(ValueError):
    pass


# ---------------------------------------------------------------- the file


def load(path: Path = PATH) -> list[dict]:
    """Every entry, validated. Refuses the file (LibraryError) rather than skip a bad entry."""
    raw = tomllib.loads(Path(path).read_text())
    entries = raw.get("principle") or []
    seen = set()
    keys = set(explainers.calendar_keys()) | set(explainers._toml())
    for e in entries:
        where = f"{e.get('id')} v{e.get('version')}"
        if not isinstance(e.get("id"), str) or not _ID.match(e["id"]):
            raise LibraryError(f"{where}: id must be a lower-case slug")
        if not isinstance(e.get("version"), int) or e["version"] < 1:
            raise LibraryError(f"{where}: version must be 1, 2, ...")
        if (e["id"], e["version"]) in seen:
            raise LibraryError(f"{where}: duplicate id and version")
        seen.add((e["id"], e["version"]))
        if e.get("kind") not in KINDS:
            raise LibraryError(f"{where}: kind must be one of {KINDS}")
        if e.get("theme") not in THEMES:
            raise LibraryError(f"{where}: theme must be one of {tuple(THEMES)}")
        if not str(e.get("statement", "")).strip():
            raise LibraryError(f"{where}: a statement is required")
        if not hasattr(e.get("added"), "isoformat"):
            raise LibraryError(f"{where}: added must be a date")
        if ("chain" in e) == ("steps" in e):
            raise LibraryError(f"{where}: give a chain (an explainers.toml key) or inline steps, not both")
        if "chain" in e and e["chain"] not in keys:
            raise LibraryError(f"{where}: unknown chain '{e['chain']}'")
        for st in e.get("steps", []):
            if set(st) - {"text", "instrument", "sign"} or st.get("sign") not in (-1, 0, 1) or not st.get("text"):
                raise LibraryError(f"{where}: bad step {st}")
        if not set(e.get("regimes", [])) <= set(REGIMES):
            raise LibraryError(f"{where}: regimes must be among {REGIMES}")
        if e["kind"] == "forward":
            if not str(e.get("fails_when", "")).strip():
                raise LibraryError(f"{where}: a forward entry needs fails_when")
            try:
                history_test.validate(dict(e["test_spec"]), extended=True)
            except (SpecError, KeyError, TypeError) as err:
                raise LibraryError(f"{where}: {err}") from err
        else:
            if "test_spec" in e or not isinstance(e.get("display"), dict) or not e["display"].get("series"):
                raise LibraryError(f"{where}: a {e['kind']} entry has a display series and no test_spec")
        words = set(re.findall(r"[A-Za-z0-9_]+", repr(e)))
        if words & NO_DISPLAY:
            raise LibraryError(f"{where}: not allowed (licence): {sorted(words & NO_DISPLAY)}")
    return entries


def current(entries: list[dict]) -> list[dict]:
    """The newest version of each id, in file order."""
    top: dict[str, int] = {}
    for e in entries:
        top[e["id"]] = max(top.get(e["id"], 0), e["version"])
    return [e for e in entries if e["version"] == top[e["id"]]]


def superseded_count(entries: list[dict], e: dict) -> int:
    return sum(1 for x in entries if x["id"] == e["id"] and x["version"] < e["version"])


def chain(e: dict) -> dict:
    if "chain" in e:
        t = explainers._toml()[e["chain"]]
        return {"event": e["chain"], "chain_if": t.get("chain_if"),
                "steps": [{"text": s["text"], "instrument": s.get("instrument") or None, "sign": s.get("sign", 0)}
                          for s in t.get("steps", [])]}
    return {"event": None, "chain_if": None,
            "steps": [{"text": s["text"], "instrument": s.get("instrument") or None, "sign": s["sign"]}
                      for s in e["steps"]]}


# ---------------------------------------------------------------- words and units


def units(spec: dict) -> str:
    if spec["target"].startswith("macro:"):
        return "bp"
    return "pp" if spec["expect"] in ("over", "under") else "%"


def _shown(v: float, u: str) -> float:
    """An outcome in the page's units: bp as computed, fractions as percent or percentage points."""
    return float(v) if u == "bp" else float(v) * 100


def _num(x: float) -> str:
    return f"{x:g}"


def series_label(name: str) -> str:
    """A target or display series in plain words: a fund by its ticker, a FRED series by its name."""
    kind, _, arg = name.partition(":")
    if kind == "macro":
        return SERIES_LABELS.get(arg, arg)
    if kind == "feature":
        return FEATURE_WORDS.get(arg, (feats.FEATURES.get(arg, arg),))[0]
    return arg or name


def target_label(spec: dict) -> str:
    """"2-year Treasury yield", "XLE vs SPY"."""
    t = series_label(spec["target"])
    return f"{t} vs {spec['benchmark']}" if spec.get("benchmark") else t


def condition_unit(series: str) -> str:
    """The unit a condition's value is written in (KIND_UNITS; a feature's from FEATURE_WORDS)."""
    kind, _, arg = series.partition(":")
    if kind == "feature":
        return {"bp": "bp", "log": "log", "level": "level"}[FEATURE_WORDS[arg][1]]
    m = re.match(r"^(return|ratio_chg|macro_chg)_\d+d(_bp)?$", kind)
    return KIND_UNITS[m.group(1) if m else kind]


def _amount(v: float, op: str, unit: str) -> str:
    """'3% or more', 'more than 25 bp', 'about 22% or more'."""
    x = abs(v)
    shown = {"fraction": f"{_num(round(x * 100, 4))}%", "bp": f"{_num(x)} bp",
             "log": f"about {_num(round((np.exp(x) - 1) * 100))}%"}[unit]
    return f"{shown} or more" if op in (">=", "<=") else f"more than {shown}"


def condition_text(c: dict) -> str:
    name, op, v = c["series"], c["op"], c["value"]
    kind, _, arg = name.partition(":")
    up = op in (">", ">=")
    unit = condition_unit(name)
    if kind == "surprise":
        stat = surprises.SERIES_STAT.get(arg)
        title = surprises_title(arg)
        rule = "the previous first print" if stat == "level" else f"the mean of the last {surprises.TREND_N} first prints"
        n = _num(abs(v))
        many = "s" if abs(v) != 1 else ""
        more = f"{n} typical surprise{many} or more" if op in (">=", "<=") else f"more than {n} typical surprise{many}"
        return f"{title} {more} {'above' if up else 'below'} a naive proxy ({rule}, not a consensus forecast)"
    m = re.match(r"^(return|ratio_chg|macro_chg)_(\d+)d(_bp)?$", kind)
    if m:
        what = arg if m.group(1) == "return" else f"the {arg} ratio" if m.group(1) == "ratio_chg" else series_label(f"macro:{arg}")
        return f"{what} {'rose' if up else 'fell'} {_amount(v, op, unit)} over {m.group(2)} sessions"
    if kind == "feature" and unit in ("bp", "log"):
        what, _u, n = FEATURE_WORDS[arg]
        when = "in a day" if n == 1 else f"over {n} sessions"
        return f"{what} {'rose' if up else 'fell'} {_amount(v, op, unit)} {when}"
    words = {">=": "at {} or above", ">": "above {}", "<=": "at {} or below", "<": "below {}"}
    return f"{series_label(name)} {words[op].format(_num(v))}"


def spec_text(spec: dict) -> str:
    h, t = spec["horizon"], spec["target"]
    tname = series_label(t)
    if spec["expect"] in ("over", "under"):
        move = f"{tname} {'beats' if spec['expect'] == 'over' else 'lags'} {spec['benchmark']}"
    else:
        move = f"{tname} {'higher' if spec['expect'] == 'up' else 'lower'}"
    if spec.get("window_from") == "prior_close":
        when = "by the close" if h == 1 else f"from the prior close over {h} sessions"
    else:
        when = f"over the next {h} session{'s' if h != 1 else ''}"
    # Where a surprise entry's history can start (the planner, 2026-12-02): the first print ALFRED holds, by month
    # (one print in December 1996 is not "available from 1996").
    starts = sorted({expected_start(f"first_print:{c['series'].split(':', 1)[1]}")
                     for c in spec["conditions"] if c["series"].startswith("surprise:")})
    return (" and ".join(condition_text(c) for c in spec["conditions"]) + f" → {move} {when}"
            + (f"; first prints available from {starts[-1]:%B %Y}" if starts else ""))


def surprises_title(sid: str) -> str:
    """A surprise series' release name, as in condition_text."""
    return next((n for rels in surprises.RELEASES.values() for s, n, _u, _t in rels if s == sid), sid)


# ---------------------------------------------------------------- regimes


def regimes(p: Panel) -> pd.DataFrame:
    """Each session's bucket in every regime block, from daily series we store (None where a series has no
    value at that close)."""
    res = Resolver(p, extended=True)
    idx = p.dates
    out = pd.DataFrame(index=idx, columns=list(REGIMES), dtype=object)

    def macro(name):
        try:
            return res.macro(name).reindex(idx).ffill(limit=3)
        except SpecError:
            return pd.Series(np.nan, index=idx)

    pp = macro(history_test.POLICY_PATH)
    out["policy"] = np.where(pp.isna(), None, np.where(pp > POLICY_BAND, "hikes_priced",
                                                       np.where(pp < -POLICY_BAND, "cuts_priced", "flat")))
    curve = macro("T10Y2Y")
    if curve.isna().all():
        curve = macro("DGS10") - macro("DGS2")
    out["curve"] = np.where(curve.isna(), None, np.where(curve < 0, "inverted", "normal"))
    try:
        ratio = res.ratio("HYG/IEF")
        med = ratio.rolling(CREDIT_WINDOW, min_periods=CREDIT_WINDOW).median()
        out["credit"] = np.where(ratio.isna() | med.isna(), None,
                                 np.where(ratio > med, "credit_tight", "credit_wide"))
    except SpecError:
        out["credit"] = None
    be = macro("T10YIE")
    out["inflation"] = np.where(be.isna(), None, np.where(be > BREAKEVEN, "breakeven_above_2_5",
                                                          "breakeven_at_or_below_2_5"))
    return out.replace({np.nan: None})


# ---------------------------------------------------------------- scoring


def _hit(expect: str):
    return (lambda v: v > 0) if expect in ("up", "over") else (lambda v: v < 0)


def _stats(vals: pd.Series, expect: str, u: str) -> dict:
    v = vals.dropna()
    n = int(v.size)
    if n < MIN_N:
        return {"n": n, "hits": None, "hit_rate": None, "too_few": True, "median": None, "p25": None, "p75": None}
    hits = int(_hit(expect)(v).sum())
    shown = v.map(lambda x: _shown(x, u))
    return {"n": n, "hits": hits, "hit_rate": round(hits / n, 4), "too_few": False,
            "median": round(float(shown.median()), 4), "p25": round(float(shown.quantile(0.25)), 4),
            "p75": round(float(shown.quantile(0.75)), 4)}


def _regime_day(p: Panel, d: pd.Timestamp, spec: dict) -> pd.Timestamp | None:
    """The close before the window starts: the prior session for a prior_close window, else the trigger close."""
    if spec.get("window_from") != "prior_close":
        return d
    i = p.dates.get_loc(d)
    return p.dates[i - 1] if i > 0 else None


def bucket_label(block: str, bucket: str | None) -> dict | None:
    """{"id": "hikes_priced", "label": "hikes priced", "detail": the full definition}; None for no bucket."""
    if bucket is None:
        return None
    return {"id": bucket, "label": BUCKET_LABELS[bucket], "detail": BUCKETS[block][bucket]}


def base_label(spec: dict) -> str:
    """What the base rate is computed over: every release day with a size for a surprise condition (the planner,
    2026-12-02), else every session with a value for each condition series."""
    for cond in spec["conditions"]:
        kind, _, sid = cond["series"].partition(":")
        if kind == "surprise":
            rel = next((k for k, rels in surprises.RELEASES.items() for s, *_ in rels if s == sid), sid)
            return f"all {RELEASE_WORDS.get(rel, rel)} release days"
    return "all sessions with data"


def chain_dates(c: history_test.Cases, within: pd.Series | None = None) -> pd.DatetimeIndex:
    """The triggers that are cases, after min_gap: every firing whose window has closed, scored or not (the
    reviewer, 2026-12-02). A trigger whose target value is missing for good keeps its slot (it is listed as
    `unscored`), so a later firing inside its min_gap is not a new case. history_test.run keeps its own rule."""
    spec, p = c.spec, c.panel
    end = spec["horizon"] - (1 if spec.get("window_from") == "prior_close" else 0)
    closed = pd.Series(np.arange(len(p.dates)) + end <= len(p.dates) - 1, index=p.dates)
    m = c.mask & closed & in_span(p, spec)
    if spec.get("start"):
        m &= p.dates >= pd.Timestamp(spec["start"])
    if within is not None:
        m &= within
    return trigger_dates(m, spec.get("min_gap", spec["horizon"]))


def span_start(p: Panel, spec: dict) -> pd.Timestamp | None:
    """The first close a window may start at: the target's (and the benchmark's) first stored value. Before it a
    firing is no case and holds no slot (the reviewer, 2026-12-02: a fund listed in 2015 must not turn nine years
    of firings into `unscored`). None when the target has no value at all."""
    firsts = []
    for name in [spec["target"]] + ([spec["benchmark"]] if spec.get("benchmark") else []):
        if name.startswith("macro:"):
            sid = name.split(":", 1)[1]
            s = p.macro[sid] if sid in p.macro.columns else pd.Series(dtype=float)
        else:
            s = p.close[name] if name in p.close.columns else pd.Series(dtype=float)
        f = s.reindex(p.dates).first_valid_index()
        if f is None:
            return None
        firsts.append(f)
    return max(firsts)


def in_span(p: Panel, spec: dict) -> pd.Series:
    """Triggers whose window starts on or after span_start (a prior_close window starts the session before)."""
    first = span_start(p, spec)
    if first is None:
        return pd.Series(False, index=p.dates)
    i = p.dates.get_loc(first) + (1 if spec.get("window_from") == "prior_close" else 0)
    return pd.Series(np.arange(len(p.dates)) >= i, index=p.dates)


def _unscored_reason(p: Panel, spec: dict, d: pd.Timestamp) -> str:
    """Why a closed window has no outcome: which value is missing at its start or end."""
    end = _end(p, d, spec)
    start = _regime_day(p, d, spec) or d
    t = spec["target"]
    if t.startswith("macro:"):
        sid = t.split(":", 1)[1]
        lvl = p.macro[sid] if sid in p.macro.columns else pd.Series(dtype=float)
        gone = [str(x.date()) for x in (start, end) if pd.isna(lvl.get(x, np.nan))]
        return f"{sid} has no value for {' and '.join(gone) or 'the window'}"
    names = [t] + ([spec["benchmark"]] if spec.get("benchmark") else [])
    gone = [f"{n} on {x.date()}" for n in names for x in (start, end)
            if n not in p.close.columns or pd.isna(p.close[n].get(x, np.nan))]
    return "no close for " + (", ".join(gone) if gone else f"{', '.join(names)} over the window")


def panel_card(c: history_test.Cases, cases_at: pd.DatetimeIndex, base_mask: pd.Series, reg: pd.DataFrame,
               e: dict, label: str) -> dict:
    """One panel's scorecard: the cases at `cases_at`, the base rate over `base_mask` (closed windows on days
    every condition series has a value)."""
    spec, p = c.spec, c.panel
    u = units(spec)
    case_vals = c.outcome.reindex(cases_at)
    base_vals = c.outcome[base_mask]
    card = {"label": label, "base_label": base_label(spec), "asof": p.last_date().date().isoformat(),
            **_stats(case_vals, spec["expect"], u)}
    hit = _hit(spec["expect"])
    bv = base_vals.dropna()
    card |= {"base_n": int(bv.size),
             "base_rate": round(float(hit(bv).mean()), 4) if bv.size else None,
             "base_median": round(float(bv.map(lambda x: _shown(x, u)).median()), 4) if bv.size else None}
    pv = None
    if not card["too_few"] and card["base_rate"] is not None and 0 < card["base_rate"] < 1:
        from scipy import stats as sps

        pv = round(float(sps.binomtest(card["hits"], card["n"], card["base_rate"], alternative="greater").pvalue), 4)
    card["p_value_vs_base"] = pv
    kept = case_vals.dropna()
    why = c.stretched or {}
    card["unscored"] = [{"date": d.date().isoformat(), "reason": why.get(d) or _unscored_reason(p, spec, d)}
                        for d in case_vals.index[case_vals.isna()]]
    card["first_case"] = kept.index[0].date().isoformat() if len(kept) else None
    card["last_case"] = kept.index[-1].date().isoformat() if len(kept) else None
    by = {}
    for block in e.get("regimes", []):
        rows = []
        days = [(_regime_day(p, d, spec), d) for d in kept.index]
        for bucket in BUCKETS[block]:
            sel = [d for rd, d in days if rd is not None and reg.at[rd, block] == bucket]
            s = _stats(kept.reindex(sel), spec["expect"], u)
            rows.append({**bucket_label(block, bucket), "n": s["n"], "too_few": s["too_few"],
                         "hit_rate": s["hit_rate"], "median": s["median"]})
        by[block] = rows
    card["by_regime"] = by
    return card


def history(e: dict, p: Panel, first_prints: dict | None = None, labels=None) -> dict:
    """The in-sample panel, as of the version's `added` close (frozen once in library_versions)."""
    added = pd.Timestamp(e["added"])
    c = history_test.cases(p, e["test_spec"], asof=added, labels=labels, first_prints=first_prints)
    reg = regimes(c.panel)
    base = c.known & c.evaluable
    return panel_card(c, chain_dates(c), base, reg, e, HISTORY_LABEL) | (
        {"note": e["note"]} if e.get("note") else {"note": None})


def _end(p: Panel, d: pd.Timestamp, spec: dict) -> pd.Timestamp:
    """The close a trigger's window ends at (past the panel's end: by the NYSE calendar)."""
    h = spec["horizon"] - (1 if spec.get("window_from") == "prior_close" else 0)
    i = p.dates.get_loc(d) + h
    return p.dates[i] if i < len(p.dates) else pd.Timestamp(clock.sessions_after(d.date(), h))


def _state(known: bool, end: pd.Timestamp, last: pd.Timestamp) -> str:
    """scored: the outcome is known; open: the window has not closed; pending: it has, and the value is missing
    (the row's reason says which)."""
    return "scored" if known else "open" if end > last else "pending"


def _reason(p: Panel, spec: dict, end: pd.Timestamp) -> str | None:
    """Why a trigger whose window has closed is still open: its target value is missing or not published."""
    if end > p.last_date():
        return None
    t = spec["target"]
    if t.startswith("macro:"):
        return f"{t.split(':', 1)[1]} for {end.date()} not published yet"
    names = [t] + ([spec["benchmark"]] if spec.get("benchmark") else [])
    return f"no close for {', '.join(names)} on {end.date()} at run time"


def labels_of(e: dict) -> dict:
    """The page's plain labels for an entry: its theme and what it measures."""
    spec = e.get("test_spec")
    return {"theme": {"id": e["theme"], "label": THEMES[e["theme"]]},
            "target_label": target_label(spec) if spec else series_label(e["display"]["series"])}


def entry_board(e: dict, entries: list[dict], p: Panel, reg: pd.DataFrame, first_prints=None, labels=None) -> dict:
    """Tonight's figures for one current entry; `error` holds a short reason if it could not be scored."""
    base = {"id": e["id"], "version": e["version"], "kind": e["kind"], **labels_of(e),
            "superseded_count": superseded_count(entries, e), "error": None}
    if e["kind"] != "forward":
        try:
            return base | {"reading": reading(e, p)}
        except ERRORS as err:
            return base | {"reading": None, "error": f"{type(err).__name__}: {err}"[:200]}
    try:
        return base | _forward_board(e, p, reg, first_prints, labels)
    except ERRORS as err:
        return base | {"since_added": None, "triggered_today": None, "due_today": None, "today_reading": None,
                       "last5": None, "open": None, "regime_today": None,
                       "error": f"{type(err).__name__}: {err}"[:200]}


def _forward_board(e: dict, p: Panel, reg: pd.DataFrame, first_prints, labels) -> dict:
    spec = e["test_spec"]
    added = pd.Timestamp(e["added"])
    c = history_test.cases(p, spec, labels=labels, first_prints=first_prints)
    after = pd.Series(c.panel.dates > added, index=c.panel.dates)
    since = chain_dates(c, after)                        # a fresh min_gap chain from `added`
    card = panel_card(c, since, c.known & c.evaluable & after, reg, e, SINCE_LABEL)
    last = c.panel.last_date()
    u = units(spec)
    hit = _hit(spec["expect"])

    fired = trigger_dates(c.mask, 1)                     # every firing, for open windows and today's flags
    kept = trigger_dates(c.mask, spec.get("min_gap", spec["horizon"]))
    hist_end = added
    rows = []
    for d in kept[-LAST_N:]:
        end = _end(c.panel, d, spec)
        v = c.outcome.get(d, np.nan)
        known = pd.notna(v)
        panel = ("since_added" if d > added else "history" if end <= hist_end else "neither")
        rows.append({"date": d.date().isoformat(), "closes": end.date().isoformat(), "panel": panel,
                     "state": _state(known, end, last),
                     "move": round(_shown(v, u), 4) if known else None,
                     "hit": bool(hit(v)) if known else None,
                     "reason": None if known else _reason(c.panel, spec, end)})
    open_ = []
    for d in fired:
        end = _end(c.panel, d, spec)
        if end >= last and pd.isna(c.outcome.get(d, np.nan)):
            open_.append({"date": d.date().isoformat(), "closes": end.date().isoformat(),
                          "state": _state(False, end, last), "reason": _reason(c.panel, spec, end)})
    due = any(_end(c.panel, d, spec) == last for d in fired[-(spec["horizon"] + 1):])
    today = []
    for cond in spec["conditions"]:
        s = c.res.series(cond["series"]).reindex(c.panel.dates)
        val = s.iloc[-1]
        today.append({"series": cond["series"], "value": None if pd.isna(val) else round(float(val), 6),
                      "reason": None if pd.notna(val) else _today_reason(cond["series"], last),
                      "carried_from": _carried_from(c.panel, cond["series"]) if pd.notna(val) else None})
    return {"since_added": card,
            "triggered_today": bool(c.mask.iloc[-1]), "due_today": bool(due),
            "today_reading": today, "last5": rows, "open": open_,
            "regime_today": {b: bucket_label(b, reg.at[last, b]) for b in e.get("regimes", [])}}


def _today_reason(series: str, last: pd.Timestamp) -> str:
    """Why a condition has no value at the last close. A FRED series the job fetches for the boards only
    (DFII10, SAHMREALTIME) may be missing without the day being incomplete, so the board says so."""
    if series.startswith("surprise:"):
        return "no release today"
    sid = series.split(":", 1)[1] if ":" in series else series
    if series.split(":", 1)[0].startswith("macro") and sid in BOARD_ONLY_MACRO:
        return f"{sid} has no value stored for {last.date()} (fetched for the boards only; not published or not fetched)"
    return "no value at this close"


def _carried_from(p: Panel, series: str) -> str | None:
    """The engine carries a FRED value forward up to 3 sessions (history_test). When today's reading is such a
    carried value, the close it was stored for; None when the series has a value stored for the last close."""
    kind, _, sid = series.partition(":")
    if not kind.startswith("macro") or sid not in p.macro.columns:
        return None
    raw = p.macro[sid].reindex(p.dates)
    if pd.notna(raw.iloc[-1]) or raw.notna().sum() == 0:
        return None
    return raw.last_valid_index().date().isoformat()


STALE_SESSIONS = 5


def _stored(p: Panel, res: Resolver, series: str) -> pd.Series:
    """A series as stored, before any carry: the resolver carries a macro value up to 3 sessions."""
    kind, _, sid = series.partition(":")
    if kind == "macro" and sid in p.macro.columns:
        return p.macro[sid].reindex(p.dates)
    return res.series(series).reindex(p.dates)


def _value_age(raw: pd.Series, shown: pd.Series) -> dict:
    """The close the shown value was stored for, and whether it is older than STALE_SESSIONS sessions (the
    reviewer, 2026-12-02: no "tonight's" label on a two-month-old value). Both null when there is no value."""
    if pd.isna(shown.iloc[-1]) or raw.notna().sum() == 0:
        return {"asof": None, "stale": None}
    at = raw.last_valid_index()
    return {"asof": at.date().isoformat(), "stale": bool(len(raw) - 1 - raw.index.get_loc(at) > STALE_SESSIONS)}


# The units of each tracker or slow display series (the front end prints them as given; the planner, 2026-12-02).
# stock_bond_corr_60d is a 60-session correlation coefficient, from -1 to 1; T10Y3M is a yield spread.
# A correlation has no unit (null), so the page prints the number alone (the planner, 2026-12-02).
DISPLAY_UNITS = {"feature:stock_bond_corr_60d": None, "macro:T10YIE": "%", "macro:T10Y3M": "pp",
                 "macro:SAHMREALTIME": "pp"}


def reading(e: dict, p: Panel) -> dict:
    """A tracker's or slow entry's current state: its display series now and over the last year."""
    res = Resolver(p, extended=True)
    d = e["display"]
    s = res.series(d["series"]).reindex(p.dates).ffill(limit=40)   # monthly series hold until the next print
    raw = _stored(p, res, d["series"])                             # asof and stale say how old the value is
    year = s.iloc[-250:]
    sid = d["series"].split(":", 1)[-1]
    out = {"series": d["series"], "value": None if pd.isna(s.iloc[-1]) else round(float(s.iloc[-1]), 4),
           "units": DISPLAY_UNITS[d["series"]], **_value_age(raw, s),
           "reason": None if pd.notna(s.iloc[-1]) else (
               f"{sid} has no value in the 40 sessions to {p.last_date().date()}"
               + (" (fetched for the boards only)" if sid in BOARD_ONLY_MACRO else "")),
           "history_1y": [{"date": i.date().isoformat(), "value": round(float(v), 4)}
                          for i, v in year.dropna().iloc[::5].items()],
           "note": e.get("note")}
    if d.get("with"):
        w = res.series(d["with"]).reindex(p.dates).ffill(limit=3)
        wraw = _stored(p, res, d["with"])
        out["with"] = {"series": d["with"], "value": None if pd.isna(w.iloc[-1]) else round(float(w.iloc[-1]), 4),
                       "units": DISPLAY_UNITS[d["with"]], **_value_age(wraw, w)}
    if d["series"] == "macro:T10Y3M":
        out["days_inverted_last_250"] = int((year < 0).sum())
    return out


# ---------------------------------------------------------------- the freeze guard
#
# A version's history is frozen once (library_versions is written once), so it is never computed on a short store.
# Each entry's own series must reach back to its expected first date (the reviewer, 2026-12-02). The stored history
# starts at DEPTH_FLOOR (bootstrap: 30 years before 2026) or at the series' first day, whichever is later. A wrong
# date here can only delay a freeze (the entry shows "history not backfilled yet"); it never lets one through early.
DEPTH_FLOOR = "1996-01-01"
DEPTH_TOLERANCE_DAYS = 10          # a listing a few sessions after the nominal date, or the floor's first session
FIRST_PRINT_FLOOR = "1996-01-01"   # boards.FIRST_PRINT_START: the ALFRED backfill's first year
FIRST_PRINT_TOLERANCE_DAYS = 62    # a monthly series' first release in the backfill's first year can be in February
# Each series' first release in ALFRED from the floor on (the planner's firstprints dry run at 5ca16a3, run
# 46826541966: ALFRED has no ICSA vintage before 2009-05-28 and no RSAFS vintage before 2001-06-13). The backfill
# requests no year before these, and the depth check expects first prints from them.
FIRST_PRINT_STARTS = {"CPILFESL": "1996-12-12", "PAYEMS": "1996-01-19", "RSAFS": "2001-06-13", "ICSA": "2009-05-28"}
# Recency and completeness (the planner, 2026-12-02): a frozen history can never be corrected, so before a freeze
# the latest first print must be recent at `added` (one release cycle plus slack) and no full calendar year between
# the start and `added` may be badly short. (slack days, least releases in a full year)
FIRST_PRINT_CADENCE = {"ICSA": (10, 40)}
MONTHLY_CADENCE = (45, 9)
RECENT_SESSIONS = 5                # each series read has a value within 5 sessions of `added`
RECENCY_EXEMPT = {"DFEDTAR", *HISTORY_ONLY_SERIES}   # ended series: no recent value by design
# A daily condition, target or benchmark series has at least this many values on the panel's sessions in each full
# calendar year (about 250 a year; a provider hole in the middle would silently drop triggers from a frozen
# history). Checked against the minimum full-year count the library-versions dry run prints for each series.
DAILY_MIN = 200
FIRST_DATES = {
    # Funds: first trading day (EODHD history may start a few sessions later).
    "SPY": "1993-01-29", "IWM": "2000-05-26", "XLE": "1998-12-22", "XLU": "1998-12-22", "XLY": "1998-12-22",
    "XLP": "1998-12-22", "IGV": "2001-07-13", "SMH": "2000-06-05", "IEF": "2002-07-30", "GLD": "2004-11-18",
    "XHB": "2006-02-06", "USO": "2006-04-10", "KRE": "2006-06-22", "DBA": "2007-01-05", "UUP": "2007-02-20",
    "HYG": "2007-04-11", "CPER": "2011-11-15", "JETS": "2015-04-30",
    # FRED: the series' first observation where it is after the floor.
    "DFII10": "2003-01-02", "T10YIE": "2003-01-02", "DFEDTARU": "2008-12-16", "DFEDTARL": "2008-12-16",
}
# What each regime block reads (BUCKETS); its history is frozen with the version too.
RANGE_START = "2008-12-16"      # the first day of the funds target range (DFEDTAR ended the day before)
REGIME_SERIES = {"policy": ["macro:DGS2", "macro:DFEDTAR", "macro:DFEDTARU", "macro:DFEDTARL"],
                 "curve": ["macro:T10Y2Y"], "credit": ["close:HYG", "close:IEF"], "inflation": ["macro:T10YIE"]}
FEATURE_SERIES = {"curve_chg_20d_bp": ["macro:DGS10", "macro:DGS2"], "y10_chg_20d_bp": ["macro:DGS10"],
                  "vix_chg_1d": ["vix:VIX"]}     # Panel.vix(): the VIX price feed if stored, else FRED's VIXCLS


def stored_series(e: dict, regimes: bool = True) -> list[str]:
    """Every stored series a forward entry's frozen history reads, as "close:T", "macro:SID" or "first_print:SID"
    (without its regime blocks' series unless `regimes`)."""
    spec = e["test_spec"]
    out = []
    for cond in spec["conditions"]:
        kind, _, arg = cond["series"].partition(":")
        if kind == "surprise":
            out.append(f"first_print:{arg}")
        elif kind == "feature":
            out += FEATURE_SERIES[arg]
        elif kind.startswith("macro"):
            out.append(f"macro:{arg}")
        else:                                   # return_Nd:T, ratio_chg_Nd:A/B
            out += [f"close:{t}" for t in arg.split("/")]
    for name in [spec["target"]] + ([spec["benchmark"]] if spec.get("benchmark") else []):
        out.append(name if name.startswith("macro:") else f"close:{name}")
    for block in (e.get("regimes", []) if regimes else []):
        out += REGIME_SERIES[block]
    return list(dict.fromkeys(out))


def expected_start(series: str) -> pd.Timestamp:
    kind, _, sid = series.partition(":")
    if kind == "first_print":
        return max(pd.Timestamp(FIRST_PRINT_FLOOR), pd.Timestamp(FIRST_PRINT_STARTS.get(sid, FIRST_PRINT_FLOOR)))
    if sid == "DFEDTAR":                        # ended 2008-12-15: needed from the floor, not after
        return pd.Timestamp(DEPTH_FLOOR)
    return max(pd.Timestamp(DEPTH_FLOOR), pd.Timestamp(FIRST_DATES.get(sid, DEPTH_FLOOR)))


def depth_gaps(e: dict, p: Panel, first_prints: dict | None) -> list[str]:
    """Why `e`'s history may not be frozen yet: each series that does not reach back to its expected start, as
    "<series> starts <date>, expected <date>" (or "not stored"). Empty when the freeze may go ahead."""
    gaps = []
    for name in stored_series(e):
        kind, _, sid = name.partition(":")
        if sid == "DFEDTAR" and pd.Timestamp(DEPTH_FLOOR) >= pd.Timestamp(RANGE_START):
            continue                            # the single target ended before the floor: nothing to reach back to
        if kind == "first_print":
            fp = (first_prints or {}).get(sid)
            first = pd.Timestamp(fp["released"].min()) if fp is not None and len(fp) else None
            tol = FIRST_PRINT_TOLERANCE_DAYS
        else:
            if kind == "vix":
                kind, sid = ("close", "VIX") if p.has("VIX") else ("macro", "VIXCLS")
            frame = p.macro if kind == "macro" else p.close
            s = frame[sid].dropna() if sid in frame.columns else pd.Series(dtype=float)
            first = s.index.min() if len(s) else None
            tol = DEPTH_TOLERANCE_DAYS
        want = expected_start(name)
        if first is None:
            gaps.append(f"{sid}{' first prints' if kind == 'first_print' else ''} not stored, expected from {want.date()}")
        elif first > want + pd.Timedelta(days=tol):
            gaps.append(f"{sid}{' first prints' if kind == 'first_print' else ''} starts {first.date()}, "
                        f"expected {want.date()}")
    return gaps


def _stored_values(name: str, p: Panel, first_prints: dict | None) -> pd.DatetimeIndex:
    """The dates `name` has a stored value on (first prints: their release dates)."""
    kind, _, sid = name.partition(":")
    if kind == "first_print":
        fp = (first_prints or {}).get(sid)
        return pd.DatetimeIndex(fp["released"]) if fp is not None and len(fp) else pd.DatetimeIndex([])
    if kind == "vix":
        kind, sid = ("close", "VIX") if p.has("VIX") else ("macro", "VIXCLS")
    frame = p.macro if kind == "macro" else p.close
    return frame[sid].dropna().index if sid in frame.columns else pd.DatetimeIndex([])


def daily_year_counts(name: str, p: Panel, end) -> dict[int, int]:
    """The values a daily series has on the panel's sessions in each full calendar year from its first stored value
    to `end` (a partial first or last year is not counted)."""
    have = _stored_values(name, p, None)
    have = have[(have <= pd.Timestamp(end)) & have.isin(p.dates)]
    if not len(have):
        return {}
    first = have.min()
    lo = first.year if first <= pd.Timestamp(first.year, 1, 7) else first.year + 1
    return {y: int((have.year == y).sum()) for y in range(lo, pd.Timestamp(end).year)}


def recency_gaps(e: dict, p: Panel, first_prints: dict | None) -> list[str]:
    """Why `e`'s history may not be frozen yet at its other end and in its middle (the planner and the reviewer,
    2026-12-02):
    - each series it reads (regime series included; ended ones, RECENCY_EXEMPT, not) has a value within
      RECENT_SESSIONS sessions of `added`;
    - each daily condition, target and benchmark series has at least DAILY_MIN values in each full calendar year to
      `added`;
    - each first-print series' latest release before `added` is within one release cycle plus slack, and no full
      calendar year from its expected start to `added` has fewer than the least releases.
    A series with no value at all is left to depth_gaps."""
    added = pd.Timestamp(e["added"])
    sessions = p.dates[p.dates <= added]
    read = stored_series(e, regimes=False)
    gaps = []
    for name in stored_series(e):
        kind, _, sid = name.partition(":")
        have = _stored_values(name, p, first_prints)
        have = have[have <= added]
        if not len(have):
            continue
        last = have.max()
        if kind == "first_print":
            slack, least = FIRST_PRINT_CADENCE.get(sid, MONTHLY_CADENCE)
            if (added - last).days > slack:
                gaps.append(f"{sid} first prints end {last.date()}, expected within {slack} days of added "
                            f"{added.date()}")
            start = expected_start(name)
            for y in range(start.year, added.year):
                if pd.Timestamp(y, 1, 1) < start:
                    continue                    # a year the series only partly covers by design
                n = int((have.year == y).sum())
                if n < least:
                    gaps.append(f"{sid} first prints in {y}: {n}, expected at least {least}")
            continue
        if sid not in RECENCY_EXEMPT and int((sessions > last).sum()) > RECENT_SESSIONS:
            gaps.append(f"{sid} last value {last.date()}, expected within {RECENT_SESSIONS} sessions of added "
                        f"{added.date()}")
        if name in read:
            gaps += [f"{sid} values in {y}: {n}, expected at least {DAILY_MIN}"
                     for y, n in daily_year_counts(name, p, added).items() if n < DAILY_MIN]
    return gaps


def daily_coverage(entries: list[dict], p: Panel) -> list[str]:
    """For the dry run's log: each daily series the forward entries' conditions, targets and benchmarks read, with
    its fewest values in a full calendar year to the last close, so DAILY_MIN is checked against stored data. Then
    the series only their regime blocks read, the same way to their own last value (DFEDTAR ended in 2008), marked
    as not gated: shown so a hole can be seen before a freeze (the planner, 2026-12-02)."""
    names: set[str] = set()
    regime: set[str] = set()
    for e in current(entries):
        if e["kind"] == "forward":
            try:
                names |= {n for n in stored_series(e, regimes=False) if not n.startswith("first_print:")}
                regime |= {n for n in stored_series(e) if not n.startswith("first_print:")}
            except KeyError:
                continue                        # a bad spec: freeze_refusal already lists that entry
    out = []
    for name in sorted(names) + sorted(regime - names):
        have = _stored_values(name, p, None)
        end = p.last_date() if name in names or not len(have) else min(p.last_date(), have.max())
        counts = daily_year_counts(name, p, end)
        sid = name.partition(":")[2]
        note = "" if name in names else " (regime series: not gated)"
        if counts:
            y = min(counts, key=lambda k: (counts[k], k))
            out.append(f"{sid}: fewest values in a full year {counts[y]} ({y}), over {len(counts)} full years{note}")
        else:
            out.append(f"{sid}: no full year stored{note}")
    return out


def freeze_refusal(e: dict, p: Panel, first_prints: dict | None) -> str | None:
    """None when `e`'s version row may be written tonight; else the board's reason. A tracker or slow entry has no
    history to freeze."""
    if e["kind"] != "forward":
        return None
    if pd.Timestamp(e["added"]) > p.last_date():
        return f"added {pd.Timestamp(e['added']).date()} is after the last stored close"
    gaps = history_gaps(e, p, first_prints)
    return f"history not backfilled yet: {'; '.join(gaps)}" if gaps else None


def history_gaps(e: dict, p: Panel, first_prints: dict | None) -> list[str]:
    """The depth and recency findings on `e`'s history in the stored data (empty when there are none). The freeze
    guard checks them once `added` is a stored close; the dry run shows them before that (the planner,
    2026-12-02)."""
    return depth_gaps(e, p, first_prints) + recency_gaps(e, p, first_prints)


def version_row(e: dict, entries: list[dict], p: Panel, first_prints=None, labels=None) -> dict:
    """A library_versions row: the definition and (forward) its frozen in-sample history."""
    row = {"id": e["id"], "version": e["version"], "kind": e["kind"], "theme": e["theme"],
           "target_label": labels_of(e)["target_label"], "statement": e["statement"], "claim": f"Claim: {e['statement']}",
           "fails_when": e.get("fails_when"), "chain": chain(e),
           "test_spec": e.get("test_spec"), "display": e.get("display"),
           "spec_text": spec_text(e["test_spec"]) if e["kind"] == "forward" else None,
           "units": units(e["test_spec"]) if e["kind"] == "forward" else None,
           "regimes": list(e.get("regimes", [])), "added": pd.Timestamp(e["added"]).date().isoformat(),
           "note": e.get("note"), "history": None, "history_error": None, "superseded_by": None}
    if e["kind"] == "forward":
        try:
            row["history"] = history(e, p, first_prints, labels)
        except ERRORS as err:
            row["history_error"] = f"{type(err).__name__}: {err}"[:200]
    return row


def missing_entry(e: dict, reason: str) -> dict:
    """A `missing` item: the entry's own words from library.toml with the reason, so the page can show
    "Claim: … — not scored yet: <reason>" (the front end, 2026-12-02)."""
    return {"id": e["id"], "statement": e["statement"], "theme": e["theme"],
            "target_label": labels_of(e)["target_label"], "reason": reason}


def board(entries: list[dict], p: Panel, pack_hash: str, first_prints=None, labels=None,
          refused: dict[str, str] | None = None) -> dict:
    """The library_board document for the panel's last close. `refused` (id -> reason) lists the entries the
    freeze guard kept out of library_versions tonight; each appears once in `missing`, with that reason."""
    cur = current(entries)
    reg = regimes(p)
    rows = [entry_board(e, entries, p, reg, first_prints, labels) for e in cur]
    scored = [r for r in rows if r["kind"] == "forward" and r["error"] is None]
    # Only the claims with a frozen history are tested (the planner, 2026-12-02): an entry in `refused` has none
    # tonight, so it is not counted, and with none tested there is no note.
    n = sum(r["id"] not in (refused or {}) for r in scored)
    return {"asof": p.last_date().date().isoformat(), "pack_hash": pack_hash, "version": VERSION,
            "multiple_testing_note": (f"{n} claims are tested here; at a 5% threshold about {round(n * 0.05)} "
                                      f"would look significant by chance.") if n else "",
            "triggered_note": TRIGGERED_NOTE,
            "triggered": [r["id"] for r in scored if r["triggered_today"]],
            "due": [r["id"] for r in scored if r["due_today"]],
            "entries": rows,
            "missing": [missing_entry(e, (refused or {}).get(e["id"]) or r["error"])
                        for e, r in zip(cur, rows) if (refused or {}).get(e["id"]) or r["error"]]}
