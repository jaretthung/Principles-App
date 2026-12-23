"""Apply one listed cash dividend to one name's stored adjusted closes, by hand (mca dividend).

The provider listed some payouts after the ex-date night had been saved (DBA, RSP and UUP, ex 2026-12-21, absent
from that night's list), so the nightly re-fetch never ran for them and the stored adjusted closes carry no step.
The provider's own adjusted history cannot be copied in either: near a recent ex-date it has held the step on the
wrong session (UUP's at 12-17, where the raw closes show none). This tool takes the date and the amount from the
provider's dividend list and does the arithmetic itself, as designed with the planner and the reviewer
(2026-12-23, unit U-A):

- run only as a Manual tasks run, never while a Daily close is running or queued; --write never on a weekday before
  23:00Z or before the previous night's late entries have all run, and only on the owner's decision on a dry run
  the reviewer has read, with --source naming the basischeck --lists run the reviewer read for this payout;
- calls: the name's dividend and split lists (two), and the bulk file at R (one, or up to HOLE_TRIES more);
  no per-symbol history is read;
- every stored adjusted close of the name before the ex-date, back to the first row stored, is multiplied by
  f = 1 - V / c, V the listed amount (the sum when the list gives two on one date) and c the stored close on the
  session before; open, high, low, close, volume, source and dates are written back as stored; nothing else is
  written: no pack, brief, board or save of any day;
- dividends only: a split listed from SPLIT_WINDOW sessions before the ex-date on refuses the name (splits are
  out of scope here);
- nothing is kept but the job's log: a payout already applied shows as a step of its size in the stored factor
  (adj_close / close), which this tool finds and refuses to apply again; that step is believed only when the
  factor is flat on the NEAR sessions either side of it, save for a step a listed payout explains (unit U-B1g):
  a lone odd row before or on the ex-date also steps by the payout's size there.

A dry run unless `write`. Exit 0 when the payout was written, would be (dry run), or is already in the stored
closes; 1 when refused.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, timedelta

import numpy as np
import pandas as pd

from . import basis, jobs
from .rebase import SAME
from .stats.robust import robust_center_scale
from .store import PRICE_COLS

NEAR = 5             # sessions either side of the ex-date searched for a stored step of the payout's size
SAME_SIZE = 0.25     # a stored step within this share of the payout's own step is "the same size"
LARGE = 3.0          # a payout of this many scales or more must not leave the ex-date's return more extreme
Z_STEP = 4.0         # ... than Z_STEP scales from the median and than the raw return there (the reviewer, 12-23)
SCALE_DAYS = 252     # stored one-day returns before the ex-date the scale is taken from (fewer: refused)
REF_BACK = 5         # R by default: this many stored sessions before the ex-date
HOLE_TRIES = 2       # earlier sessions tried when the provider is unadjusted at R (a hole before a recent ex-date)
SPLIT_WINDOW = 30    # sessions either side of the ex-date with no listed split
LIST_DAYS = 70       # the lists are read from this many calendar days before the ex-date: SPLIT_WINDOW and R
AMOUNT_TOL = 1e-9    # --amount must equal the list's amount to float residue
AFTER_TOL = 1e-9     # after the write every other one-day return must equal its old value to float residue


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def _half(x: float) -> float:
    """Half a unit in the last decimal x is given to, relative to x (basis.value_decimals)."""
    return 0.5 * 10.0 ** -basis.value_decimals(x, None) / abs(x)


def step_tolerance(adj0: float, close0: float, adj1: float, close1: float) -> float:
    """The most |1 - q| rounding alone can give for q = (adj0 / close0) / (adj1 / close1), the factor's step
    from one session to the next, or basis.STEP_FLOOR, whichever is larger."""
    return max(_half(adj0) + _half(close0) + _half(adj1) + _half(close1), basis.STEP_FLOOR)


def listed_dividends(frame: pd.DataFrame) -> dict[date, list[float | None]]:
    """eodhd.dividends' frame as ex-date -> amounts (a date can carry two: a regular and a special payout)."""
    out: dict[date, list[float | None]] = {}
    for ex, v in zip(frame.index, frame["value"] if "value" in frame.columns else [], strict=False):
        out.setdefault(pd.Timestamp(ex).date(), []).append(_num(v))
    return out


def _pct(x) -> str:
    return f"{x:+.4%}" if x is not None and math.isfinite(x) else "none"


