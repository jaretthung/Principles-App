"""The standard principles library: library.toml's claims, scored by the same engine as the owner's principles.

Design: analyst/schema/library_and_sectors.md (as amended by the planner and the reviewer, 2026-12-02). No model
is called. Two panels per version, never blended:
- history (in-sample): computed once on the panel as of the version's `added` close, then frozen in
  library_versions;
- since added (out of sample): triggers dated after `added`, recomputed nightly into library_board.
A trigger in (added - horizon, added] falls in neither: its window straddles the day the claim was added.
"""

from __future__ import annotations

import logging
import re
import tomllib
from itertools import pairwise
from pathlib import Path

import numpy as np
import pandas as pd

from . import clock, display, explainers, surprises
from .panel import BOARD_ONLY_MACRO, HISTORY_ONLY_SERIES, Panel
from .stats import features as feats
from .stats import history_test
from .stats.analogs import trigger_dates
from .stats.causes import wilson
from .stats.history_test import NO_DISPLAY, Resolver, SpecError

log = logging.getLogger(__name__)

VERSION = "library/2"
PATH = Path(__file__).with_name("library.toml")
MIN_N = 20
KINDS = ("forward", "tracker", "slow")
REGIMES = ("policy", "curve", "credit", "inflation")
POLICY_BAND = 0.25            # POLICY_PATH beyond +/- one standard move (percentage points) is a move priced
BREAKEVEN = 2.5               # 10-year breakeven, %
CREDIT_WINDOW = 250           # HYG/IEF against its trailing median over this many sessions
LAST_N = 5
HISTORY_LABEL = "History — the principle was written knowing this period (in-sample)"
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
# library/2 (the planner, 2026-12-03). Each number below belongs to exactly one sample: `history` (frozen at `added`)
# or `since_added`; nothing on the board combines the two.
Z50, Z95 = 0.6745, 1.96         # Wilson intervals for the hit rate, 50% and 95%
OUTCOMES_MAX = 150              # a sample with more scored cases is given as quantiles instead of every outcome
QUANTILE_AT = list(range(0, 101, 5))
EVIDENCE_HISTORY = [{"min": 0, "max": 19, "label": "too few cases"},
                    {"min": 20, "max": 59, "label": "thin history"},
                    {"min": 60, "max": None, "label": "long history"}]
EVIDENCE_SINCE = [{"min": 0, "max": 0, "label": "not yet tested since added"},
                  {"min": 1, "max": 19, "label": "few cases since added"},
                  {"min": 20, "max": None, "label": "tested since added"}]
EVIDENCE_JOINER = ", "
EVIDENCE_TEXT = ("The label counts cases only. It does not say whether the principle held, and no p-value or "
                 "significance test is used.")
WATCH_TEXT = "Watched, not scored: no forward test is defined for this entry."
# "windows do not overlap" holds by construction: load() refuses a min_gap below the horizon, and chain_dates keeps
# cases at least min_gap sessions apart, so one case's outcome window ends at or before the next one's starts. The
# history and since-added samples are chained separately and a trigger whose window straddles `added` is in neither.
INTERVAL_NOTE = ("Ranges are Wilson intervals for the hit rate: 50% and 95%. They assume cases are independent; "
                 "windows do not overlap, but market conditions come in runs, so the true uncertainty is wider.")
BASE_RATE_NOTE = ("Base rate: in the same sample as the hit rate, the share of days on which the target moved the "
                  "way the principle expects over a window of the same length and start as a case, whether or not "
                  "the principle fired. The days are those its base label names (every release day for a surprise "
                  "principle, else every session on which each condition series has a value) whose window has closed "
                  "with a known outcome: up to the day the principle was added for history, after it for since "
                  "added. These windows overlap one another, so the base rate is given without a range.")
CHECK_OK = "ok"
# check_key beside `check` (the planner, 2026-12-05, P2v): a stable key for the first problem the check names, so a
# reader matches the key, never the text. Additive and optional; the text is unchanged and still names every problem.
# CHECK_KEYS is the one place the order is fixed: the order `check` names the problems in, and check_key is the first
# of them in this order.
CHECK_KEY_OK, HISTORY_DIFFERS_KEY, FIRST_PRINTS_DIFFER_KEY = "ok", "history_differs", "first_prints_differ"
NOT_RECOMPUTED_KEY, REGIME_UNRECOVERABLE_KEY = "not_recomputed", "regime_unrecoverable"
CHECK_KEYS = (CHECK_KEY_OK, FIRST_PRINTS_DIFFER_KEY, NOT_RECOMPUTED_KEY, HISTORY_DIFFERS_KEY, REGIME_UNRECOVERABLE_KEY)
# The frozen panel's figures tonight's recomputation must match before its outcomes are shown.
CHECKED = ("n", "hits", "hit_rate", "median", "p25", "p75", "first_case", "last_case")
# A version's frozen history records how many first prints of each series it reads the freeze read (boards.
# library_versions --write); not in CHECKED, and the page never reads it. A version without it gets no comparison.
FIRST_PRINTS_READ = "first_prints_read"
FIRST_PRINTS_DIFFER = "first prints read tonight differ from those read at the freeze"
# A stored first print that landed on a day that is not a calendar release day for its event (ALFRED's vintage came
# late) neither fires nor sizes a surprise condition (the planner, 2026-12-03, option (i)); each reason has its own key.
LATE_PRINT = "late_first_print"
LATE_PRINT_TEXT = "first print arrived after the release day"
NO_CALENDAR = "release_calendar_missing"
# Reader text when a computation failed: plain words, each with its key (the planner, 2026-12-05); the exception goes
# to the run log (`log`), never into a stored field.
READING_NOT_COMPUTED = "tonight's reading could not be computed"
HISTORY_NOT_RECOMPUTED = "history not recomputed tonight"
HISTORY_NOT_COMPUTED = "the history could not be computed when this version was frozen"
HISTORY_UNCHECKED = "the history behind this claim could not be checked tonight"
VERSION_NOT_COMPUTED = "tonight's version could not be computed"
REASON_KEYS = {READING_NOT_COMPUTED: "reading_not_computed", HISTORY_UNCHECKED: "history_unchecked",
               VERSION_NOT_COMPUTED: "version_not_computed"}
