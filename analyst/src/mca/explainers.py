"""Event explainers: what each of the day's events was, how it came out, what usually follows, and what did.

A pack section for the page (no model, not scored; the writer does not get it yet). One explainer per event
whose first reacting session is the pack's day, plus today's after-close reports, which react tomorrow
(shown as pending). Each has:
- glossary: static teaching text from explainers.toml (what it is, who publishes it, when, why it matters,
  and the numbers markets watch first);
- outcome: the release's first print, the previous print and its revision (from the surprise table's ALFRED
  vintages), or a company's EPS against its own source's estimate (Finnhub, or a backfilled source);
- expectations and direction: above, below or in line with the basis, with its threshold. For a macro
  release the basis is the surprise table's naive proxy, which is never called a consensus or an
  expectation; for earnings it is Finnhub's EPS estimate, named as such;
- chain: the textbook steps from explainers.toml, each paired with its instrument (or none), the direction it
  usually moves for this reading, today's move, and fits / against / flat. Fits or not, a verdict does not
  show the event caused the move: every explainer on the same session shares it (`shared_with`).

The day's moves are listed once (`day_moves`), never under an event. Nothing here reads data after the day.
"""

from __future__ import annotations

import math
import re
import tomllib
from functools import cache
from pathlib import Path

import numpy as np
import pandas as pd

from . import universe
from .stats import earnings as eps
from .stats import events as ev_stats
from .stats import robust
from .surprises import PROXY_NOTE

VERSION = "explainers/1"
LABEL = "What happened, and what it usually means"
DAY_MOVES_LABEL = "The day's moves (every event on the day shares them)"
CHAIN_NOTE = "usually, not always"
CAVEAT = "fits or not, this does not show the release caused the move"
FLAT_SWINGS = 0.5        # |move| under half a usual daily swing: flat, not judged either way
INLINE_SIZE = 0.25       # a release within a quarter of a typical surprise of its proxy: in line
EPS_INLINE = eps.EPS_INLINE
MAX_EARNINGS = 10        # company results shown; the rest are counted in `more_earnings`
RUN_UP_SESSIONS = 20
YIELDS = {"DGS2": "2-year Treasury yield", "DGS10": "10-year Treasury yield"}
DAY_MOVES = [*ev_stats.REACTION_PANEL, *YIELDS]
RULE = ("Outcome: the first print as published on the release day (ALFRED). Basis: the surprise table's simple "
        f"stand-in for a macro release (in line within {INLINE_SIZE} typical surprises), Finnhub's EPS estimate for "
        f"earnings (in line within half a cent). Moves: last close before the event to the first reacting close; "
        f"flat under {FLAT_SWINGS} usual daily swings.")

# What each surprise-table series' number is, in words, for the page.
UNITS_WORDS = {
    "PAYEMS": "thousand jobs added, change from the month before",
    "UNRATE": "percent of the labor force",
    "CPIAUCSL": "percent change from the month before",
    "CPILFESL": "percent change from the month before",
    "PPIFIS": "percent change from the month before",
    "PCEPILFE": "percent change from the month before",
    "RSAFS": "percent change from the month before",
    "INDPRO": "percent change from the month before",
    "A191RL1Q225SBEA": "percent, growth over the quarter at an annual rate",
    "ICSA": "claims filed in the week",
    "JTSJOL": "thousand openings",
    "HOUST": "thousand homes started, at an annual rate",
}
# The period a series' observation date stands for.
PERIOD = {"A191RL1Q225SBEA": "quarter", "ICSA": "week"}
OPPOSITE = {"stronger": "weaker", "weaker": "stronger", "hotter": "cooler", "cooler": "hotter"}
JOBS_SECOND = ("UNRATE", -1)   # a higher unemployment rate is a weaker reading: mixed when it disagrees


@cache
def text() -> dict:
    """The static glossary and chains (explainers.toml)."""
    return {k: v for k, v in _toml().items() if not k.startswith("_")}