# What a plan comes to, and a refusal's KIND: the gate that refused it. At night (refetch, unit U-B1b) a refusal
# holds the name with "payout not applied: KIND", and within rounding is an outcome of its own: nothing is written
# and nothing is held (the reviewer and the planner, 2026-12-23).
APPLY, ALREADY, REFUSED = "apply", "already applied", "refused"
DATE_DISPUTE, AMOUNT_DISPUTE, WITHIN = "date dispute", "amount dispute", "within rounding"
EXTREME, R_UNEXPLAINED, ROWS_CHECK = "extreme ex-date return", "factor at R not explained", "planned rows check"
NO_SCALE = "no scale"     # fewer than SCALE_DAYS returns, or no usable scale
NOT_READ = "not read"     # a list or a bulk file not read: a retry can change it (the only kind that may add an issue)
SPLIT_NEAR = "split near ex"          # a split listed near the ex-date (the reviewer, 12-23: apart from a failed read)
BAD_REF = "ref not stored"            # a --ref that is not a stored session before the ex-date
NO_CLOSE = "no close at ex"           # no adjusted close or close at the ex-date or the session before: at night
#                                       the action waits for it (the reviewer, 12-23: apart from EXTREME)
NOT_FLAT = "factor not flat near ex"   # the payout's step at the ex-date, with another step near it (unit U-B1g)
SPLIT_UNSHOWN = "split not shown in the closes"   # a split's write the closes contradict, or cannot tell
#                                                   and the history does not carry (unit U-B1b)
SPLIT_DIFFERS = "split step not as listed"   # a split's stored step neither flat nor as listed, or as listed
#                                             near the ex-date and not at it (unit U-B1b)
# Notes a night's record carries with an applied payout.
NOT_ADJUSTED = "provider_not_adjusted"   # the provider's factor at every R tried is 1: it has not adjusted yet
UNJUDGED = "no_scale"                    # fewer than SCALE_DAYS returns, or no usable scale: no large-step test
LIST_ONLY = "list_only"                  # both: the list alone (the analyst's M3, 2026-12-23)
NO_R = "no_value_at_r"                   # neither side had an adjusted close at any R tried


@dataclass
class Plan:
    outcome: str
    kind: str | None = None          # a refusal's KIND
    v: float = 0.0                   # the listed amount (the sum of two on one date)
    c: float = 0.0                   # the stored close on the session before the ex-date
    f: float = 1.0
    step: float = 0.0
    floor: float = 0.0
    used: date | None = None         # the R whose factor the payout explains
    new_adj: np.ndarray | None = None
    changed: np.ndarray | None = None
    notes: list[str] = field(default_factory=list)


def _stored_step(adj: np.ndarray, close: np.ndarray, i: int) -> tuple[float, float] | None:
    """(1 - q, its rounding tolerance) for the factor's step into session i, q = factor(i - 1) / factor(i): a payout v
    ex session i, applied over the close c before it, gives 1 - q = v / c. None without four values."""
    vals = [adj[i - 1], close[i - 1], adj[i], close[i]] if i > 0 else []
    if len(vals) < 4 or not all(math.isfinite(x) and x > 0 for x in vals):
        return None
    q = (adj[i - 1] / close[i - 1]) / (adj[i] / close[i])
    return 1.0 - q, step_tolerance(*vals)


@dataclass
class Carried:
    """What the stored factor says of a payout ex `ex` (G5). verdict: ALREADY (a step of the payout's size at the
    ex-date, the factor flat near it), NOT_FLAT (that step, with another near it: `odd`), AMOUNT_DISPUTE (a step of
    another size, at least SAME_SIZE of the payout's), or None (no step above rounding there, or one under
    SAME_SIZE: not the payout)."""
    verdict: str | None
    at_ex: tuple[float, float] | None
    odd: tuple[date, float] | None = None


def carried(rows: pd.DataFrame, ex: date, v: float, divs: dict[date, list[float | None]],
            splits: dict[date, float] | None = None) -> Carried:
    """G5, the one test of whether the stored rows carry a payout of `v` ex `ex`: mca dividend's "already applied"
    and the nightly guard's, and the test that ends a carried hold (unit U-B1g; the planner, 12-23: one function, no
    second copy). `rows`: the name's stored rows, sorted, `date` as a date, with a stored row and a close before
    `ex`. `divs`: the listed payouts read; a step on a session with a payout listed on it is that payout's own.
    `splits`: the listed splits read, {ex-date: the split's ratio}; a step on a split's own session is the split's
    only when split_carried finds that split already applied there (the reviewer's B, 12-23: a payout within NEAR
    sessions after a split is otherwise held for ever), so an odd row beside a split still refuses.

    A step counts only above its row's rounding tolerance: stored factors move by a few 1e-5 to 2e-4 from day to day
    through rounding alone (KRE, XLRE, FXI; the reviewer, 12-23), and at the ex-date such noise, well under the
    payout's own size, is neither the payout nor another amount. The payout's step at the ex-date is believed only
    when the factor is flat on the NEAR sessions either side: no step there, of either sign, above its tolerance and
    of at least SAME_SIZE of the payout's step, that a listed payout does not explain; a listed payout explains a
    positive step on its own session only. A lone odd row reads as the payout too: one at D-1 steps by it into D,
    one at D by it into D (and back out into D+1)."""
    dates = list(rows["date"])
    i_ex = dates.index(ex)
    step = v / float(rows.at[i_ex - 1, "close"])
    adj = pd.to_numeric(rows["adj_close"], errors="coerce").to_numpy(dtype=float)
    close = pd.to_numeric(rows["close"], errors="coerce").to_numpy(dtype=float)
    at_ex = _stored_step(adj, close, i_ex)
    if at_ex is None or abs(at_ex[0]) <= at_ex[1]:
        return Carried(None, at_ex)
    if abs(at_ex[0] - step) <= at_ex[1]:
        for i in range(max(i_ex - NEAR, 1), min(i_ex + NEAR, len(dates) - 1) + 1):
            got = _stored_step(adj, close, i)
            if i == i_ex or got is None or abs(got[0]) <= got[1] or abs(got[0]) < SAME_SIZE * step:
                continue
            if dates[i] in (splits or {}) and _split_there(rows, dates[i], splits[dates[i]], divs):
                continue
            # A listed payout of its own on that session explains that step, but only one in a payout's direction:
            # a cash payout's step is 1 - q = v / c, always positive, and an odd row beside the ex-date always
            # leaves a negative one (the reviewer, 12-23, adopted by the planner: no size match).
            if dates[i] not in divs or got[0] < 0:
                return Carried(NOT_FLAT, at_ex, (dates[i], got[0]))
        return Carried(ALREADY, at_ex)
    if abs(at_ex[0]) >= SAME_SIZE * step:
        return Carried(AMOUNT_DISPUTE, at_ex)
    return Carried(None, at_ex)



