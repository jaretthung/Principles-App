"""Is a stored name's price history on the provider's present basis? Read-only.

A split or dividend changes every adjusted close before its ex-date. A history fetched before the provider
applied it is on the old basis: every window across the ex-date reads a step that is not a move. EODHD's bulk
file for a past date R gives each name's adjusted close at the provider's present basis (jobs.REBASED_BY_ADJ
relies on the same fact), so one bulk read for R tells, for every stored name at once, whether its stored adjusted
close at R is still the provider's: the ratio stored / bulk is 1 up to rounding on the present basis, and off by
about the action's factor on an old one. That catches an action with an ex-date after R however late the
provider listed it. It is a test of basis, not of list membership.

`stale_since` is the one place that decides; `mca basischeck` prints it, and a nightly lookback is to use the
same function (the planner and the reviewer, 2026-12-16).
"""

from __future__ import annotations

import math
from datetime import date

import pandas as pd

ON_BASIS = "on basis"
STALE = "stale"
TOO_SMALL = "too small to tell"
NO_STORED = "no stored row at R"
NO_BULK = "no bulk row at R"
VERDICTS = (STALE, TOO_SMALL, NO_STORED, NO_BULK, ON_BASIS)

MAX_DECIMALS = 8        # a value with more decimals than this is treated as carrying 8 (float residue)
# US prices are given to the cent at least: a value that looks rounder (40.0, 105.5) is never judged coarser than 2
# decimals, so a round-looking price cannot widen its own tolerance enough to hide a payout.
MIN_DECIMALS = 2
FLOOR = 1e-9            # the tolerance never goes below this, whatever the decimals
# A step is told from noise only above this, whatever the rounding: the planner's choice of 2026-12-16 with the
# reviewer, provisional. Measured on the first real run: vendor revisions and mixed decimals at or below 2.0e-5, the
# smallest real mismatch 1.6e-4 (TSN), the smallest listed step 2.47e-4 (TXT); and a step under 1e-4 moves a stored
# one-day return by under 0.01 percentage point.
STEP_FLOOR = 1e-4
DECADES = tuple(range(8, 1, -1))   # |ratio - 1| is counted in [1e-k, 1e-(k-1)) for k = 8 .. 2: 1e-8 up to 1e-1


def decimals(x: float) -> int:
    """The decimals `x` is given to: the fewest d (at most MAX_DECIMALS) with round(x, d) equal to x up to float
    residue. A stored double read from the provider's "123.4567" gives 4."""
    x = float(x)
    for d in range(MAX_DECIMALS + 1):
        if abs(round(x, d) - x) <= 1e-12 * max(1.0, abs(x)):
            return d
    return MAX_DECIMALS


def given_decimals(values) -> int | None:
    """The decimals a source gives its values to: the most common decimals among them (the larger on a tie). One
    value cannot say (40.0 may be 40.0000), and a few with float residue must not set it; a column can."""
    ds = [decimals(v) for v in values if _num(v) is not None]
    if not ds:
        return None
    counts = pd.Series(ds).value_counts()
    return int(max(counts.index[counts == counts.max()]))


def value_decimals(x: float, column: int | None) -> int:
    """The decimals one value is judged at: its own (decimals), at least MIN_DECIMALS, and at most its column's
    most common count (given_decimals), so float residue (1 / 3 reads as 8) cannot make it finer than the source.

    Its own, not the column's: a source mixes them. The provider's adjusted close equals the 2-decimal close on a
    row with no split or dividend after it and is a computed 4-decimal value on a row with one, so at an R where
    most names had a payout since, the column reads 4 while a name without one is given to 2 (WMT at 2026-09-10:
    105.52 against 105.5196, |ratio - 1| 3.8e-6, inside its own 2-decimal rounding of 4.8e-5; judged at the
    column's 4 it read stale; the first real run, 2026-12-16)."""
    d = max(decimals(x), MIN_DECIMALS)
    return min(d, max(column, MIN_DECIMALS)) if column is not None else d