@cache
def _toml() -> dict:
    with open(Path(__file__).with_name("explainers.toml"), "rb") as f:
        return tomllib.load(f)


def guard_settings() -> dict:
    """The size guard's index, thresholds and words (explainers.toml [_guard])."""
    return dict(_toml()["_guard"])


def calendar_keys() -> list[str]:
    """Every event key the calendar can produce: FRED's releases, FOMC and EARNINGS (one key for all companies)."""
    from .data import fred

    return [k for k, _ in fred.KEY_RELEASES.values()] + ["FOMC", "EARNINGS"]


def slug(event_key: str, day) -> str:
    """A URL-safe id: `cpi-2026-12-10`, `earnings-nvda-2026-11-19`."""
    return re.sub(r"[^a-z0-9]+", "-", f"{event_key}-{pd.Timestamp(day).date()}".lower()).strip("-")


def when_words(time_et, kind: str) -> str | None:
    if not isinstance(time_et, str) or not time_et.strip():
        return None
    t = time_et.strip().lower()
    if t == "bmo":
        return "before the open"
    if t == "amc":
        return "after the close"
    if kind == "earnings" and t == "12:00":       # Finnhub's "during market hours"
        return "during market hours"
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", t)
    if not m:
        return None
    h, mi = int(m.group(1)), m.group(2)
    return f"{(h - 1) % 12 + 1}:{mi} {'a.m.' if h < 12 else 'p.m.'} ET"


def _period(series: str, observed: str | None) -> str | None:
    if not observed:
        return None
    d = pd.Timestamp(observed)
    kind = PERIOD.get(series, "month")
    if kind == "quarter":
        return f"Q{d.quarter} {d.year}"
    if kind == "week":
        return f"week ending {d.day} {d.strftime('%B %Y')}"
    return d.strftime("%B %Y")


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _r(x, n: int = 2) -> float | None:
    return None if x is None or not np.isfinite(x) else round(float(x), n)


def release_text(x: float) -> str:
    """A number as text, no more precise than a release: 0 decimals from 1,000, 1 from 100, 2 from 1, and 2
    significant figures below 1 (so a band of 0.025 stays 0.025, not 0.03 or 0.00). The page prints it as given."""
    a = abs(x)
    if a >= 1000:
        return f"{x:,.0f}"
    if a >= 100:
        return f"{x:,.1f}"
    if a >= 1 or a == 0:
        return f"{x:.2f}"
    return f"{float(f'{x:.2g}'):g}"