@dataclass
class SplitCarried:
    """What the stored factor says of a split ex `ex` (with any payout of the same date). verdict: ALREADY (it steps
    there by the listed step), None (flat there and nowhere near: not applied yet) or SPLIT_DIFFERS. q: the stored
    step at the ex-date, want: the listed one (1 / basis.implied_ratio), near: a session within NEAR of the ex-date
    where the stored factor steps by the listed step instead, (date, its step). within: the payouts' own step, when
    a payout shares the date and its step is within the row's rounding (the planner's (h), 12-23: then the split
    alone cannot be told from the split and the payout, and the payout is within rounding as on any other night),
    as (step, tolerance)."""
    verdict: str | None
    q: float | None
    want: float | None
    near: tuple[date, float] | None = None
    within: tuple[float, float] | None = None


def split_carried(rows: pd.DataFrame, ex: date, ratio: float | None, pay: float = 0.0) -> SplitCarried:
    """Whether the stored rows carry a split ex `ex` of basis.implied_ratio `ratio`, `pay` the share of the close
    before the ex-date paid out the same date (0 with none): the split's "already applied", beside carried() and on
    its constants (the planner's (h), 12-23: one source). q = factor(i - 1) / factor(i), factor = adj_close /
    close, and the comparison is relative, |q / want - 1| = |q * ratio - 1| (the reviewer, 12-23: step_tolerance is
    written for q near 1, and a 1-for-10 reverse split's absolute difference is ten times its rounding). It is as
    listed within the row's rounding tolerance, plus SAME_SIZE of the payout's step when a payout shares the date
    (the provider's own payout arithmetic on a full history write); flat within that tolerance. Flat at the ex-date
    is not enough: the listed step on a session within NEAR of it means the split is already in the stored rows,
    on the wrong session (a late row inserted below it: the reviewer's case, 12-23), and that is SPLIT_DIFFERS.
    `rows`: the name's stored rows, sorted, `date` as a date, with a row before `ex`."""
    dates = list(rows["date"])
    i_ex = dates.index(ex)
    adj = pd.to_numeric(rows["adj_close"], errors="coerce").to_numpy(dtype=float)
    close = pd.to_numeric(rows["close"], errors="coerce").to_numpy(dtype=float)

    def step(i: int) -> tuple[float, float] | None:
        vals = [adj[i - 1], close[i - 1], adj[i], close[i]] if i > 0 else []
        if len(vals) < 4 or not all(math.isfinite(x) and x > 0 for x in vals):
            return None
        return (vals[0] / vals[1]) / (vals[2] / vals[3]), step_tolerance(*vals)

    want = 1.0 / ratio if ratio else None
    got = step(i_ex)
    if want is None or got is None:
        return SplitCarried(SPLIT_DIFFERS, got[0] if got else None, want)
    q, tol = got

    def as_listed(x: tuple[float, float]) -> bool:
        return abs(x[0] * ratio - 1.0) <= x[1] + SAME_SIZE * pay

    if as_listed(got):
        return SplitCarried(ALREADY, q, want, within=(pay, tol) if 0 < pay <= tol else None)
    if abs(q - 1.0) <= tol:
        for i in range(max(i_ex - NEAR, 1), min(i_ex + NEAR, len(dates) - 1) + 1):
            x = step(i) if i != i_ex else None
            if x is not None and as_listed(x):
                return SplitCarried(SPLIT_DIFFERS, q, want, near=(dates[i], x[0]))
        return SplitCarried(None, q, want)
    return SplitCarried(SPLIT_DIFFERS, q, want)


def _split_there(rows: pd.DataFrame, d: date, ratio: float, divs: dict[date, list[float | None]]) -> bool:
    """Whether the stored factor carries the split ex `d` of `ratio` (with any payout listed on `d`) there."""
    dates = list(rows["date"])
    i = dates.index(d)
    c = float(rows.at[i - 1, "close"]) if i > 0 else float("nan")
    if not (math.isfinite(c) and c > 0):
        return False
    xs = [x for x in divs.get(d, []) if x is not None]
    whole = basis.implied_ratio([{"ex": d, "kind": "split", "amount": ratio}]
                                + [{"ex": d, "kind": "dividend", "amount": x} for x in xs], {d: c})
    return split_carried(rows, d, whole, sum(xs) / c).verdict == ALREADY