RATE_ROUNDING = 0.00005         # hit rates are stored to 4 dp
LINK_VIAS = ("target", "condition")
LINKS_NOTE = ("card_links ties a card to a principle only through the card's own ticker: the principle's target (via "
              "target) or a fund its condition reads (via condition). A release belongs to the day, not to a card, so "
              "the principles a release tests are in release_links, keyed by the release's event_key, never in "
              "card_links.")
TODAY_SIZE_NOTE = ("Today's surprise sizes are the day's pack's (its surprise table, read on the release day): they "
                   "decide triggered_today and release_links. The case lists and since_added size every release from "
                   "the stored first prints; today_reading keeps that reading too (board_value), and sides_differ marks "
                   "a condition whose two readings fall on opposite sides of its threshold, where today's firing and "
                   "today's place in the case list can disagree. A reading with no source was decided by the stored "
                   "first prints.")
# The same rule for a reader, printed once by the page where a sides_differ reading shows (the planner, 2026-12-03):
# today_size_note is for code and names keys a reader never sees.
TODAY_SIZE_TEXT = ("Today's surprise size is the day's own release figure, read on the release day; a principle's case "
                   "history sizes every release from the stored first prints. Where the two fall on different sides of "
                   "a principle's threshold, today's figure decides whether it fired today, and its place in the case "
                   "history can say otherwise.")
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
            spec = e["test_spec"]
            if spec.get("min_gap", spec["horizon"]) < spec["horizon"]:
                raise LibraryError(f"{where}: min_gap below the horizon would let case windows overlap")
        else:
            if "test_spec" in e or not isinstance(e.get("display"), dict) or not e["display"].get("series"):
                raise LibraryError(f"{where}: a {e['kind']} entry has a display series and no test_spec")
        words = set(re.findall(r"[A-Za-z0-9_]+", repr(e)))
        if words & NO_DISPLAY:
            raise LibraryError(f"{where}: not allowed (licence): {sorted(words & NO_DISPLAY)}")
    _method_versions_keep_added(entries)
    return entries


# What defines a claim and its test; a version equal to the one before it in all of these changes only the method by
# which its history is computed, or only how it is shown (the planner and the reviewer, 2026-12-05, P2v). Not `note`
# or `display`: neither defines the claim or its test, so neither is ever the lever that moves `added`.
DEFINITION = ("kind", "theme", "statement", "fails_when", "test_spec", "regimes", "chain", "steps")


def _method_versions_keep_added(entries: list[dict]) -> None:
    """A version that changes nothing that defines the claim or its test (every DEFINITION field equal to the version
    before it: a change of method, of the note or of the display) keeps that version's `added`, so it can never move
    the in-sample cutoff without a reviewed change to the claim. Conversely, a version that changes what defines the
    claim or its test takes a later `added` than the version before it (the reviewer's F2, plan 5): versions sharing
    an `added` then define one claim, so the pack's principles_as_of (the lowest of them) and the board's current
    (the highest) read the same statement and conditions."""
    by_id: dict[str, list[dict]] = {}
    for e in entries:
        by_id.setdefault(e["id"], []).append(e)
    for vs in by_id.values():
        vs = sorted(vs, key=lambda e: e["version"])
        for a, b in pairwise(vs):
            if all(a.get(k) == b.get(k) for k in DEFINITION) and a["added"] != b["added"]:
                raise LibraryError(
                    f"{b['id']} v{b['version']}: it changes nothing that defines the claim or its test (only the "
                    f"method, the note or the display differ from v{a['version']}), so it keeps v{a['version']}'s "
                    f"added ({a['added']}); added {b['added']} would move the in-sample cutoff without a change to the "
                    f"claim")
            if a["added"] == b["added"] and any(a.get(k) != b.get(k) for k in DEFINITION):
                raise LibraryError(
                    f"{b['id']} v{b['version']}: it changes what defines the claim or its test from v{a['version']}, "
                    f"so it needs a later added than v{a['version']}'s ({a['added']}); the same added would let a "
                    f"stored day and the board read two definitions")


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


def pack_sizes_today(pack: dict, day) -> dict:
    """The pack's surprises items released on `day`, by series: what library.board reads today's surprise sizes
    from."""
    d = str(pd.Timestamp(day).date())
    return {it["series"]: it for it in (pack.get("surprises") or {}).get("items") or [] if it.get("released") == d}


def fires(spec: dict, readings: list[dict], day) -> bool:
    """A principle's whole condition met on `day`: every condition's reading (one per condition, in order, each with a
    `value`) is known and meets its op and value, and `day` is on or after the spec's `start`. The one definition the
    board (triggered_today, release_links), the pack's release principles and the release-day brief share (the
    planner, 2026-12-07: never two)."""
    return (all(r.get("value") is not None and _meets(r["value"], cond["op"], cond["value"])
                for r, cond in zip(readings, spec["conditions"], strict=True))
            and (not spec.get("start") or pd.Timestamp(day) >= pd.Timestamp(spec["start"])))


def principles_as_of(entries: list[dict], day) -> list[dict]:
    """The forward principles in force on `day`, one per id, in file order: of the versions added on or before `day`,
    those with the latest `added`, and of them the lowest version (the one that set that definition: a later version
    with the same `added` changes only the method, the note or the display: library.load refuses any other, in
    _method_versions_keep_added). A version added after `day`, or a later method version, never changes what a stored
    day lists (the reviewer, 2026-12-07: otherwise a new or reworded principle would make plan 2 refuse every
    re-analysis of the days it touches)."""
    d = pd.Timestamp(day).normalize()
    best: dict[str, dict] = {}
    for e in entries:
        if e.get("kind") != "forward" or pd.Timestamp(e["added"]) > d:
            continue
        b = best.get(e["id"])
        if b is None or (pd.Timestamp(e["added"]), -e["version"]) > (pd.Timestamp(b["added"]), -b["version"]):
            best[e["id"]] = e
    order = list(dict.fromkeys(e["id"] for e in entries))
    return [best[i] for i in order if i in best]