class _Moves:
    """Close-to-close moves and their usual daily swing, for tickers (in %) and yields (in bp)."""

    def __init__(self, p):
        self.p = p
        self._scale: dict[str, pd.Series | None] = {}
        self._level: dict[str, pd.Series | None] = {}

    def level(self, inst: str) -> pd.Series | None:
        if inst not in self._level:
            s = None
            if inst in YIELDS:
                if not self.p.macro.empty and inst in self.p.macro.columns:
                    s = self.p.macro[inst].reindex(self.p.dates)
            elif self.p.has(inst):
                s = self.p.close[inst]
            self._level[inst] = s
        return self._level[inst]

    def _diffs(self, inst: str, s: pd.Series) -> pd.Series:
        return s.diff() if inst in YIELDS else s.pct_change(fill_method=None)

    def scale(self, inst: str) -> pd.Series | None:
        if inst not in self._scale:
            s = self.level(inst)
            self._scale[inst] = None if s is None else robust.rolling_scale(self._diffs(inst, s).dropna())
        return self._scale[inst]

    def move(self, inst: str, base: int, react: int) -> dict | None:
        """The move from the close at position `base` to the close at `react`, with its size in usual daily
        swings (the swing as of the reacting day, from earlier days only)."""
        s = self.level(inst)
        if s is None or react >= len(self.p.dates):
            return None
        a, b = _num(s.iloc[base]), _num(s.iloc[react])
        if a is None or b is None or (inst not in YIELDS and a == 0):
            return None
        raw = b - a if inst in YIELDS else b / a - 1
        sc = self.scale(inst)
        day = self.p.dates[react]
        unit = _num(sc.get(day)) if sc is not None else None
        days = react - base
        swings = raw / (unit * math.sqrt(days)) if unit and days > 0 else None
        return {"move": _r(raw * 100, 1 if inst in YIELDS else 2), "units": "bp" if inst in YIELDS else "%",
                "swings": _r(swings)}

    def net_swings(self, inst: str, index: str, base: int, react: int) -> float | None:
        """The ticker's move net of the index's (both in %), in the ticker's usual swings over the span."""
        a, i = self.level(inst), self.level(index)
        if a is None or i is None or react >= len(self.p.dates) or react <= base:
            return None
        a0, a1, i0, i1 = (_num(x) for x in (a.iloc[base], a.iloc[react], i.iloc[base], i.iloc[react]))
        if None in (a0, a1, i0, i1) or a0 == 0 or i0 == 0:
            return None
        sc = self.scale(inst)
        unit = _num(sc.get(self.p.dates[react])) if sc is not None else None
        return _r(((a1 / a0 - 1) - (i1 / i0 - 1)) / (unit * math.sqrt(react - base))) if unit else None

    def name(self, inst: str) -> str:
        if inst in YIELDS:
            return YIELDS[inst]
        m = self.p.meta
        if not m.empty and inst in m.index and isinstance(m.at[inst, "name"], str):
            return m.at[inst, "name"]
        return inst


def verdict(expected: int, swings: float | None) -> tuple[str, str | None]:
    """fits / against / flat for a move expected up (+1) or down (-1)."""
    if swings is None:
        return "not_judged", "no move"
    if abs(swings) < FLAT_SWINGS:
        return "flat", None
    return ("fits" if (swings > 0) == (expected > 0) else "against"), None


def guard(kind: str, part: dict, mv: _Moves, sp, skip: dict | None = None) -> dict | None:
    """The size guard, or None when the index's move on the reacting session is within its usual range. On a day
    the index moved more than G["index_swings"] usual swings, a release whose own surprise is small (under
    G["surprise_size"] typical surprises, or with no size) is not judged: so large a day likely has another cause.
    For company results the stock's own move net of the index stands in for the surprise. Applied to `part`.

    The index in `skip` (held back that day): its move is not read, so the check cannot run. The guard is then
    fired and unchecked, with the unchecked text and no index move or number (null, never made up), and every
    judged step is not judged with that same text. The writer's model view (brief-draft/5) sees the guard whole,
    so it carries no index number (the reviewer's condition 2, 2026-12-16)."""
    G = guard_settings()
    if sp is None:
        return None
    if G["index"] in (skip or {}):
        _not_judged(part, G["unchecked"])
        return {"index": G["index"], "index_move": None, "index_swings_over": G["index_swings"], "fired": True,
                "unchecked": True, "text": G["unchecked"]}
    idx = mv.move(G["index"], *sp)
    if not idx or idx["swings"] is None or abs(idx["swings"]) <= G["index_swings"]:
        return None
    out = {"index": G["index"], "index_move": idx, "index_swings_over": G["index_swings"]}
    if kind == "earnings":
        net = mv.net_swings(part["ticker"], G["index"], *sp)
        own_large = net is not None and abs(net) >= G["stock_net_swings"]
        out |= {"measure": "stock_net_swings", "value": net, "under": G["stock_net_swings"]}
        words = (G["held_earnings"], G["fired_earnings"])
    else:
        size = _num((part.get("expectations") or {}).get("size"))
        own_large = size is not None and abs(size) >= G["surprise_size"]
        out |= {"measure": "surprise_size", "value": size, "under": G["surprise_size"]}
        words = (G["held"], G["fired"])
    out["fired"] = not own_large
    out["text"] = words[1] if out["fired"] else f"{words[0]}; {CAVEAT}"
    if out["fired"]:
        _not_judged(part, words[1])
    return out