@dataclass
class ExReturns:
    """The ex-date's return stored (r_old), after a write (r_new) and on the raw closes (r_raw), by the code's own
    formula (Panel.returns: simple, no fill), and the scale of the SCALE_DAYS stored one-day returns before it (n of
    them): the payout path's G3 and the split path's test read it, each with its own rule (the planner, 12-23)."""
    r_old: float
    r_new: float
    r_raw: float
    n: int
    med: float = float("nan")
    scale: float = float("nan")

    @property
    def judged(self) -> bool:
        return self.n >= SCALE_DAYS and math.isfinite(self.scale) and self.scale > 0

    def z(self, r: float) -> float:
        return (r - self.med) / self.scale if self.judged and math.isfinite(r) else float("nan")


def ex_returns(adj: np.ndarray, close: np.ndarray, i_ex: int, new_prev: float, new_ex: float) -> ExReturns:
    """ExReturns at session i_ex, the write leaving adjusted closes new_prev on the session before and new_ex on it."""
    old = pd.Series(adj).pct_change(fill_method=None).to_numpy()
    prior = old[:i_ex][np.isfinite(old[:i_ex])][-SCALE_DAYS:]
    x = ExReturns(old[i_ex], new_ex / new_prev - 1.0, close[i_ex] / close[i_ex - 1] - 1.0, len(prior))
    if len(prior) >= SCALE_DAYS:
        x.med, x.scale = robust_center_scale(prior)
    return x


SHOWN, CONTRADICTED, UNSURE = "shown", "contradicted", "unsure"


def split_shown(x: ExReturns) -> str:
    """What the closes say of a listed split's write (the planner and the reviewer, 12-23: a split is never written
    on the list alone). With a scale: SHOWN when the raw return is beyond Z_STEP scales and the one after the write
    is not; CONTRADICTED when the one after the write is beyond Z_STEP and more extreme than the raw; else UNSURE.
    With none (fewer than SCALE_DAYS returns, or no usable scale): CONTRADICTED when the return after the write is
    larger in size than the raw one, else UNSURE. UNSURE is written only when the provider's history carries the
    split's step (split_found); CONTRADICTED never. A return that cannot be computed is UNSURE."""
    if x.judged:
        zr, zn = x.z(x.r_raw), x.z(x.r_new)
        if abs(zr) > Z_STEP and abs(zn) <= Z_STEP:
            return SHOWN
        if abs(zn) > Z_STEP and abs(zn) > abs(zr):
            return CONTRADICTED
        return UNSURE
    if abs(x.r_new) > abs(x.r_raw):
        return CONTRADICTED
    return UNSURE