def surprise_only(spec: dict) -> bool:
    """Every condition a surprise: the principles a pack can judge from its own surprise sizes alone."""
    return bool(spec["conditions"]) and all(c["series"].startswith("surprise:") for c in spec["conditions"])


def release_principles(entries: list[dict], section: dict | None, day, event_key: str) -> list[dict]:
    """The principles a release of `event_key` on `day` tests, for the pack (plan 5; `section` is the pack's surprises
    section): each principle in force that day (principles_as_of) with a surprise condition in one of the release's
    series, as {id, version, statement, fired}. `fired` is `fires` on the pack's own sizes (the surprises items released that day, as the board reads them: a
    series not released that day, or with no size, has no value). The statement is word for word."""
    sids = {s for s, *_ in surprises.RELEASES.get(event_key, [])}
    today = pack_sizes_today({"surprises": section or {}}, day)
    out = []
    for e in principles_as_of(entries, day):
        spec = e["test_spec"]
        if not any(c["series"].partition(":")[2] in sids for c in spec["conditions"]
                   if c["series"].startswith("surprise:")):
            continue
        if not surprise_only(spec):
            raise LibraryError(f"{e['id']} v{e['version']}: a release principle with a condition that is not a "
                               "surprise cannot be judged from the pack")
        readings = [{"value": None if (it := today.get(c["series"].partition(":")[2])) is None or it.get("size") is None
                     else float(it["size"])} for c in spec["conditions"]]
        out.append({"id": e["id"], "version": e["version"], "statement": e["statement"],
                    "fired": fires(spec, readings, day)})
    return out


def size_pairs(today_sizes: dict, first_prints, day) -> list[str]:
    """One line per series released `day`: the pack's size and the stored first prints' (surprises.sizes), so the
    gap between the two can be measured over the nights (the planner, 2026-12-03)."""
    d = pd.Timestamp(day).normalize()
    out = []
    for sid, it in sorted(today_sizes.items()):
        fp = (first_prints or {}).get(sid)
        own = None
        if fp is not None and not fp.empty and sid in surprises.SERIES_STAT:
            v = surprises.sizes(fp.assign(released=pd.to_datetime(fp["released"]).dt.normalize()),
                                surprises.SERIES_STAT[sid]).get(d)
            own = None if v is None or pd.isna(v) else float(v)
        gap = "" if it.get("size") is None or own is None else f", gap {own - float(it['size']):+.2f}"
        out.append(f"surprise {sid}: pack {it.get('size')}, stored first prints {own}{gap}")
    return out


def reading_label(series: str) -> str:
    """A condition series in a reader's words, for a today_reading row (the planner, 2026-12-03): "Core CPI, m/m
    surprise", "VIX, 1-day change", "USO, 20-session return", "VIX". Two conditions of one claim never share one."""
    kind, _, arg = series.partition(":")
    if kind == "surprise":
        return f"{surprises_title(arg)} surprise"
    m = re.match(r"^(return|ratio_chg|macro_chg)_(\d+)d(_bp)?$", kind)
    if m:
        n = m.group(2)
        if m.group(1) == "return":
            return f"{arg}, {n}-session return"
        what = f"{arg} ratio" if m.group(1) == "ratio_chg" else series_label(f"macro:{arg}")
        return _cap(f"{what}, {n}-session change")
    if kind == "feature" and arg in FEATURE_WORDS:
        what, _u, n = FEATURE_WORDS[arg]
        return _cap(what if n is None else f"{what}, {'1-day' if n == 1 else f'{n}-session'} change")
    return _cap(series_label(series))


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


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


# Why a since-added panel has no p_value_vs_base (the planner, 2026-12-03): the binomial test needs enough cases and
# a base rate strictly between 0 and 1. On the board only; the frozen version rows keep their shape. The words say
# "comparable days" for the base rate's days, as the page does.
P_TOO_FEW = "too few cases to test"
P_NO_BASE = "no comparable days"
P_BASE_ALL = ("the target moved the way the principle expects on every comparable day, so there is nothing to test "
              "the hit rate against")
P_BASE_NONE = ("the target never moved the way the principle expects on a comparable day, so there is nothing to "
               "test the hit rate against")


def p_value_reason(card: dict) -> str | None:
    """Why `card` (a panel_card) has no p_value_vs_base, or None when it has one."""
    if card["p_value_vs_base"] is not None:
        return None
    if card["too_few"]:
        return P_TOO_FEW
    if card["base_rate"] is None:
        return P_NO_BASE
    return P_BASE_ALL if card["base_rate"] >= 1 else P_BASE_NONE


def panel_card(c: history_test.Cases, cases_at: pd.DatetimeIndex, base_mask: pd.Series, reg: pd.DataFrame,
               e: dict, label: str, regime_hits: bool = False) -> dict:
    """One panel's scorecard: the cases at `cases_at`, the base rate over `base_mask` (closed windows on days
    every condition series has a value). With `regime_hits` (the board's since-added panel; not the frozen version
    row, whose shape is fixed) each regime bucket also carries its hits and their intervals."""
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
                         "hit_rate": s["hit_rate"], "median": s["median"]}
                        | (_bounds(s["hits"], s["n"]) | {"hits": s["hits"]} if regime_hits else {}))
        by[block] = rows
    card["by_regime"] = by
    return card


def interval(hits: int | None, n: int, z: float) -> list[float] | None:
    """The Wilson interval [lo, hi] for hits/n, 4 dp, its edges pinned at 0 and 1 (stats.causes.wilson); None under
    MIN_N cases, as the hit rate is."""
    if hits is None or n < MIN_N:
        return None
    lo, hi = wilson(hits / n, n, z)
    return [round(lo, 4), round(hi, 4)]


def _bounds(hits: int | None, n: int) -> dict:
    return {"ci50": interval(hits, n, Z50), "ci95": interval(hits, n, Z95)}