def _not_judged(part: dict, text: str) -> None:
    """Every judged step of `part` not judged, its reason the guard's text, byte for byte (the page shows a step
    whose reason equals the fired guard's text once, not after its own "not judged: ")."""
    for st in part["chain"]["steps"]:
        if st.get("verdict") in ("fits", "against", "flat"):
            st["verdict"], st["verdict_reason"] = "not_judged", text


def _sector_fund(p, ticker: str) -> str | None:
    f = universe.SECTOR_FUNDS.get(p.sector_of(ticker) or "")
    return f.ticker if f is not None and p.has(f.ticker) else None


def _chain(entry: dict, reading: int | None, why_not: str | None, mv: _Moves, sp, subs: dict,
           skip: dict | None = None) -> dict:
    """The steps, each paired with its instrument's move and verdict. `reading` is +1 when the headline came
    in above its basis, -1 below, 0 in line, None when there is no reading. A step whose instrument is in `skip`
    (held back that day) is kept, with no move, not judged and `held_back` set; its reason is the stored one."""
    steps, instruments = [], []
    for st in entry.get("steps", []):
        inst = st.get("instrument")
        inst = subs.get(inst, inst) if inst else None
        row = {"text": st["text"], "instrument": None}
        if not inst:
            steps.append(row)
            continue
        sign = int(st.get("sign", 0))
        obs = mv.move(inst, *sp) if sp is not None and inst not in (skip or {}) else None
        if inst in (skip or {}):
            expected = (None if sign == 0 or not reading else "up" if sign * reading > 0 else "down")
            row.update({"instrument": inst, "instrument_name": mv.name(inst),
                        "kind": "yield" if inst in YIELDS else "price", "sign": sign, "expected": expected,
                        "observed": None, "verdict": "not_judged", "verdict_reason": held_reason(skip, inst),
                        "held_back": True})
            steps.append(row)
            if inst not in instruments:
                instruments.append(inst)
            continue
        if sign == 0:
            expected, v, why = "no fixed direction", "not_judged", "no fixed direction"
        elif reading is None:
            expected, v, why = None, "not_judged", why_not
        elif reading == 0:
            expected, v, why = "little change", "not_judged", "in line: no move expected either way"
        else:
            expected = "up" if sign * reading > 0 else "down"
            v, why = verdict(sign * reading, obs["swings"] if obs else None)
        row.update({"instrument": inst, "instrument_name": mv.name(inst),
                    "kind": "yield" if inst in YIELDS else "price", "sign": sign, "expected": expected,
                    "observed": obs, "verdict": v, "verdict_reason": why})
        steps.append(row)
        if inst not in instruments:
            instruments.append(inst)
    return {"if": entry.get("chain_if"), "note": CHAIN_NOTE, "caveat": CAVEAT, "steps": steps,
            "instruments": instruments}


def _glossary(key: str, entry: dict) -> dict:
    return {"key": key, **{k: entry.get(k) for k in ("name", "what", "who", "when", "why", "watch", "usually_small")}}


def _direction_from(item: dict) -> tuple[int, str, str]:
    """(reading, word, threshold) for a surprise-table item."""
    s, typ = item.get("surprise"), item.get("typical")
    if typ:
        thr = INLINE_SIZE * typ
        r = 0 if abs(s) < thr else (1 if s > 0 else -1)
        return r, {1: "above", -1: "below", 0: "inline"}[r], f"in line within {INLINE_SIZE} typical surprises ({release_text(thr)})"
    r = 0 if s == 0 else (1 if s > 0 else -1)
    return r, {1: "above", -1: "below", 0: "inline"}[r], "no in-line band (too few earlier releases to size a surprise)"