def tolerance(stored: float, bulk: float, stored_decimals: int, bulk_decimals: int) -> float:
    """The largest |stored / bulk - 1| that rounding alone can give: half a unit in the last decimal each value is
    given to (value_decimals), relative to each value, summed. A step smaller than this cannot be told from
    rounding."""
    t = 0.5 * 10.0 ** -stored_decimals / abs(float(stored)) + 0.5 * 10.0 ** -bulk_decimals / abs(float(bulk))
    return max(t, FLOOR)


def step_tolerance(a: float, b: float, a_column: int | None = None, b_column: int | None = None) -> float:
    """The most |a / b - 1| two adjusted closes may differ by and still be one basis: their rounding (each at its
    own decimals, at least MIN_DECIMALS, at most its column's when given: value_decimals) or STEP_FLOOR, whichever
    is larger. The one rule: basischeck's verdict and mca rebase's checks use it."""
    return max(tolerance(a, b, value_decimals(a, a_column), value_decimals(b, b_column)), STEP_FLOOR)


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None      # NaN, zero and negative prices read as no row


COLUMNS = ["ticker", "stored", "bulk", "ratio", "rounding", "tol", "verdict"]


def stale_since(stored: dict[str, float], bulk: dict[str, float], names: list[str],
                expected: dict[str, float] | None = None, fixed: float | None = None) -> pd.DataFrame:
    """One row per name, in `names` order: the stored and the bulk adjusted close at R, their ratio, the rounding
    tolerance (`rounding`, each value at value_decimals), the tolerance the verdict used (`tol`: step_tolerance,
    the rounding or STEP_FLOOR, whichever is larger) and the verdict.
    Each side's column count (given_decimals over the names read, the most a value is judged at) and `fixed` are
    in `.attrs`.

    The tolerance is provisional (the reviewer, 2026-12-16: its number is to come from the measured distribution of
    |ratio - 1|): step_tolerance by default, or `fixed`, one number for every name, when given.

    stale: |ratio - 1| above the tolerance. on basis: within it. With `expected` (name -> the ratio a listed action
    after R implies for a history fetched before it, from the provider's lists): a name within the tolerance whose
    implied step is itself within it is "too small to tell", never "on basis". A name with no usable stored or bulk
    value at R says which."""
    expected = expected or {}
    ds = given_decimals([stored.get(t) for t in names])
    db = given_decimals([bulk.get(t) for t in names])
    rows = []
    for t in names:
        s, b = _num(stored.get(t)), _num(bulk.get(t))
        row = {"ticker": t, "stored": s, "bulk": b, "ratio": None, "rounding": None, "tol": None}
        if s is None or b is None:
            rows.append(row | {"verdict": NO_STORED if s is None else NO_BULK})
            continue
        r, rounding = s / b, tolerance(s, b, value_decimals(s, ds), value_decimals(b, db))
        tol = step_tolerance(s, b, ds, db) if fixed is None else float(fixed)
        if abs(r - 1) > tol:
            v = STALE
        elif t in expected and abs(expected[t] - 1) <= tol:
            v = TOO_SMALL
        else:
            v = ON_BASIS
        rows.append(row | {"ratio": r, "rounding": rounding, "tol": tol, "verdict": v})
    out = pd.DataFrame(rows, columns=COLUMNS)
    out.attrs = {"stored_decimals": ds, "bulk_decimals": db, "fixed": fixed}
    return out