def distribution(c: history_test.Cases, cases_at: pd.DatetimeIndex) -> dict:
    """The scored cases at `cases_at`: every outcome when there are at most OUTCOMES_MAX, else 21 quantiles (0, 5,
    ..., 100: min and max included; the same interpolation as p25 and p75). Exactly one of the two is not None."""
    spec = c.spec
    u = units(spec)
    hit = _hit(spec["expect"])
    kept = c.outcome.reindex(cases_at).dropna()
    if len(kept) <= OUTCOMES_MAX:
        return {"outcomes": [{"date": d.date().isoformat(), "closes": _end(c.panel, d, spec).date().isoformat(),
                              "move": round(_shown(v, u), 4), "hit": bool(hit(v))} for d, v in kept.items()],
                "quantiles": None}
    shown = kept.map(lambda x: _shown(x, u))
    return {"outcomes": None,
            "quantiles": {"at": QUANTILE_AT, "values": [round(float(shown.quantile(q / 100)), 4) for q in QUANTILE_AT]}}


def _history_cases(e: dict, p: Panel, first_prints=None, labels=None) -> tuple[dict, dict]:
    """history(e, p) recomputed tonight, with its case list."""
    added = pd.Timestamp(e["added"])
    c = history_test.cases(p, e["test_spec"], asof=added, labels=labels, first_prints=first_prints)
    at = chain_dates(c)
    return panel_card(c, at, c.known & c.evaluable, regimes(c.panel), e, HISTORY_LABEL), distribution(c, at)


def _frozen_regimes(by: dict) -> tuple[dict, list[str]]:
    """The frozen by_regime rows with hits and intervals. A frozen row stores no hits, so they are round(hit_rate x n),
    kept only where that count gives back the stored rate within its 4-dp rounding (never a count that could be off
    by one); otherwise hits and intervals are None and the row is named in the second value."""
    out, bad = {}, []
    for block, rows in by.items():
        out[block] = []
        for r in rows:
            hits = None
            if not r.get("too_few") and r.get("hit_rate") is not None and r.get("n"):
                h = round(r["hit_rate"] * r["n"])
                if abs(h / r["n"] - r["hit_rate"]) <= RATE_ROUNDING + 1e-12:
                    hits = h
                else:
                    bad.append(f"{block} {r.get('label')}: n {r['n']}, rate {r['hit_rate']}")
            out[block].append({**r, "hits": hits, **_bounds(hits, r.get("n") or 0)})
    return out, bad


def first_print_series(e: dict) -> list[str]:
    """The first-print series a forward entry's history reads."""
    return [s.partition(":")[2] for s in stored_series(e, regimes=False) if s.startswith("first_print:")]


def first_prints_until(rows: list[dict], until) -> list[dict]:
    """The stored first-print rows (store.first_print_rows) a freeze at `until` read: created at or before it. A row
    with no created_at (a cache row stored before rows were stamped) counts as stored before every freeze."""
    until = None if until is None else _created(until)
    return [r for r in rows if until is None or r.get("created_at") is None or _created(r["created_at"]) <= until]


def first_print_counts(rows: list[dict], sids: list[str]) -> dict[str, int]:
    """How many rows of each of `sids` are in `rows`."""
    return {sid: sum(r["series"] == sid for r in rows) for sid in sids}


def _created(t) -> pd.Timestamp:
    t = pd.Timestamp(t)
    return t.tz_convert("UTC") if t.tzinfo else t.tz_localize("UTC")


def _frames(rows: list[dict]) -> dict[str, pd.DataFrame]:
    from .store import _first_print_frames

    return _first_print_frames(rows)


def history_block(e: dict, row: dict | None, p: Panel, first_prints=None, labels=None,
                  first_print_rows: list[dict] | None = None) -> dict | None:
    """The frozen in-sample panel on tonight's board (sample "history"): its counts, rate and base rate copied from
    the stored version row, with intervals, the case outcomes and `check`. The outcomes come from recomputing the
    history as of `added` tonight; they are shown only if that recomputation gives the frozen figures (CHECKED).
    None when the version has no stored history.

    With `first_print_rows` (store.first_print_rows) and the version's created_at, the recomputation reads only the
    first prints created at or before it, the table as the freeze read it (the planner, 2026-12-03): a first print
    stored later never moves a frozen history. When the version records how many it read (FIRST_PRINTS_READ), a
    count that differs tonight is a check message, never silent drift."""
    fh = (row or {}).get("history")
    if not fh:
        return None
    counted = []
    if first_print_rows is not None and (row or {}).get("created_at") is not None:
        seen = first_prints_until(first_print_rows, row["created_at"])
        first_prints = _frames(seen)
        frozen = fh.get(FIRST_PRINTS_READ) or {}
        tonight = first_print_counts(seen, sorted(frozen))
        counted = [f"{sid} {tonight[sid]} vs {n}" for sid, n in sorted(frozen.items()) if tonight[sid] != n]
    out = {"sample": "history", "frozen_at": row.get("added") or pd.Timestamp(e["added"]).date().isoformat(),
           **{k: fh.get(k) for k in ("n", "hits", "hit_rate", "too_few", "base_n", "base_rate", "base_label")},
           **_bounds(fh.get("hits"), fh.get("n") or 0)}
    problems: dict[str, str] = {FIRST_PRINTS_DIFFER_KEY: f"{FIRST_PRINTS_DIFFER}: {'; '.join(counted)}"} if counted else {}
    dist = {"outcomes": None, "quantiles": None}
    try:
        tonight, got = _history_cases(e, p, first_prints, labels)
    except ERRORS as err:
        log.warning("library %s v%s: history not recomputed tonight: %s: %s", e["id"], e["version"],
                    type(err).__name__, str(err)[:300])
        problems[NOT_RECOMPUTED_KEY] = HISTORY_NOT_RECOMPUTED
    else:
        if any(tonight.get(k) != fh.get(k) for k in CHECKED):
            problems[HISTORY_DIFFERS_KEY] = (f"history list differs from the frozen version (frozen: n {fh.get('n')}, "
                                             f"hits {fh.get('hits')}; tonight: n {tonight['n']}, hits {tonight['hits']})")
        elif not counted:
            dist = got
    by, bad = _frozen_regimes(fh.get("by_regime") or {})
    if bad:
        problems[REGIME_UNRECOVERABLE_KEY] = ("a regime count cannot be recovered from its frozen rate ("
                                              + "; ".join(bad) + ")")
        dist = {"outcomes": None, "quantiles": None}
    named = [k for k in CHECK_KEYS if k in problems]          # CHECK_KEYS fixes the order
    return out | dist | {"by_regime": by, "check": "; ".join(problems[k] for k in named) if named else CHECK_OK,
                         "check_key": named[0] if named else CHECK_KEY_OK}