def _macro(key: str, entry: dict, e: dict, surprises: dict, mv: _Moves, sp, skip: dict | None = None) -> dict:
    head = entry.get("headline") or ""
    items = [i for i in (surprises.get("items") or []) if i.get("event_key") == key]
    missing = [m for m in (surprises.get("missing") or []) if m.get("event_key") == key]
    rows = [{k: i.get(k) for k in ("series", "name", "units", "stat", "first_print", "previous", "previous_now",
                                   "revision", "observed", "released")} | {"units_words": UNITS_WORDS.get(i["series"])}
            for i in items]
    out: dict = {"outcome": {"headline": head or None, "rows": rows,
                             "missing": [{"series": m["series"], "name": m["name"], "reason": m["reason"]} for m in missing]}}
    hi = next((i for i in items if i["series"] == head), None)
    period = _period(head, hi.get("observed")) if hi else None
    out["name"] = f"{entry['name']}, {period}" if period else entry["name"]
    if not head:
        out["outcome"]["note"] = "no number is read by code for this event"
    if hi is None:
        why = ("the headline was not read: " + next((m["reason"] for m in missing if m["series"] == head), "not tracked")
               if head else "judged only against a sourced reading (not in the pack yet)")
        out["expectations"] = {"basis": "none", "note": why}
        out["direction"] = {"word": None, "reading": None, "threshold": None}
        out["chain"] = _chain(entry, None, why, mv, sp, {}, skip)
        return out
    r, word, thr = _direction_from(hi)
    higher = entry.get("higher") or ""
    rule = hi.get("proxy_rule") or ""
    against = "the previous release" if rule.startswith("previous") else "the average of the last 3 releases"
    reading_words = None
    if r and higher:
        reading_words = f"{higher if r > 0 else OPPOSITE.get(higher, higher)} than {against}"
    elif r == 0:
        reading_words = f"in line with {against}"
    if key == "JOBS" and r:
        sid, sgn = JOBS_SECOND
        second = next((i for i in items if i["series"] == sid), None)
        if second is not None:
            r2, _, _ = _direction_from(second)
            if r2 and r2 * sgn != r:
                word, reading_words = "mixed", "mixed: payrolls and the unemployment rate point different ways"
    out["expectations"] = {"basis": "proxy", "value": hi.get("proxy"), "units": hi.get("units"),
                           "units_words": UNITS_WORDS.get(head), "proxy_rule": rule, "note": PROXY_NOTE,
                           "surprise": hi.get("surprise"), "size": hi.get("size")}
    out["direction"] = {"word": word,
                        "label": {"above": "above the stand-in", "below": "below the stand-in", "inline": "in line with the stand-in",
                                  "mixed": "mixed"}[word],
                        "reading": reading_words, "threshold": thr}
    chain_reading = None if word == "mixed" else r
    out["chain"] = _chain(entry, chain_reading, "mixed reading: not judged" if word == "mixed" else None, mv, sp, {},
                          skip)
    return out