def plan(ticker: str, rows: pd.DataFrame, ex: date, on_ex: list[float], divs: dict[date, list[float | None]],
         factor_at, *, splits: pd.DataFrame | None, amount: float | None = None, ref: date | None = None,
         night: bool = False, require_r: bool = False, also: list[tuple[date, float]] | None = None,
         split_steps: dict[date, float] | None = None, out=print) -> Plan:
    """The gates and the arithmetic of mca dividend and of the nightly guard, every line printed through `out`;
    nothing is read or written here. `rows`: the name's stored rows, sorted, `date` as a date, with a stored row
    before `ex` and a close on it (the caller checks). `on_ex`: the listed amounts ex `ex`. `divs`: every listed
    payout the caller read (for a stored step of a listed payout's own and for later payouts). `factor_at(day)`: the
    provider's adjusted close at `day` (the bulk file's by hand, the re-fetched history's at night), or None; it may
    raise SourceError. `splits`: the split list, or None at night (no split gate: the reviewer's change 2).

    `night` (unit U-B1b): within rounding is its own outcome; fewer than SCALE_DAYS returns or no usable scale skip
    the large-step test, with a note; a missing value at an R moves to an earlier R; and a provider unadjusted (or
    with no value) at every R tried leaves the payout to the list and the raw drop, with a note (the reviewer's
    change 3), unless `require_r`: then that is refused as at R unexplained (a payout applied over an earlier close
    than the session before the ex-date: the planner's ordering rule).

    `also` (night only): later payouts due for the name tonight, (ex-date, amount), not yet in the stored rows. The
    provider's factor at an R before them carries them too, so the expected factor at R is the product of every
    one's 1 / f, and they are not "payouts the stored closes do not carry" (the planner and the reviewer, 12-23:
    several payouts due at once are applied oldest to newest and written once, or all refused).

    `split_steps` (night only): the listed splits, {ex-date: ratio}, for carried() (the reviewer's B, 12-23)."""
    from .data.http import SourceError

    src, src_adj = ("history", "history") if night else ("bulk file", "bulk-file")
    dates = list(rows["date"])
    i_ex = dates.index(ex)
    c = float(rows.at[i_ex - 1, "close"])
    v = float(sum(on_ex))
    each = " + ".join(f"{x:g}" for x in on_ex)
    out(f"  listed ex {ex}: {each}" + (f" = {v:g} (two payouts on one date, applied as their sum)"
                                         if len(on_ex) > 1 else ""))
    if amount is not None and abs(amount - v) > AMOUNT_TOL:
        out(f"{ticker}: refused: --amount {amount:g} is not the list's {v:g} ex {ex}; nothing was written")
        return Plan(REFUSED, AMOUNT_DISPUTE, v, c)
    if v >= c:
        out(f"{ticker}: refused: the listed {v:g} is not below the close {c:g} on {dates[i_ex - 1]}; nothing was "
            "written")
        return Plan(REFUSED, AMOUNT_DISPUTE, v, c)

    # G2: dividends only (the hand run). At night a split takes the split path, and an earlier split is in the
    # stored factor already.
    if splits is not None:
        lo = dates[max(i_ex - SPLIT_WINDOW, 0)]
        near_splits = [(pd.Timestamp(d).date(), x) for d, x in
                       zip(splits.index, splits["split"] if "split" in splits.columns else [None] * len(splits),
                           strict=False) if pd.Timestamp(d).date() >= lo]
        if near_splits:
            out(f"{ticker}: refused: the split list names " + ", ".join(f"{d} ({x})" for d, x in near_splits)
                + f" from {lo} ({SPLIT_WINDOW} sessions before {ex}) on; splits are out of scope here; nothing was "
                "written")
            return Plan(REFUSED, SPLIT_NEAR, v, c)

    f = 1.0 - v / c
    step = v / c
    adj = pd.to_numeric(rows["adj_close"], errors="coerce").to_numpy(dtype=float)
    close = pd.to_numeric(rows["close"], errors="coerce").to_numpy(dtype=float)
    p = Plan(REFUSED, None, v, c, f, step)

    def refused(kind: str) -> Plan:
        p.outcome, p.kind = REFUSED, kind
        return p

    def stored_step(i: int) -> tuple[float, float] | None:
        return _stored_step(adj, close, i)

    def same_size(x: float) -> bool:
        return abs(x - step) <= SAME_SIZE * step

    # G5: already applied (carried(), the one test), a date dispute or an amount dispute (nothing is kept but the
    # stored factor).
    g = carried(rows, ex, v, divs, split_steps)
    at_ex = g.at_ex
    if g.verdict == NOT_FLAT:
        there = ("with a payout listed there but against a payout's direction" if g.odd[0] in divs
                 else "with no payout listed there")
        out(f"{ticker}: refused: the stored factor steps by {at_ex[0]:.6f} at {ex}, the size of the listed {v:g} "
            f"({step:.6f}), but it is not flat near it: it steps by {g.odd[1]:.6f} at {g.odd[0]}, {there}, so the "
            "step at the ex-date may be an odd row; nothing was written")
        return refused(NOT_FLAT)
    if g.verdict == ALREADY:
        out(f"{ticker}: already applied: the stored factor steps by {at_ex[0]:.6f} at {ex} (the listed {v:g} "
            f"over {c:g} is {step:.6f}); nothing to do, nothing was written")
        p.outcome = ALREADY
        return p
    if g.verdict == AMOUNT_DISPUTE:
        out(f"{ticker}: refused: an amount dispute: the stored factor steps by {at_ex[0]:.6f} at {ex}, an amount "
            f"of about {at_ex[0] * c:.5g}, against the listed {v:g} ({step:.6f}); nothing was written")
        return refused(AMOUNT_DISPUTE)
    for i in range(max(i_ex - NEAR, 1), min(i_ex + NEAR, len(dates) - 1) + 1):
        got = stored_step(i)
        if i == i_ex or got is None or abs(got[0]) <= got[1] or not same_size(got[0]):
            continue
        if dates[i] in divs:
            continue                       # a listed payout of its own on that session explains that step
        out(f"{ticker}: refused: a date dispute: the stored factor steps by {got[0]:.6f} at {dates[i]}, the size "
            f"of the listed {v:g} ex {ex} ({step:.6f}), with no payout listed on {dates[i]}; nothing was written")
        return refused(DATE_DISPUTE)

    # Too small to tell from rounding. The floor is never below twice the tolerance at e: a step that small is not
    # read as "already applied" above, and a real step can measure up to one tolerance low, so a payout already in
    # adjusted closes kept to 2 or 3 decimals would otherwise be written a second time (the reviewer, 12-23).
    floor = max(basis.step_tolerance(c * f, c), 2 * at_ex[1] if at_ex is not None else 0.0)
    p.floor = floor
    if step <= floor:
        if night:
            out(f"{ticker}: within rounding: the step {step:.2e} is within rounding ({floor:.2e}), so it cannot be "
                "told whether the stored closes carry it; not held, nothing was written")
            p.outcome = WITHIN
            return p
        out(f"{ticker}: refused: the step {step:.2e} is within rounding ({floor:.2e}), so it cannot be told whether "
            "the stored closes carry it; nothing was written")
        return refused(WITHIN)

    # G3: the ex-date's return, by the code's own formula (Panel.returns: simple, no fill), against its scale.
    new_adj = adj.copy()
    before = np.arange(len(adj)) < i_ex
    has = np.isfinite(adj) & (adj > 0)
    new_adj[before & has] = adj[before & has] * f
    old = pd.Series(adj).pct_change(fill_method=None).to_numpy()
    xr = ex_returns(adj, close, i_ex, new_adj[i_ex - 1], new_adj[i_ex])
    r_old, r_new, r_raw = xr.r_old, xr.r_new, xr.r_raw
    judged = True
    if xr.n < SCALE_DAYS:
        if not night:
            out(f"{ticker}: refused: {xr.n} stored one-day returns before {ex}, fewer than {SCALE_DAYS}, so the "
                "ex-date's return cannot be judged; nothing was written")
            return refused(NO_SCALE)
        out(f"  {xr.n} stored one-day returns before {ex}, fewer than {SCALE_DAYS}: no large-step test")
        judged = False
    else:
        med, scale = xr.med, xr.scale
        if not (math.isfinite(scale) and scale > 0):
            if not night:
                out(f"{ticker}: refused: the {SCALE_DAYS} stored one-day returns before {ex} give no usable scale "
                    f"({scale:.3g}), so the ex-date's return cannot be judged; nothing was written")
                return refused(NO_SCALE)
            out(f"  the {SCALE_DAYS} stored one-day returns before {ex} give no usable scale ({scale:.3g}): no "
                "large-step test")
            judged = False
    if judged:
        z = xr.z
        out(f"  c {c:g} on {dates[i_ex - 1]}; f {f:.6f}; step {step:.4%}, {step / scale:.1f} scales (scale "
            f"{scale:.3e}, median {med:.2e}, {SCALE_DAYS} returns before {ex})")
        out(f"  ex-date return: stored {_pct(r_old)} (z {z(r_old):+.2f}); raw {_pct(r_raw)} (z {z(r_raw):+.2f}); "
            f"with the payout {_pct(r_new)} (z {z(r_new):+.2f})")
    else:
        p.notes.append(UNJUDGED)
        out(f"  c {c:g} on {dates[i_ex - 1]}; f {f:.6f}; step {step:.4%}; ex-date return: stored {_pct(r_old)}, raw "
            f"{_pct(r_raw)}, with the payout {_pct(r_new)}")
    if not (math.isfinite(r_new) and math.isfinite(r_raw)):
        out(f"{ticker}: refused: no adjusted close or close at {ex} or the session before; nothing was written")
        return refused(NO_CLOSE)
    if judged and step / scale >= LARGE and abs(z(r_new)) > Z_STEP and abs(z(r_new)) > abs(z(r_raw)):
        out(f"{ticker}: refused: with the payout the ex-date's return is {z(r_new):+.2f} scales from the median, "
            f"beyond {Z_STEP:g} and more extreme than the raw {z(r_raw):+.2f}: the raw closes do not show a drop "
            f"of this size on {ex}; nothing was written")
        return refused(EXTREME)
    # G4: the payout explains the provider's present factor at an R before the ex-date (earlier R in a hole).
    if ref is not None and (ref not in dates or ref >= ex):
        out(f"::error::dividend refused: --ref {ref} is not a stored session before {ex}; nothing was written")
        return refused(BAD_REF)
    i_r = dates.index(ref) if ref is not None else max(i_ex - REF_BACK, 0)
    # Each later payout due tonight is after the ex-date, so after every R tried: its 1 / f is in the target.
    later = {d: x for d, x in (also or []) if d > ex and d in dates and _num(rows.at[dates.index(d) - 1, "close"])}
    target = basis.implied_ratio([{"kind": "dividend", "amount": v, "ex": ex}]
                                 + [{"kind": "dividend", "amount": x, "ex": d} for d, x in later.items()],
                                 {ex: c, **{d: _num(rows.at[dates.index(d) - 1, "close"]) for d in later}})
    used, valued = None, 0
    for i in range(i_r, max(i_r - HOLE_TRIES, 0) - 1, -1):
        r_day = dates[i]
        others = [(d, x) for d, xs in divs.items() for x in xs
                  if r_day < d <= dates[-1] and d != ex and d not in later]
        missing = []
        for d, x in others:
            if d not in dates or x is None:
                missing.append(f"{d} ({x if x is not None else 'no amount'})")
                continue
            j = dates.index(d)
            cj, got = _num(rows.at[j - 1, "close"]) if j > 0 else None, stored_step(j)
            if cj is None or got is None or abs(got[0] - x / cj) > max(SAME_SIZE * x / cj, got[1]):
                missing.append(f"{d} ({x:g})")
        if missing:
            out(f"{ticker}: refused: the list also names, after R {r_day}, payouts the stored closes do not carry: "
                + ", ".join(missing) + "; apply those first; nothing was written")
            return refused(R_UNEXPLAINED)
        try:
            b = factor_at(r_day)
        except SourceError as e:
            out(f"{ticker}: refused: the bulk file for R {r_day} was not read ({e}); nothing was written")
            return refused(NOT_READ)
        a = _num(adj[i])
        if a is None or b is None:
            if night:
                out(f"  R {r_day}: no {'stored' if a is None else src} adjusted close")
                continue
            out(f"{ticker}: refused: no {'stored' if a is None else src_adj} adjusted close at R {r_day}; nothing "
                "was written")
            return refused(NOT_READ)
        valued += 1
        ratio, tol = a / b, basis.step_tolerance(a, b)
        whose = "the payout's 1 / f" if not later else f"the {1 + len(later)} payouts' 1 / f"
        line = (f"  R {r_day}: stored {a:.10g}, {src} {b:.10g}, ratio {ratio:.6f}, {whose} "
                f"{target:.6f}, tolerance {tol:.1e}")
        if abs(ratio / target - 1.0) <= tol:
            out(line + ": explained")
            used = r_day
            break
        if abs(ratio - 1.0) <= tol:
            out(line + ": the provider is unadjusted here (a hole before the ex-date), or both sides already carry "
                "the payout")
            continue
        out(line + f": not explained; {ticker}: refused: the payout does not explain the provider's factor at R; "
            "nothing was written")
        return refused(R_UNEXPLAINED)
    if used is None:
        if not night or require_r:
            out(f"{ticker}: refused: the provider is unadjusted at every R tried ({1 + HOLE_TRIES}); nothing was "
                "written")
            return refused(R_UNEXPLAINED)
        note = NOT_ADJUSTED if valued else NO_R
        p.notes.append(LIST_ONLY if UNJUDGED in p.notes else note)
        out(f"  the {src} is unadjusted (or has no value) at every R tried ({1 + HOLE_TRIES}): the payout is applied "
            "from the list" + (" alone" if UNJUDGED in p.notes else " and the raw drop"))
    p.used = used

    # The plan: every stored row before the ex-date, back to the first row stored.
    changed = before & has
    no_adj = int((before & ~has).sum())
    n = int(changed.sum())
    left = int((before & has & (np.abs(new_adj - adj) <= SAME * np.abs(adj))).sum()) if f != 1.0 else n
    out(f"  rows: {n} adjusted closes before {ex} change, {dates[0]} to {dates[i_ex - 1]}; {left} before {ex} left "
        f"unchanged; {no_adj} with no adjusted close, left as they are")
    moved, off_at_ex = moved_days(dates, i_ex, old, r_new, new_adj)
    out("  check of the planned rows: other one-day returns changed: "
        + (", ".join(map(str, moved)) if moved else "none"))
    if moved or off_at_ex or left:
        out(f"{ticker}: refused: the planned rows change more than the ex-date's return; nothing was written")
        return refused(ROWS_CHECK)
    p.outcome, p.new_adj, p.changed = APPLY, new_adj, changed
    return p