def decade_counts(devs) -> list[tuple[str, int]]:
    """|ratio - 1| values counted: exactly 0, below 1e-8, each decade [1e-k, 1e-(k-1)) from 1e-8 up to 1e-1, and
    1e-1 or more. Every finite value is in exactly one bin, so the counts sum to the values read."""
    xs = [abs(float(x)) for x in devs if x is not None and math.isfinite(float(x))]
    out = [("0", sum(x == 0 for x in xs)), ("below 1e-8", sum(0 < x < 1e-8 for x in xs))]
    for k in DECADES:
        lo, hi = 10.0 ** -k, 10.0 ** -(k - 1)
        out.append((f"1e-{k} to 1e-{k - 1}", sum(lo <= x < hi for x in xs)))
    out.append(("1e-1 or more", sum(x >= 1e-1 for x in xs)))
    return out


def listed_steps(listed: dict[str, list[dict]], close_before: dict[str, dict[date, float]]) -> list[dict]:
    """Each listed action's own step, smallest first: a dividend v over the close c on the session before its
    ex-date (v / c), a split's |factor - 1|. An action with no amount or no prior close has step None, last."""
    out = []
    for t, acts in listed.items():
        for a in acts:
            step = None
            if a["amount"] is not None and a["kind"] == "split":
                step = abs(a["amount"] - 1)
            elif a["amount"] is not None:
                c = _num(close_before.get(t, {}).get(a["ex"]))
                step = a["amount"] / c if c is not None else None
            out.append({"ticker": t, "ex": a["ex"], "text": a["text"], "step": step,
                        "close": close_before.get(t, {}).get(a["ex"])})
    return sorted(out, key=lambda x: (x["step"] is None, x["step"] or 0.0, x["ticker"], x["ex"]))


# ---------------------------------------------------------------- the provider's lists, to explain a ratio


def _split_factor(text) -> float | None:
    """EODHD's split as "new/old" ("2.000000/1.000000" for two for one): the ratio an old-basis adjusted close
    stands to the new one."""
    try:
        new, old = (float(x) for x in str(text).split("/"))
    except (TypeError, ValueError):
        return None
    return new / old if new > 0 and old > 0 else None


def _dividend(row: dict) -> float | None:
    for k in ("dividend", "value", "unadjustedValue"):
        v = _num(row.get(k))
        if v is not None:
            return v
    return None


def listed_actions(acts_by_day: dict[date, dict[str, pd.DataFrame]], names: set[str]) -> dict[str, list[dict]]:
    """name -> [{"ex": date, "kind": "split" | "dividend", "amount": float | None, "text": str}], from
    eodhd.corporate_actions frames keyed by the day they were asked for."""
    out: dict[str, list[dict]] = {}
    for day, acts in sorted(acts_by_day.items()):
        for kind, df in (acts or {}).items():
            if df is None or df.empty or "code" not in df.columns:
                continue
            for row in df.to_dict("records"):
                t = row.get("code")
                if t not in names:
                    continue
                ex = pd.Timestamp(row.get("date") or day).date()
                if kind == "splits":
                    out.setdefault(t, []).append({"ex": ex, "kind": "split", "amount": _split_factor(row.get("split")),
                                                  "text": f"split {row.get('split')}"})
                else:
                    v = _dividend(row)
                    out.setdefault(t, []).append({"ex": ex, "kind": "dividend", "amount": v,
                                                  "text": f"dividend {v:g}" if v is not None else "dividend (no amount)"})
    return out


def implied_ratio(actions: list[dict], close_before: dict[date, float]) -> float | None:
    """The stored / present ratio a history fetched before every action in `actions` would show at a date before
    them all: the product of each action's factor. A dividend v with the close c on the session before its ex-date
    scales earlier adjusted closes by 1 - v / c, so an old-basis value stands to the new one as 1 / (1 - v / c); a
    split new/old as new / old. None when an amount or a prior close is missing."""
    r = 1.0
    for a in actions:
        if a["amount"] is None:
            return None
        if a["kind"] == "split":
            r *= a["amount"]
            continue
        c = _num(close_before.get(a["ex"]))
        if c is None or a["amount"] >= c:
            return None
        r *= 1.0 / (1.0 - a["amount"] / c)
    return r