def _earnings(entry: dict, e: dict, mv: _Moves, sp, p, skip: dict | None = None) -> dict:
    """A company's results. The stock held back that day (in `skip`): nothing on the item comes from its price,
    the EPS and its estimate stay (the planner's option B, 2026-12-16): its steps are held back, positioning is
    None and the guard's net move is None; the sector fund's step is judged as usual. A stock in `skip` is always
    the item's $stock, whatever closes the panel holds (the planner, 2026-12-16): so every held-back company that
    has a results item carries held_back on its stock step. Only a stock not held back with no close has none."""
    tk = str(e.get("ticker") or str(e["event_key"]).split(":", 1)[-1])
    q = re.search(r"\((Q\d \d{4})\)", str(e.get("name") or ""))
    company = mv.name(tk)
    name = f"{company} ({tk}) quarterly results" if company != tk else f"{tk} quarterly results"
    out: dict = {"ticker": tk, "name": f"{name}, {q.group(1)}" if q else name}
    act, est = _num(e.get("actual")), _num(e.get("expected"))
    info = eps.source_info(e.get("source"))
    out["outcome"] = {"headline": "EPS", "eps_actual": act, "eps_estimate": est, "eps_note": info["eps_note"],
                      "revenue_actual": None, "revenue_estimate": None,
                      "revenue_note": "not stored yet (the calendar table has no revenue columns)",
                      "missing": [] if act is not None else [{"series": "EPS", "name": "EPS", "reason": "no actual stored yet"}]}
    if est is None:
        out["expectations"] = {"basis": "none", "note": "no estimate stored"}
    else:
        out["expectations"] = {"basis": "provider_estimate", "value": est, "units": "EPS, dollars per share",
                               "source": info["label"], "source_url": info["url"], "note": info["estimate_note"]}
    r, word = eps.direction(act, est)
    out["direction"] = {"word": word, "label": info["labels"][word], "reading": None, "threshold": eps.THRESHOLD}
    subs = {"$stock": tk if p.has(tk) or tk in (skip or {}) else None, "$sector": _sector_fund(p, tk)}
    why = "no EPS against an estimate yet" if r is None else None
    out["chain"] = _chain(entry, r, why, mv, sp, subs, skip)
    # Guidance is shown when a source states it (brief-draft/5), never scored: the verdicts stay on the EPS surprise.
    out["chain"]["note"] = CHAIN_NOTE + "; guidance often matters more"
    out["positioning"] = None if tk in (skip or {}) else _run_up(mv, tk, sp)
    return out


def _run_up(mv: _Moves, tk: str, sp) -> dict | None:
    """The stock's move over the RUN_UP_SESSIONS before the report, in usual swings over that many sessions."""
    if sp is None or sp[0] < RUN_UP_SESSIONS:
        return None
    got = mv.move(tk, sp[0] - RUN_UP_SESSIONS, sp[0])
    if got is None:
        return None
    return {"sessions": RUN_UP_SESSIONS, "move": got["move"], "units": "%", "swings": got["swings"],
            "note": f"the {RUN_UP_SESSIONS} sessions before the report, in usual swings over that span"}


def _events(p, asof, events_today: list[dict], events_prior: list[dict]) -> list[tuple[dict, tuple | None, str]]:
    """(event, (base, react) positions or None, state) for every event whose first reacting session is today
    ("reacted"), or today's events that react on a later session ("pending")."""
    out = []
    for e in [*events_prior, *events_today]:
        if not e.get("event_key") or e.get("date") is None:
            continue
        when = ev_stats.timing(e.get("time_et"))
        sp = ev_stats._session_positions(p.dates, e["date"], when)
        d = pd.Timestamp(e["date"]).normalize()
        if sp is None:
            if d == asof:
                out.append((e, None, "pending"))
            continue
        react = sp[1]
        if react < len(p.dates) and p.dates[react] == asof:
            out.append((e, sp, "reacted"))
        elif react >= len(p.dates) and d == asof:
            out.append((e, None, "pending"))
    return out


def _priority(p, cards: list[dict]):
    on_card = {t for c in cards for t in [c.get("ticker"), *(c.get("members") or [])] if t}

    def key(e: dict):
        tk = str(e.get("ticker") or str(e["event_key"]).split(":", 1)[-1])
        w = _num(p.meta.at[tk, "index_weight"]) if not p.meta.empty and tk in p.meta.index else None
        return (0 if tk in on_card else 1, -(w or 0.0), tk)

    return key


def day_moves(p, asof, mv: _Moves, skip: dict | None = None) -> list[dict]:
    pos = p.dates.searchsorted(asof)
    if pos == 0 or pos >= len(p.dates):
        return []
    out = []
    for inst in DAY_MOVES:
        if inst in (skip or {}):
            continue
        got = mv.move(inst, pos - 1, pos)
        if got is not None:
            out.append({"instrument": inst, "instrument_name": mv.name(inst),
                        "kind": "yield" if inst in YIELDS else "price", **got})
    return out


HELD_REASON = "price held back until confirmed"


def held_reason(skip: dict | None, inst: str) -> str:
    """The stored reason a held-back name's price is not used today, or HELD_REASON (no cause named)."""
    why = (skip or {}).get(inst)
    return why if isinstance(why, str) and why.strip() else HELD_REASON