def _band(n: int, rubric: list[dict]) -> str:
    return next(r["label"] for r in rubric if n >= r["min"] and (r["max"] is None or n <= r["max"]))


def evidence(hist: dict | None, since: dict | None) -> dict:
    """The evidence label, from case counts only (EVIDENCE_HISTORY, EVIDENCE_SINCE)."""
    h = _band(hist["n"], EVIDENCE_HISTORY) if hist and hist.get("n") is not None else None
    s = _band(since["n"], EVIDENCE_SINCE) if since and since.get("n") is not None else None
    return {"history": h, "since_added": s, "label": EVIDENCE_JOINER.join(x for x in (h, s) if x) or None}


def funds(spec: dict) -> dict:
    """The tickers a claim names: its target and benchmark when they are funds, and the funds its conditions read
    (return_Nd:X -> X, ratio_chg_Nd:A/B -> A, B). FRED, feature and surprise series are not funds."""
    conds = []
    for c in spec["conditions"]:
        kind, _, arg = c["series"].partition(":")
        if re.match(r"^(return|ratio_chg)_\d+d$", kind):
            conds += arg.split("/")
    t = spec["target"]
    return {"target": None if t.startswith("macro:") else t, "benchmark": spec.get("benchmark"),
            "conditions": list(dict.fromkeys(conds))}


def history(e: dict, p: Panel, first_prints: dict | None = None, labels=None) -> dict:
    """The in-sample panel, as of the version's `added` close (frozen once in library_versions)."""
    card, _ = _history_cases(e, p, first_prints, labels)
    return card | ({"note": e["note"]} if e.get("note") else {"note": None})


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
    """The page's plain labels for an entry: its theme, what it measures, and the side its `move` is judged against
    (expect_words; null for an entry with no test)."""
    spec = e.get("test_spec")
    return {"theme": {"id": e["theme"], "label": THEMES[e["theme"]]},
            "target_label": target_label(spec) if spec else series_label(e["display"]["series"]),
            "expect_words": expect_words(spec) if spec else None}


def expect_words(spec: dict) -> str:
    """The claimed side in words, for a chart of `move` (the planner, 2026-12-03). `move` is the target's change over
    the window, minus the benchmark's whenever the claim has one (history_test: over/under need one, and up/down may
    take one), for every claim; a hit is move > 0 for up and over, move < 0 for down and under. So the words follow
    the benchmark, not `expect` alone: "higher", "lower", "XLY ahead of SPY", "XLY behind SPY" (the reviewer)."""
    t, up = series_label(spec["target"]), spec["expect"] in ("up", "over")
    if spec.get("benchmark"):
        return f"{t} {'ahead of' if up else 'behind'} {spec['benchmark']}"
    return "higher" if up else "lower"


def release_name(key: str) -> str:
    """A release's reader name: its explainers.toml glossary name (the name its explainer shows), else the key."""
    from . import explainers

    return (explainers.text().get(key) or {}).get("name") or key


# The entry's caveat as library.toml words it tonight (the planner, 2026-12-03), within library/2 without a version
# bump: an additive, optional field whose absence only means the page prints the stored version row's note. Only
# for an entry whose stored row has a note, so the board rewords a stored caveat and never adds one. The stored
# row's note stays the record (what was written when the version was frozen); this is a display caveat.
OPTIONAL_ENTRY = {"note"}


def board_note(e: dict, row: dict | None) -> dict:
    """{"note": library.toml's note} when the stored version row has a note and library.toml still has one; else {}."""
    return {"note": e["note"]} if (row or {}).get("note") and e.get("note") else {}


def entry_board(e: dict, entries: list[dict], p: Panel, reg: pd.DataFrame, first_prints=None, labels=None,
                row: dict | None = None, live: dict | None = None, today_sizes: dict | None = None,
                first_print_rows: list[dict] | None = None, calendar: dict | None = None) -> dict:
    """Tonight's figures for one current entry; `error` holds a short reason if it could not be scored. `row` is the
    entry's stored version row (its frozen history), if any; `live` collects what card_links needs."""
    base = {"id": e["id"], "version": e["version"], "kind": e["kind"], **labels_of(e),
            "superseded_count": superseded_count(entries, e), "error": None} | board_note(e, row)
    if e["kind"] != "forward":
        base |= {"evidence": None, "funds": None}
        try:
            return base | {"reading": reading(e, p)}
        except ERRORS as err:
            log.warning("library %s v%s: reading not computed: %s: %s", e["id"], e["version"], type(err).__name__,
                        str(err)[:300])
            return base | {"reading": None, "error": READING_NOT_COMPUTED, "error_key": "reading_not_computed"}
    hist = history_block(e, row, p, first_prints, labels, first_print_rows)
    base |= {"history": hist, "funds": funds(e["test_spec"])}
    try:
        out = base | _forward_board(e, p, reg, first_prints, labels, live, today_sizes, calendar)
    except ERRORS as err:
        log.warning("library %s v%s: reading not computed: %s: %s", e["id"], e["version"], type(err).__name__,
                    str(err)[:300])
        out = base | {"since_added": None, "triggered_today": None, "due_today": None, "today_reading": None,
                      "last5": None, "open": None, "regime_today": None,
                      "error": READING_NOT_COMPUTED, "error_key": "reading_not_computed"}
    return out | {"evidence": evidence(hist, out["since_added"])}