def moved_days(dates: list[date], i_ex: int, old: np.ndarray, r_new: float, series: np.ndarray
               ) -> tuple[list[date], bool]:
    """The days other than the ex-date whose one-day return differs from the stored one (`old`), and whether the
    ex-date's differs from the planned one. Checked on the planned rows before anything is written (this
    prevents), and on the rows read back after the write (that can only report)."""
    r = pd.Series(series).pct_change(fill_method=None).to_numpy()
    moved = [dates[k] for k in range(1, len(dates)) if k != i_ex and not (
        (np.isnan(r[k]) and np.isnan(old[k])) or abs(r[k] - old[k]) <= AFTER_TOL)]
    return moved, not abs(r[i_ex] - r_new) <= AFTER_TOL


def stored_rows(store, ticker: str) -> pd.DataFrame:
    """The name's stored rows, sorted, `date` as a date."""
    rows = store.price_rows([ticker], "1900-01-01", "2100-12-31").copy()
    rows["date"] = pd.to_datetime(rows["date"]).dt.date
    return rows.sort_values("date").reset_index(drop=True)


def run(s, store, ticker: str, ex: date, amount: float | None = None, ref: date | None = None,
        source: str = "", write: bool = False, out=print) -> int:
    """mca dividend: see the module's docstring."""
    from .data import eodhd
    from .data.http import SourceError

    meta = store.instruments(industry=True)
    if ticker not in meta.index or jobs.exchange(ticker) != "US":
        out(f"::error::dividend refused: {ticker} is not a stored US instrument; nothing was asked")
        return 1
    if write and (amount is None or not source.strip()):
        out("::error::dividend refused: --write needs --amount (the amount the reviewer read) and --source (the "
            "basischeck --lists run the reviewer read); nothing was asked")
        return 1
    if source.strip() and len(source.split()) != 1:
        # Manual tasks passes its arguments unquoted ($ARGS), so a source with a space cannot reach the command.
        out(f"::error::dividend refused: --source must be one word, e.g. basischeck-51234854091, not {source!r}; "
            "nothing was asked")
        return 1
    rows = stored_rows(store, ticker)
    dates = list(rows["date"])
    if ex not in dates or dates.index(ex) == 0:
        out(f"::error::dividend refused: {ticker} has no stored row at the ex-date {ex}, or none before it; "
            "nothing was asked")
        return 1
    i_ex = dates.index(ex)
    c = _num(rows.at[i_ex - 1, "close"])
    if c is None:
        out(f"::error::dividend refused: {ticker} has no stored close on {dates[i_ex - 1]}, the session before "
            f"{ex}; nothing was asked")
        return 1
    out(f"{ticker}, ex-date {ex}: EODHD calls: 2 (the dividend and split lists from {ex - timedelta(days=LIST_DAYS)})"
        f" and 1 to {1 + HOLE_TRIES} bulk-file reads at R; source: {source.strip() or 'none given'}")

    # G1: the provider's list names the ex-date and the amount.
    sym, start = jobs.symbol(ticker), ex - timedelta(days=LIST_DAYS)
    try:
        divs = listed_dividends(eodhd.dividends(sym, s.eodhd_key, start))
        splits = eodhd.splits(sym, s.eodhd_key, start)
    except SourceError as e:
        out(f"{ticker}: refused: the provider's lists were not read ({e}); nothing was written")
        return 1
    on_ex = divs.get(ex, [])
    if not on_ex or any(v is None for v in on_ex):
        out(f"{ticker}: refused: the provider's dividend list gives "
            + ("no dividend" if not on_ex else "a dividend with no amount") + f" ex {ex}; nothing was written")
        return 1

    def bulk_at(r_day: date) -> float | None:
        bulk = eodhd.bulk_last_day(s.eodhd_key, r_day)
        bulk = bulk[~bulk.index.duplicated(keep="first")]
        if not bulk.empty and "date" in bulk.columns:
            bulk = bulk[pd.to_datetime(bulk["date"]).dt.date == r_day]     # a row of another day is not R's
        return _num(bulk.at[ticker, "adj_close"]) if ticker in bulk.index and "adj_close" in bulk.columns else None

    p = plan(ticker, rows, ex, on_ex, divs, bulk_at, splits=splits, amount=amount, ref=ref, out=out)
    if p.outcome == ALREADY:
        return 0
    if p.outcome != APPLY:
        return 1
    new_adj, changed, used, v = p.new_adj, p.changed, p.used, p.v
    adj = pd.to_numeric(rows["adj_close"], errors="coerce").to_numpy(dtype=float)
    last = len(dates) - 1

    def multi(x):
        r20 = x[last] / x[last - 20] - 1.0 if last >= 20 else float("nan")
        ma = np.nanmean(x[max(last - 199, 0): last + 1])
        return r20, x[last] / ma - 1.0

    (o20, oma), (n20, nma) = multi(adj), multi(new_adj)
    out(f"  at {dates[last]}, for information: 20-day return {_pct(o20)} to {_pct(n20)}; distance from the 200-day "
        f"average {_pct(oma)} to {_pct(nma)}")
    saved = [d for d in store.saved_days() if d >= ex]
    out(f"  saved pack days from {ex} on, whose one-day return ({ex}) or multi-day figures span the change: "
        + (f"{len(saved)} ({saved[0]} to {saved[-1]})" if saved else "none") + "; no pack is rewritten")
    cmd = (f"mca dividend {ticker} --ex {ex} --amount {v:.10g} --ref {used} --source "
           f"{source.strip() or 'basischeck-RUNID'} --write")
    if not write:
        out(f"dry run: nothing was written; the write would be: {cmd}")
        return 0

    n = int(changed.sum())
    write_rows(store, rows, new_adj, changed)
    after = stored_rows(store, ticker)
    got = pd.to_numeric(after["adj_close"], errors="coerce").to_numpy(dtype=float)
    r_after = pd.Series(got).pct_change(fill_method=None).to_numpy()
    old = pd.Series(adj).pct_change(fill_method=None).to_numpy()
    r_new = new_adj[i_ex] / new_adj[i_ex - 1] - 1.0
    moved, off_at_ex = moved_days(dates, i_ex, old, r_new, got)
    before = np.arange(len(adj)) < i_ex
    has = np.isfinite(adj) & (adj > 0)
    unscaled = int((before & has & ~np.isclose(got, adj * p.f, rtol=AFTER_TOL, atol=0.0)).sum())
    out(f"written: {n} adjusted closes of {ticker} in prices_daily, nothing else; source: {source.strip()}")
    out(f"  check after the write: ex-date return {_pct(r_after[i_ex])}; other one-day returns changed: "
        + (", ".join(map(str, moved)) if moved else "none") + f"; rows before {ex} not scaled: {unscaled}")
    if moved or off_at_ex or unscaled:
        out(f"::error::dividend: the check after the write failed for {ticker}; a person must look")
        return 1
    return 0


def write_rows(store, rows: pd.DataFrame, new_adj: np.ndarray, changed: np.ndarray) -> None:
    """The planned adjusted closes, every other column as stored. One upsert_prices call: one statement and one
    commit. A history scaled in parts would show the step at the ex-date with a false return in the middle, and
    the next run would read the step and say "already applied"."""
    new = rows.loc[changed, PRICE_COLS].copy()
    new["adj_close"] = new_adj[changed]
    new["date"] = pd.to_datetime(new["date"])
    store.upsert_prices(new)