def build(p, asof, events_today: list[dict], events_prior: list[dict], surprises: dict | None,
          cards: list[dict] | None = None, skip: dict | None = None) -> dict:
    """The pack's `event_explainers` section. `p` may run past `asof`: it is cut at the day first.

    `skip` (ticker -> reason): the run's held-back set, the names held back before scoring and the screen's
    suspects (pipeline.run_day's one set). Their day is blanked here (pipeline.hold_back), whatever panel the
    caller passes, so no caller gets a move for one. A step on such a name is held back (_chain), a day-moves row
    is named in day_moves.held_back, a company's results keep their EPS with nothing from the stock's price
    (_earnings), and the index held back leaves the size guard unchecked (guard)."""
    from .pipeline import hold_back

    skip = {t: why for t, why in (skip or {}).items() if t}
    asof = pd.Timestamp(asof).normalize()
    if len(p.dates) and p.dates[-1] > asof:
        p = p.asof(asof)
    p = hold_back(p, list(skip), asof)
    mv = _Moves(p)
    T, G = text(), guard_settings()
    found = _events(p, asof, events_today or [], events_prior or [])
    macro = [x for x in found if not str(x[0]["event_key"]).startswith("EARNINGS:")]
    prio = _priority(p, cards or [])
    earn = sorted([x for x in found if str(x[0]["event_key"]).startswith("EARNINGS:")],
                  key=lambda x: (x[2] != "reacted", prio(x[0])))     # reacted first, then card, then weight
    more = max(0, len(earn) - MAX_EARNINGS)
    items = []
    for e, sp, state in [*macro, *earn[:MAX_EARNINGS]]:
        key = str(e["event_key"])
        gkey = "EARNINGS" if key.startswith("EARNINGS:") else key
        kind = "earnings" if gkey == "EARNINGS" else "fomc" if gkey == "FOMC" else "release"
        base = {"id": slug(key, e["date"]), "event_key": key, "kind": kind,
                "date": str(pd.Timestamp(e["date"]).date()), "time_et": e.get("time_et"),
                "when": when_words(e.get("time_et"), kind), "timing": ev_stats.timing(e.get("time_et")),
                "state": state, "session": str(p.dates[sp[1]].date()) if sp else None,
                "window": "close" if sp else None}
        entry = T.get(gkey)
        if entry is None:
            items.append(base | {"name": e.get("name") or key, "status": "withheld",
                                 "withheld_reason": "no glossary entry for this event"})
            continue
        part = (_earnings(entry, e, mv, sp, p, skip) if kind == "earnings"
                else _macro(key, entry, e, surprises or {}, mv, sp, skip))
        if state == "pending":
            part["chain"]["pending"] = "reacts on the next session"
        part["guard"] = guard(kind, part, mv, sp, skip)
        items.append(base | {"status": "pass", "withheld_reason": None, "glossary": _glossary(gkey, entry)} | part)
    sessions: dict[str | None, list[str]] = {}
    for it in items:
        sessions.setdefault(it["session"], []).append(it["id"])
    for it in items:
        it["shared_with"] = [i for i in sessions.get(it["session"], []) if i != it["id"]] if it["session"] else []
    return {"version": VERSION, "label": LABEL, "rule": RULE, "asof": str(asof.date()),
            "flat_swings": FLAT_SWINGS, "caveat": CAVEAT,
            "guard": {k: G[k] for k in ("index", "index_swings", "surprise_size", "stock_net_swings")},
            "day_moves": {"label": DAY_MOVES_LABEL, "window": "prior close to today's close",
                          "rows": day_moves(p, asof, mv, skip),
                          **({"held_back": [i for i in DAY_MOVES if i in skip]} if any(i in skip for i in DAY_MOVES)
                             else {})},
            "items": items, "more_earnings": more,
            "note": None if items else "no event reacted today"}