VIX_CHANGE = "feature:vix_chg_1d"   # today's VIX change (features.py), read across any missing VIX close


def _forward_board(e: dict, p: Panel, reg: pd.DataFrame, first_prints, labels, live: dict | None = None,
                   today_sizes: dict | None = None, calendar: dict | None = None) -> dict:
    spec = e["test_spec"]
    added = pd.Timestamp(e["added"])
    c = history_test.cases(p, spec, labels=labels, first_prints=first_prints)
    after = pd.Series(c.panel.dates > added, index=c.panel.dates)
    since = chain_dates(c, after)                        # a fresh min_gap chain from `added`
    card = panel_card(c, since, c.known & c.evaluable & after, reg, e, SINCE_LABEL, regime_hits=True)
    card |= {"sample": "since_added", "since": added.date().isoformat(), "p_value_reason": p_value_reason(card),
             **_bounds(card["hits"], card["n"]),
             **distribution(c, since)}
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
    today = [_today_condition(c, cond, last, first_prints, today_sizes, calendar) for cond in spec["conditions"]]
    # Today's firing is judged on today's readings (a surprise sized as the pack sized it, the planner, 2026-12-03);
    # the case lists above stay on the stored first prints.
    fired_today = fires(spec, today, last)
    if fired_today and any(cond["series"] == VIX_CHANGE for cond in spec["conditions"]):
        # Fired on a VIX change that covers more than one session (a VIX close missing in between): that reading
        # carries the glance VIX row's spans keys, for the page only (the board is never in a request; the planner,
        # 2026-12-03). No key on any other day.
        sp = display.vix_spans(p, last)
        for r in today if sp else []:
            if r["series"] == VIX_CHANGE:
                r.update(sp)
    if live is not None:
        # The firing whose outcome window takes in today's session (a prior_close window starts the session
        # before its trigger), or today's own firing: card_links' "target" kind.
        spanning = [d for d in fired if d != last and (_regime_day(c.panel, d, spec) or d) < last <= _end(c.panel, d, spec)]
        spanning += [last] if fired_today else []
        live[e["id"]] = {"fired": fired_today, "today": today,
                         "opened": spanning[-1].date().isoformat() if spanning else None}
    return {"since_added": card,
            "triggered_today": fired_today, "due_today": bool(due),
            "today_reading": today, "last5": rows, "open": open_,
            "regime_today": {b: bucket_label(b, reg.at[last, b]) for b in e.get("regimes", [])}}


def _today_condition(c: history_test.Cases, cond: dict, last: pd.Timestamp, first_prints, today_sizes,
                     calendar: dict | None = None) -> dict:
    """One condition's reading at the last close. A surprise released today takes the pack's size (`today_sizes`:
    series -> the pack's surprises item) as `value`, with the stored first prints' reading as `board_value` and
    `sides_differ` when the two fall on opposite sides of the threshold; with no pack item it is the stored
    reading (`source` says which). With `calendar` (board's), a stored first print that landed today from a day that
    is not a calendar release day of its event has no value (late_print)."""
    s = c.res.series(cond["series"]).reindex(c.panel.dates)
    val = s.iloc[-1]
    own = None if pd.isna(val) else round(float(val), 6)
    out = {"series": cond["series"], "label": reading_label(cond["series"]), "value": own,
           "reason": None if own is not None else _today_reason(cond["series"], last, first_prints,
                                                                c.panel.dates[-2] if len(c.panel.dates) > 1 else None),
           "carried_from": _carried_from(c.panel, cond["series"]) if own is not None else None}
    kind, _, sid = cond["series"].partition(":")
    if kind != "surprise":
        return out
    item = (today_sizes or {}).get(sid)
    if item is None:
        late = late_print(sid, first_prints, c.panel.dates[-2] if len(c.panel.dates) > 1 else None, last, calendar)
        if late is not None:
            return out | {"value": None, "reason": late[1], "reason_key": late[0], "carried_from": None,
                          "source": "stored first prints", "board_value": None, "sides_differ": False}
        return out | {"source": "stored first prints", "board_value": own, "sides_differ": False}
    v = item.get("size")
    v = None if v is None else float(v)
    return out | {"value": v, "reason": None if v is not None else surprises.size_reason(item.get("n_history"),
                                                                                         item.get("typical")),
                  "carried_from": None, "source": "pack", "board_value": own,
                  "sides_differ": bool(v is not None and own is not None
                                       and _meets(v, cond["op"], cond["value"]) != _meets(own, cond["op"], cond["value"]))}


EVENT_OF = {sid: key for key, rels in surprises.RELEASES.items() for sid, *_ in rels}


def late_print(sid: str, first_prints, prev: pd.Timestamp | None, last: pd.Timestamp,
               calendar: dict | None) -> tuple[str, str] | None:
    """(reason key, reason) when the stored first print that lands on `last` must not be read tonight: its release
    day is not a calendar release day of its event (LATE_PRINT), or the calendar was not read or holds no dates for
    the event (NO_CALENDAR: never fire on a print that cannot be checked). None when nothing lands today, the day is
    a release day, or `calendar` is None (not checked: a board built without the calendar, as before).
    `calendar`: {"days": {event_key: set of release days}} or {"error": the exception type}. The reason is plain
    words for a reader (the planner, 2026-12-05): the exception goes to the run log (boards.run), never into it."""
    if calendar is None or prev is None:
        return None
    day = _landed_today((first_prints or {}).get(sid), prev, last)
    if day is None:
        return None
    event = EVENT_OF.get(sid)
    days = (calendar.get("days") or {}).get(event)
    if calendar.get("error") or not days:
        why = ("could not be read tonight" if calendar.get("error")
               else f"holds no {release_name(event)} dates" if event else "holds no dates for this release")
        return NO_CALENDAR, f"the release calendar {why}, so the first print released {_long_date(day)} is not used"
    return (LATE_PRINT, LATE_PRINT_TEXT) if pd.Timestamp(day).normalize() not in days else None


def _long_date(d) -> str:
    """A date as stored reader text writes it: "December 3, 2026"."""
    d = pd.Timestamp(d)
    return f"{d:%B} {d.day}, {d.year}"


def _landed_today(fp: pd.DataFrame | None, prev: pd.Timestamp, last: pd.Timestamp) -> pd.Timestamp | None:
    """The release day of a first print the resolver lands on the session `last` (the first session on or after its
    release day, within 4 days: released after the session before, `prev`), or None."""
    if fp is None or fp.empty:
        return None
    rel = pd.to_datetime(fp["released"]).dt.normalize()
    rel = rel[(rel > prev) & (rel <= last) & ((last - rel).dt.days <= 4)]
    return rel.max() if len(rel) else None


def _no_size_reason(fp: pd.DataFrame, sid: str, day: pd.Timestamp) -> str:
    """Why the stored first prints give the release on `day` no size, scored as surprises.sizes scores it (the
    8 years before)."""
    fp = fp.assign(released=pd.to_datetime(fp["released"]).dt.normalize())
    fp = fp[(fp["released"] > day - pd.DateOffset(years=surprises.YEARS)) & (fp["released"] <= day)]
    sc = surprises.score(fp.sort_values("released", kind="stable").reset_index(drop=True), day,
                         surprises.SERIES_STAT.get(sid, "level"))
    return surprises.size_reason(sc.get("n_history"), sc.get("typical"))


def _today_reason(series: str, last: pd.Timestamp, first_prints=None, prev: pd.Timestamp | None = None) -> str:
    """Why a condition has no value at the last close. A FRED series the job fetches for the boards only
    (DFII10, SAHMREALTIME) may be missing without the day being incomplete, so the board says so."""
    if series.startswith("surprise:"):
        sid = series.partition(":")[2]
        fp = (first_prints or {}).get(sid)
        day = _landed_today(fp, prev, last) if prev is not None else None
        # Released today with no size: the stored first prints hold too few earlier surprises, or their typical one
        # is 0 (never "no first print": the print is there, the planner, 2026-12-03).
        return "no release today" if day is None else _no_size_reason(fp, sid, day)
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
            log.warning("library %s v%s: history not computed at the freeze: %s: %s", e["id"], e["version"],
                        type(err).__name__, str(err)[:300])
            row["history_error"] = HISTORY_NOT_COMPUTED
    return row


def missing_entry(e: dict, reason: str) -> dict:
    """A `missing` item: the entry's own words from library.toml with the reason, so the page can show
    "Claim: … — not scored yet: <reason>" (the front end, 2026-12-02)."""
    out = {"id": e["id"], "statement": e["statement"], "theme": e["theme"],
           "target_label": labels_of(e)["target_label"], "reason": reason}
    # reason_key only where the reason is one of REASON_KEYS (additive: absent on every other missing item).
    return out | ({"reason_key": REASON_KEYS[reason]} if reason in REASON_KEYS else {})


def _need(op: str, v: float) -> str:
    return {">=": f"{_num(v)} or more", ">": f"more than {_num(v)}", "<=": f"{_num(v)} or less",
            "<": f"less than {_num(v)}"}[op]


def _meets(x: float, op: str, v: float) -> bool:
    return {">=": x >= v, ">": x > v, "<=": x <= v, "<": x < v}[op]


def _short_of(x: float, op: str, v: float) -> str:
    """x to 2 dp, or to as many more as it takes for the shown value not to meet the threshold."""
    for d in range(2, 7):
        if not _meets(round(x, d), op, v):
            return f"{round(x, d) + 0.0:+.{d}f}"           # + 0.0: a value rounded to zero never shows as -0.00
    return f"{x:+g}"


def _release_reason(spec: dict, sids: list[str], today: list[dict]) -> str:
    """Why a claim whose release came out today did not fire, from today's reading: the surprise size against the
    threshold, or why there is no size; failing that, the first other condition not met today. Never None: a link
    that did not fire always says why (the planner, 2026-12-03)."""
    for cond in spec["conditions"]:
        sid = cond["series"].partition(":")[2]
        if not cond["series"].startswith("surprise:") or sid not in sids:
            continue
        r = next((t for t in today if t["series"] == cond["series"]), None)
        if r is None:
            return f"{surprises_title(sid)}: no reading stored for today"
        if r["value"] is None:                  # the card lists the release, so not "no release today"
            if r.get("reason") and r["reason"] != "no release today":     # the print is there, with no size
                return f"{surprises_title(sid)}: the surprise has no size ({r['reason']})"
            return f"{surprises_title(sid)}: no first print stored for today, so the surprise has no size"
        if not _meets(r["value"], cond["op"], cond["value"]):
            return (f"{surprises_title(sid)} surprise was {_short_of(r['value'], cond['op'], cond['value'])} typical "
                    f"surprises; the principle needs {_need(cond['op'], cond['value'])}")
    for cond in spec["conditions"]:             # the release's surprise was large enough: another condition was not met
        r = next((t for t in today if t["series"] == cond["series"]), None)
        if r is None or r["value"] is None:
            return f"the principle also needs {condition_text(cond)}, and that has no reading for today"
        if not _meets(r["value"], cond["op"], cond["value"]):
            return f"the principle also needs {condition_text(cond)}, and that was not met today"
    return "not every condition of the principle was met at today's close"


def release_links(keys: list[str] | None, rows: list[dict], cur: list[dict], live: dict) -> list[dict]:
    """The principles each of the day's releases tests (the planner, 2026-12-03): `keys` are the event_keys of the
    pack's in-window releases (boards.release_keys: the cause-candidates rule, so a release after the close or stale
    is not one), and a claim is listed for key K when its condition is a surprise in one of K's series. Listed fired
    or not; `reason` says why not, when the board knows. Only scored claims with a frozen history. By release, then
    claim id."""
    spec_of = {e["id"]: e["test_spec"] for e in cur if e["kind"] == "forward"}
    claims = sorted((r for r in rows if r["kind"] == "forward" and r["error"] is None and r.get("history")
                     and r["id"] in live), key=lambda r: r["id"])
    out = []
    for k in dict.fromkeys(keys or []):
        sids = [s for s, *_ in surprises.RELEASES.get(k, [])]
        for r in claims:
            spec, lv = spec_of[r["id"]], live[r["id"]]
            if any(c["series"].startswith("surprise:") and c["series"].partition(":")[2] in sids
                   for c in spec["conditions"]):
                out.append({"claim": r["id"], "key": k, "name": release_name(k), "fired": lv["fired"],
                            "reason": None if lv["fired"] else _release_reason(spec, sids, lv["today"]),
                            "sides_differ": any(t.get("sides_differ") for t in lv["today"])})
    return out


def card_links(cards: list[dict] | None, rows: list[dict], live: dict, names: dict | None = None) -> list[dict]:
    """The day's pack cards tied to claims through the card's own ticker, exactly (the planner, 2026-12-03); nothing
    matched by theme or name (releases are the day's, in release_links). `name` is the card's: the pack's
    display.names for its ticker (`names`), else the ticker:
    - "target": the card's ticker is the claim's target and the claim fired today or an earlier firing's window
      takes in today (`opened`: that firing's date);
    - "condition": the card's ticker is one of the funds the claim's conditions read and the claim fired today.
    Only scored claims with a frozen history. By card, then LINK_VIAS order, then claim id."""
    claims = [r for r in rows if r["kind"] == "forward" and r["error"] is None and r.get("history")
              and r["id"] in live]
    out = []
    for card in cards or []:
        tk = card.get("ticker")
        if not tk:
            continue
        for r in claims:
            lv = live[r["id"]]
            name = (names or {}).get(tk) or tk
            if tk == r["funds"]["target"] and lv["opened"]:
                out.append({"card": card.get("id"), "claim": r["id"], "via": "target", "key": tk, "name": name,
                            "fired": lv["fired"], "opened": lv["opened"]})
            if tk in r["funds"]["conditions"] and lv["fired"]:
                out.append({"card": card.get("id"), "claim": r["id"], "via": "condition", "key": tk, "name": name,
                            "fired": True, "opened": None})
    vias = {v: i for i, v in enumerate(LINK_VIAS)}
    order = {c.get("id"): i for i, c in enumerate(cards or [])}
    return sorted(out, key=lambda x: (order[x["card"]], vias[x["via"]], x["claim"]))


def board(entries: list[dict], p: Panel, pack_hash: str, first_prints=None, labels=None,
          refused: dict[str, str] | None = None, stored: dict | None = None, cards: list[dict] | None = None,
          releases: list[str] | None = None, release_error: str | None = None,
          today_sizes: dict | None = None, names: dict | None = None,
          first_print_rows: list[dict] | None = None, calendar: dict | None = None) -> dict:
    """The library_board document for the panel's last close. `refused` (id -> reason) lists the entries the
    freeze guard kept out of library_versions tonight; each appears once in `missing`, with that reason. `stored`
    is the stored version rows ({(id, version): row}); `cards` the day's pack cards, for card_links; `releases` the
    event_keys of the day's in-window releases, for release_links; `release_error` the exception type if they could
    not be read. A link list that cannot be built is null, with its `*_error` the exception type: [] means looked
    and found none, null could not look; a reading aid never costs the night its board (the planner, 2026-12-03).
    `today_sizes` (pack_sizes_today) is the day's pack's surprises items released at the last close, by series:
    today's reading of a surprise condition is the pack's size (TODAY_SIZE_NOTE). `names` is the day's pack's
    display.names, for the cards' names in card_links. `first_print_rows` (store.first_print_rows): each frozen
    history is recomputed on the first prints its freeze read (history_block). `calendar` ({"days": {event_key: release
    days}} or {"error": type}): a stored first print that lands on a day that is not its event's release day is not
    read (late_print). Without them the board is as before."""
    cur = current(entries)
    reg = regimes(p)
    live: dict = {}
    rows = [entry_board(e, entries, p, reg, first_prints, labels, (stored or {}).get((e["id"], int(e["version"]))),
                        live, today_sizes, first_print_rows, calendar) for e in cur]
    scored = [r for r in rows if r["kind"] == "forward" and r["error"] is None]
    linked = [r for r in rows if r["id"] not in (refused or {})]
    # Only the claims with a frozen history are tested (the planner, 2026-12-02): an entry in `refused` has none
    # tonight, so it is not counted, and with none tested there is no note.
    n = sum(r["id"] not in (refused or {}) for r in scored)
    return {"asof": p.last_date().date().isoformat(), "pack_hash": pack_hash, "version": VERSION,
            "multiple_testing_note": (f"{n} principles are tested here; at a 5% threshold about {round(n * 0.05)} "
                                      f"would look significant by chance.") if n else "",
            "triggered_note": TRIGGERED_NOTE,
            "triggered": [r["id"] for r in scored if r["triggered_today"]],
            "due": [r["id"] for r in scored if r["due_today"]],
            "entries": rows,
            "missing": [missing_entry(e, (refused or {}).get(e["id"]) or r["error"])
                        for e, r in zip(cur, rows) if (refused or {}).get(e["id"]) or r["error"]],
            "evidence_rubric": {"history": EVIDENCE_HISTORY, "since_added": EVIDENCE_SINCE, "joiner": EVIDENCE_JOINER,
                                "text": EVIDENCE_TEXT, "watch_text": WATCH_TEXT},
            "interval_note": INTERVAL_NOTE, "base_rate_note": BASE_RATE_NOTE,
            "links_note": LINKS_NOTE, "today_size_note": TODAY_SIZE_NOTE, "today_size_text": TODAY_SIZE_TEXT,
            **_links("card_links", lambda: card_links(cards, linked, live, names)),
            **_links("release_links", lambda: release_links(releases, linked, cur, live), release_error)}


def _links(key: str, build, error: str | None = None) -> dict:
    """{key: the list, key_error: None}, or {key: None, key_error: the exception type} when it could not be built."""
    if error is None:
        try:
            return {key: build(), f"{key}_error": None}
        except Exception as e:  # noqa: BLE001 - a link list is a reading aid; the board is written without it
            error = type(e).__name__
    return {key: None, f"{key}_error": error}
