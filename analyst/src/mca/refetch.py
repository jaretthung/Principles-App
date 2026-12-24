"""The listed re-fetch guard (unit U-B1b; the planner and the reviewer, 2026-12-23).

Until U-B1 a name on the night's split or dividend list had its whole history re-fetched and written over its
stored rows with no check. Near a recent ex-date the provider's adjusted history has held a step on the wrong
session (UUP's at 12-17) or not at all on the one or two sessions before it (TIP, XLE, SOXX, IYT: a hole), so the
next listed payout would have written that error over stored rows that were right.

Now the provider's adjusted series is never written for a payout. Each action due tonight (tonight's list, and the
actions carried from the latest saved pack) is settled on the stored rows, oldest ex-date first:

- a payout by mca dividend's own gates and arithmetic (dividend.plan, night mode): applied, already applied,
  within rounding (nothing written, nothing held), held (a refusal), or pending (its ex-date's row, or the close
  on the session before, is not stored yet). The history the run fetched is read only for the factor at R and as
  a cross-check;
- a split: first the stored factor at its ex-date (split_state, dividend.split_carried): already stepping by the
  split, nothing is written; neither that nor flat, or flat with the listed step on a session near it, it is held,
  for mca rebase by hand. Flat: a split is never written on the list alone (the planner and the reviewer, 12-23).
  The ex-date's return as the write would leave it is read beside the raw one (dividend.split_shown): the closes
  show it, it is written; they contradict it, it is held; they cannot tell, it is written only when the provider's
  history carries the split's own step (split_found), else held. Written: the full re-fetch when the history
  carries the step and steps nowhere a list does not name; otherwise the split's factor goes onto the kept rows. A
  split is never applied twice. A held split is judged again each night from the name's own split list (_relist).

Every action of one ex-date is settled, held, waited for and carried together, as a group.

A hold has no issue, so the day saves complete; it is carried night after night, its nights counted, until the
stored factor carries the step (mca dividend by hand). A pending action is tried again each night. Both are keyed
by ticker and ex-date. The record is the pack's completeness.basis, written only when it has an entry. The 16
board-only industry funds are never in the pack: their holds and pending actions live in the fund re-fetch
record (store.save_fund_refetch), and their retries read the day lists again.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, timedelta

import numpy as np
import pandas as pd

from . import basis, clock, dividend
from .stats.quality import CONFIRM_PREFIX, PAYOUT_PREFIX, PAYOUT_PREFIXES, PRICE_PREFIX
from .stats.robust import robust_center_scale
from .store import PRICE_COLS

RESTATED = 1e-9                          # jobs.RESTATED: raw closes this close are the same close
NO_AMOUNT = "no amount listed"           # a held KIND of the night's own (the planner's Q6)
SPLIT_DIFFERS = dividend.SPLIT_DIFFERS   # a split's stored step neither flat nor as listed (dividend.split_carried)
SPLIT_UNSHOWN = dividend.SPLIT_UNSHOWN   # a split's write the closes do not show (dividend.split_shown)
SPLIT_HOLDS = (SPLIT_DIFFERS, SPLIT_UNSHOWN)   # judged again each night from the name's own split list
ABSENT_NIGHTS = 2                        # a held split's listing gone this many nights running ends the hold
LIST_ONLY_KIND = "list only"             # "payout not confirmed: list only"
LIST_ONLY_CAP = 0.03                     # a list-only payout above this step is held, not applied (M3)
CARRY_SESSIONS = 5                       # holds and pending actions come from the latest saved pack this far back
RETRY_SESSIONS = 10                      # a stale industry fund is retried while its span is at most this many sessions
DIFFERS_NO_LIST = "history differs, no listed action"    # a stale fund's reason when no list explains it (D4)
# Why an action waits (pending): tried again each night.
# U-B2's bound on a corrected raw close (the planner and the reviewer, 12-23, 16:42Z): within it when the provider's
# close is at most min(PRICE_BOUND, PRICE_SCALE_SHARE x the name's robust scale of one-day returns) from the stored
# one, relatively, or at most PRICE_CENT. The scale is the one the checks score with (robust.score): the last
# PRICE_SCALE_DAYS returns, from PRICE_SCALE_MIN on; with fewer, or no usable scale, PRICE_BOUND alone.
PRICE_BOUND = 1e-3
PRICE_SCALE_SHARE = 0.2
PRICE_CENT = 0.01
PRICE_SCALE_DAYS = 252    # robust.score's z_lookback
PRICE_SCALE_MIN = 60      # robust.score's min_z_history
SHORT_STRETCH = 2         # a stretch between two listed splits this short gives compare() no line (its own median)
# U-B2b's file fault (the planner, 12-23, 16:40Z): a night whose re-fetched histories have more than
# PRICE_FAULT_NAMES names over the bound, or at least PRICE_FAULT_FEW names over it that are more than half of the
# names compared, is a fault in the provider's file: no price correction and no full history write that night.
# Both numbers are judgement, not fitted. A correction within the bound is never a fault, however many there are.
PRICE_FAULT_NAMES = 10    # judgement, not fitted
PRICE_FAULT_FEW = 3       # judgement, not fitted
FAULT_NAMES_SHOWN = 20    # a fault night's warning names at most this many, then gives the count
# A name's correction entries in the log and the saved pack (the reviewer and the planner, 18:33Z): the most recent
# PRICE_ENTRIES_SHOWN plus a total, so a provider that re-scaled a name's old closes gives one short entry, not one
# per date. An entry over the bound at D-1 or D, or with a payout settled on it, is always kept: the next night's
# re-fetch list and a later command by hand read those. price_counts and the fault test count every row.
PRICE_ENTRIES_SHOWN = 20
# A name whose close on D-1 or D the history revises by more than the bound is held that night only (the planner,
# 17:39Z and 17:42Z): fixed words, no hold's start or night count, since it is not carried.
PRICE_HELD_KIND = "price correction over the bound"
PRICE_REASON = f"{PRICE_PREFIX}: {PRICE_HELD_KIND}"
WAIT_EX = "no close on the ex-date"
WAIT_BEFORE = "no close on the session before the ex-date"
WAIT_FETCH = "history not re-fetched"
# Outcomes.
WRITTEN, ALREADY, WITHIN, HELD, PENDING, FULL, NOTHING, WITHDRAWN = (
    "written", "already applied", "within rounding", "held", "pending", "full", "nothing to scale", "listing withdrawn")


def reason(kind: str, since: date | str, nights: int, why: str | None = None) -> str:
    """The held-back reason: fixed words, the KIND, and how long the hold has lasted (the reviewer's change 4). A
    name in the pack takes fixed words only (Book.reasons passes no `why`): the reason reaches the model, and a
    split hold's `why` holds the name's returns and steps, so it stays in completeness.basis and the nightly log,
    where a person choosing the repair reads it (U-B1c, the planner and the reviewer, 12-23). `why` is for a
    board-only fund's stored record only (jobs), which is not in the pack and reaches no request."""
    prefix = CONFIRM_PREFIX if kind == LIST_ONLY_KIND else PAYOUT_PREFIX
    what = f"{kind} ({why})" if why and kind in SPLIT_HOLDS else kind
    return f"{prefix}: {what}; held since {since}, night {nights}"


def waiting_reason(why: str, since: date | str, nights: int) -> str:
    """The held-back reason of a name whose payout, ex on or before tonight, waits (the planner's D2, 12-23: a
    return that spans an unapplied payout is the UUP fault; a visible hold is the lesser harm)."""
    return f"{PAYOUT_PREFIX}: waiting, {why}; since {since}, night {nights}"


def is_payout_reason(why) -> bool:
    return isinstance(why, str) and why.startswith(PAYOUT_PREFIXES)


def nights(since: date | str, day: date) -> int:
    """Trading sessions from `since` to `day`, both counted: night 1 is the night the hold began. Counted on the
    calendar, so a day with no saved pack between them still counts."""
    x, n = date.fromisoformat(str(since)), 0
    while x <= day:
        n += bool(clock.is_trading_day(x))
        x += timedelta(days=1)
    return max(n, 1)


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def _frame(rows: pd.DataFrame, upto: date) -> pd.DataFrame:
    """adj_close and close by date (a date), rows dated up to `upto`, one per date."""
    d = rows.copy()
    d["date"] = pd.to_datetime(d["date"]).dt.date
    d = d[d["date"] <= upto].drop_duplicates("date", keep="last").set_index("date").sort_index()
    return d[["adj_close", "close"]].apply(pd.to_numeric, errors="coerce")


def _raw_line(s: pd.DataFrame, h: pd.DataFrame, splits) -> tuple[list[date], pd.Series, pd.Series]:
    """The dates both frames (_frame) have a usable price on, the history's raw close over the stored one on each,
    and that ratio's median over its stretch between listed `splits` (1 where the raw closes agree)."""
    both = [d for d in s.index.intersection(h.index)
            if all(_num(x) is not None for x in (s.at[d, "adj_close"], s.at[d, "close"], h.at[d, "adj_close"],
                                                  h.at[d, "close"]))]
    raw = pd.Series([h.at[d, "close"] / s.at[d, "close"] for d in both], index=both, dtype=float)
    stretch = pd.Series([sum(1 for x in splits if x <= d) for d in both], index=both)
    return both, raw, raw.groupby(stretch).transform("median")


def factor_steps(stored: pd.DataFrame, history: pd.DataFrame, upto: date, splits: set[date] | frozenset = frozenset()
                 ) -> tuple[list[date], list[tuple]]:
    """The steps of q = history factor / stored factor (factor = adj_close / close) across the dates both have, up
    to `upto`: [(i, date, ratio, tolerance)] where q moves from the previous common date to this one by more than
    both rows' rounding allows. q is flat where the two agree on every payout and split, and steps where one
    carries an action the other lacks, at that action's date (a hole steps twice, once each way).

    A date whose raw close is out of line is a price correction (U-B2's, under its bound), not a basis step, and is
    left out (the reviewer's C, 2026-12-23): the history's raw close over the stored one is flat between listed
    `splits` (1, or a split's ratio where the provider's raw closes carry it), and a date off its stretch's median
    by more than the two closes' rounding is out of line."""
    s, h = _frame(stored, upto), _frame(history, upto)
    both, raw, med = _raw_line(s, h, splits)
    tol = pd.Series([max(RESTATED, basis.step_tolerance(h.at[d, "close"], s.at[d, "close"])) for d in both],
                    index=both, dtype=float)
    both = [d for d in both if abs(raw[d] / med[d] - 1.0) <= tol[d]]
    out = []
    for i in range(1, len(both)):
        a, b = both[i - 1], both[i]
        q0 = (h.at[a, "adj_close"] / h.at[a, "close"]) / (s.at[a, "adj_close"] / s.at[a, "close"])
        q1 = (h.at[b, "adj_close"] / h.at[b, "close"]) / (s.at[b, "adj_close"] / s.at[b, "close"])
        tol = (dividend.step_tolerance(s.at[a, "adj_close"], s.at[a, "close"], s.at[b, "adj_close"], s.at[b, "close"])
               + dividend.step_tolerance(h.at[a, "adj_close"], h.at[a, "close"], h.at[b, "adj_close"],
                                         h.at[b, "close"]))
        if abs(q1 / q0 - 1.0) > tol:
            out.append((i, b, q1 / q0, tol))
    return both, out


def unexplained(stored: pd.DataFrame, history: pd.DataFrame, upto: date, listed: set[date],
                splits: set[date] | frozenset = frozenset()) -> list[dict]:
    """The steps of q at dates no list names, each as a record entry: a pair of opposite steps NEAR sessions or
    fewer apart is a "hole" (the provider unadjusted on the sessions between); a single step within NEAR sessions
    of a listed date is a "moved step"; any other is "factor differs" (an older payout one side lacks, as for ADI
    and JNJ)."""
    both, steps = factor_steps(stored, history, upto, splits)
    steps = [x for x in steps if x[1] not in listed]
    near_listed = {both.index(d) for d in listed if d in both}
    out, k = [], 0
    while k < len(steps):
        i, d, r, tol = steps[k]
        nxt = steps[k + 1] if k + 1 < len(steps) else None
        if nxt is not None and nxt[0] - i <= dividend.NEAR and abs(r * nxt[2] - 1.0) <= tol + nxt[3]:
            out.append({"kind": "hole", "from": str(d), "to": str(both[nxt[0] - 1]), "rows": nxt[0] - i,
                        "ratio": round(r, 6)})
            k += 2
            continue
        moved = any(abs(i - j) <= dividend.NEAR for j in near_listed)
        out.append({"kind": "moved step" if moved else "factor differs", "date": str(d), "rows": i,
                    "ratio": round(r, 6)})
        k += 1
    return out


LATE_PAYOUT = "late payout"      # a "factor differs" step the name's own dividend list names (U-B2c)


def late_payouts(s, t: str, stored: pd.DataFrame, history: pd.DataFrame, upto: date, steps: list[dict],
                 splits: set[date] | frozenset, log_fn) -> list[dict]:
    """U-B2c (the planner, 23:01Z): `steps` (unexplained's entries) with each "factor differs" step the name's own
    dividend list names, which the stored factor lacks, as kind LATE_PAYOUT with its amount: the list names a
    payout ex that session (a list date on a day with no session counts for the next session), and the step's
    ratio is 1 / (1 - amount / the stored close of the session before, whether or not the history agrees with
    that close), within the step's tolerance. Recorded, not repaired (U-C applies it); nothing is written or held
    differently. The list is read once, only for a name with such a step; a read that fails, or a reply that is
    not the usual rows, leaves every step as it is: a label on a record never stops the night's save (the
    reviewer, 2026-12-24)."""
    from .data import eodhd
    from .jobs import symbol

    odd = [date.fromisoformat(x["date"]) for x in steps if x.get("kind") == "factor differs"]
    if not odd:
        return steps
    try:
        listed = dividend.listed_dividends(eodhd.dividends(symbol(t), s.eodhd_key,
                                                           min(odd) - timedelta(days=dividend.LIST_DAYS)))
        return _label_late(stored, history, upto, steps, splits, listed)
    except Exception as e:  # noqa: BLE001 - a malformed reply raises more than SourceError; only a label is lost
        log_fn(f"  {t}: its own dividend list was not read ({type(e).__name__}: {e}); a step of its factor no list "
               "names stays as it is")
        return steps


def _label_late(stored: pd.DataFrame, history: pd.DataFrame, upto: date, steps: list[dict],
                splits: set[date] | frozenset, listed: dict[date, list]) -> list[dict]:
    """late_payouts' labelling, given the name's own list; `steps` itself is never changed. Called only inside
    late_payouts' try: a reply that reads but holds an odd value (a null date, say) is refused there too."""
    both, found = factor_steps(stored, history, upto, splits)
    at = {d: (r, tol) for _, d, r, tol in found}
    paid: dict[date, float] = {}
    for d, vs in listed.items():
        day = d if clock.is_trading_day(d) else next((x for x in both if x > d), None)
        if day is not None and all(v is not None for v in vs):
            paid[day] = paid.get(day, 0.0) + sum(vs)
    closes = _frame(stored, upto)["close"]
    closes = closes[[_num(x) is not None for x in closes]]
    out = []
    for x in steps:
        d = date.fromisoformat(x["date"]) if x.get("kind") == "factor differs" else None
        before = closes[closes.index < d] if d in paid and d in at else closes[:0]
        if len(before):
            r, tol = at[d]
            c, v = float(before.iloc[-1]), paid[d]
            if 0 < v < c and abs(r * (1.0 - v / c) - 1.0) <= tol:
                x = dict(x, kind=LATE_PAYOUT, amount=round(v, 6))
        out.append(x)
    return out


def split_found(stored: pd.DataFrame, history: pd.DataFrame, ex: date, ratio: float) -> bool:
    """Whether the history carries the split's own step at `ex`: the history's adjusted close over the stored one
    moves by the split's ratio from the last date both have before `ex` to the first on or after it (adjusted
    closes, so it holds whether or not the provider's raw closes are split-adjusted)."""
    s, h = _frame(stored, date.max), _frame(history, date.max)
    both = [d for d in s.index.intersection(h.index) if _num(s.at[d, "adj_close"]) and _num(h.at[d, "adj_close"])]
    before = [d for d in both if d < ex]
    after = [d for d in both if d >= ex]
    if not before or not after:
        return False
    a, b = before[-1], after[0]
    q = (h.at[b, "adj_close"] / s.at[b, "adj_close"]) / (h.at[a, "adj_close"] / s.at[a, "adj_close"])
    tol = 2 * (basis.step_tolerance(h.at[a, "adj_close"], s.at[a, "adj_close"])
               + basis.step_tolerance(h.at[b, "adj_close"], s.at[b, "adj_close"]))
    return abs(q / ratio - 1.0) <= tol


def covers(stored: pd.DataFrame, history: pd.DataFrame, ex: date) -> bool:
    """Whether the history has a usable adjusted close for every stored date before `ex`: written in full, it would
    leave a stored row it lacks on the old basis (the reviewer's 1, 13:21Z: unexplained and split_found compare
    common dates only)."""
    s, h = _frame(stored, ex - timedelta(days=1)), _frame(history, ex - timedelta(days=1))
    got = h["adj_close"].reindex(s.index)
    return bool(len(s)) and bool((got.notna() & (got > 0)).all())


def missing_rows(stored: pd.DataFrame, history: pd.DataFrame, before: date) -> int:
    """History rows dated before `before` the store does not have (not inserted: the planner's Q2)."""
    s = set(pd.to_datetime(stored["date"]).dt.date)
    h = {d for d in pd.to_datetime(history["date"]).dt.date if d < before}
    return len(h - s)


def price_bound(stored: pd.DataFrame, upto: date) -> float:
    """The relative bound on a corrected raw close: min(PRICE_BOUND, PRICE_SCALE_SHARE x the robust scale of the
    name's stored one-day returns dated up to `upto`, the last PRICE_SCALE_DAYS of them), the scale the checks
    score with (robust.score). With fewer than PRICE_SCALE_MIN returns, or no usable scale (a series that never
    moves): PRICE_BOUND alone. One cent is allowed on top of it (within_bound). The one place the bound is set."""
    r = _frame(stored, upto)["adj_close"].pct_change(fill_method=None).to_numpy(dtype=float)
    r = r[np.isfinite(r)][-PRICE_SCALE_DAYS:]
    if len(r) < PRICE_SCALE_MIN:
        return PRICE_BOUND
    sc = robust_center_scale(r)[1]
    return min(PRICE_BOUND, PRICE_SCALE_SHARE * sc) if math.isfinite(sc) and sc > 0 else PRICE_BOUND


def within_bound(stored_close: float, provider_close: float, bound: float) -> bool:
    """Whether a corrected raw close is within the bound: at most `bound` of the stored close away, or one cent
    (PRICE_CENT; 1e-9 of float residue allowed, so 155.51 against 155.50 is one cent)."""
    return abs(provider_close - stored_close) <= max(bound * abs(stored_close), PRICE_CENT) + 1e-9


def rounding_only(stored_close: float, provider_close: float) -> bool:
    """Two raw closes that differ only by rounding: at most half a unit of the coarser side's last decimal apart,
    with 1e-9 of float residue (the planner, 17:37Z, and the reviewer's 1, 17:47Z; the finer side's half unit is not
    added, so a cent either way on a close given to the cent is a difference). A later read that gives a stored
    half cent to the cent (CSX 48.095 against 48.10, the planner, 16:42Z) is no difference, either way round. A
    close's decimals are basis.value_decimals', never fewer than basis.MIN_DECIMALS, so 48.10 stored as the float
    48.1, or 50.00 as 50.0, is still a close given to the cent."""
    a, b = float(stored_close), float(provider_close)
    d = min(basis.value_decimals(a, None), basis.value_decimals(b, None))
    return abs(a - b) <= 0.5 * 10.0 ** -d + 1e-9


def compare(stored: pd.DataFrame, history: pd.DataFrame, upto: date, listed: set[date] | frozenset,
            splits: set[date] | frozenset = frozenset()) -> dict:
    """U-B2a's one compare of a re-fetched history with the stored rows, dated up to `upto`. It is recorded only;
    nothing is written from it (U-B2b bounds the writes).
    - corrections: every date both have whose history raw close over the stored one is off its line by more than
      RESTATED, relatively, and by more than rounding (rounding_only): {date, stored, provider, change, within},
      `within` by price_bound and within_bound. Recorded, not judged here. The line is 1 from the last listed
      split on (both sides give the traded close there, whether or not the provider split-adjusts its earlier raw
      closes), and before it the median of the stretch between listed `splits` (_raw_line). A stretch before the
      last of SHORT_STRETCH dates or fewer gives no line, so nothing is recorded for its dates (the reviewer's 2,
      17:47Z: one or two dates are their own median).
    - disputes: each moved step (unexplained) as {stored_date, provider_date, factor}: the date each side's own
      factor steps on, the other being the listed date nearest to it.
    - steps: unexplained's entries, as the cross-check records them.
    `bound` is the name's relative bound."""
    s, h = _frame(stored, upto), _frame(history, upto)
    both, raw, med = _raw_line(s, h, splits)
    bound = price_bound(stored, upto)
    stretch = pd.Series([sum(1 for x in splits if x <= d) for d in both], index=both, dtype=int)
    size = stretch.map(stretch.value_counts())
    last = sum(1 for x in splits if x <= upto)
    out = []
    for d in both:
        if stretch[d] != last and size[d] <= SHORT_STRETCH:
            continue
        line = 1.0 if stretch[d] == last else float(med[d])
        if abs(raw[d] / line - 1.0) > RESTATED:
            want = float(s.at[d, "close"] * line)
            got = float(h.at[d, "close"])
            if rounding_only(want, got):
                continue
            out.append({"date": str(d), "stored": round(want, 6), "provider": round(got, 6),
                        "change": round(got / want - 1.0, 8), "within": within_bound(want, got, bound)})
    steps = unexplained(stored, history, upto, set(listed), splits)
    disputes = []
    moved = [x for x in steps if x["kind"] == "moved step"]
    fb = factor_steps(stored, history, upto, splits)[0] if moved else []
    near = [fb.index(x) for x in listed if x in fb]
    for x in moved if near else []:
        i = x["rows"]
        a, b = fb[i - 1], fb[i]
        j = fb[min(near, key=lambda k: (abs(k - i), k))]
        q = (h.at[b, "adj_close"] / h.at[b, "close"]) / (h.at[a, "adj_close"] / h.at[a, "close"])
        own = abs(q - 1.0) > dividend.step_tolerance(h.at[a, "adj_close"], h.at[a, "close"], h.at[b, "adj_close"],
                                                     h.at[b, "close"])
        disputes.append({"stored_date": str(j if own else b), "provider_date": str(b if own else j),
                         "factor": x["ratio"]})
    return {"bound": bound, "corrections": out, "disputes": disputes, "steps": steps}


def is_fault(compared: dict) -> bool:
    """Whether the night's compares are a fault in the provider's file (PRICE_FAULT_NAMES, PRICE_FAULT_FEW):
    `compared` {ticker: its corrections} for every name compared tonight, a board-only fund included."""
    m = len(compared)
    over = sum(1 for cs in compared.values() if any(not c["within"] for c in cs))
    return over > PRICE_FAULT_NAMES or (over >= PRICE_FAULT_FEW and over > m / 2)


def corrected_rows(stored: pd.DataFrame, corrections: list[dict]) -> pd.DataFrame:
    """The stored rows a night's corrections within the bound rewrite (U-B2b; the planner's Q2 (i), 12-23): the
    close becomes the provider's, in the stored rows' own units, and adj_close that close times the STORED factor
    (adj_close / close), never the provider's adjusted value; every other column as stored. A date the corrections
    do not name, or name over the bound, is not in it."""
    want = {date.fromisoformat(c["date"]): c for c in corrections if c["within"]}
    rows = stored.copy()
    rows["date"] = pd.to_datetime(rows["date"]).dt.date
    rows = rows[rows["date"].isin(set(want))].drop_duplicates("date", keep="last")
    if rows.empty:
        return rows[PRICE_COLS]
    close = pd.to_numeric(rows["close"], errors="coerce")
    adj = pd.to_numeric(rows["adj_close"], errors="coerce")
    # c["stored"] is the stored close times its stretch's raw ratio (compare), so provider / stored is the change
    new = close * pd.Series([want[d]["provider"] / want[d]["stored"] for d in rows["date"]], index=rows.index)
    rows["close"] = new
    rows["adj_close"] = new * (adj / close)
    rows["date"] = pd.to_datetime(rows["date"])
    return rows[PRICE_COLS]


def kept_over(history: pd.DataFrame, stored: pd.DataFrame, corrections: list[dict]) -> pd.DataFrame:
    """The history to write for a run for a past day with closes over the bound (U-B2b; the planner's 1, 17:39Z): on
    each such date the stored row is kept (close, open, high, low, volume) and its adj_close is the stored close
    times the history's factor there, so the name has one factor series, the history's, and one raw close left in
    dispute. Every other row as the history gives it."""
    over = {date.fromisoformat(c["date"]) for c in corrections if not c["within"]}
    if not over:
        return history
    h = history.copy()
    hd = pd.to_datetime(h["date"]).dt.date
    st = stored.copy()
    st["date"] = pd.to_datetime(st["date"]).dt.date
    st = st.drop_duplicates("date", keep="last").set_index("date")
    for d in sorted(over & set(st.index)):
        at = hd == d
        f = pd.to_numeric(h.loc[at, "adj_close"], errors="coerce") / pd.to_numeric(h.loc[at, "close"], errors="coerce")
        for col in ("open", "high", "low", "close", "volume"):
            if col in h.columns:
                h.loc[at, col] = st.at[d, col]
        h.loc[at, "adj_close"] = float(st.at[d, "close"]) * f
    return h


def merged_entries(new: list[dict], earlier: list[dict]) -> list[dict]:
    """For the record only (the reviewer's 1, 20:19Z; the planner, 21:19Z and 21:24Z): a later entry's corrections
    for a name it compared tonight, merged by date with an earlier entry's. A date it finds again is its own entry,
    keeping the earlier one's payout_settled (the payout is already applied, so this entry does not set it). A date
    it no longer finds is kept as recorded when the earlier entry wrote it (within the bound, and not marked
    "written": false on a fault night); one it did not write is kept marked "withdrawn": true, the provider having
    gone back on it, and nothing acts on it (no hold, no re-fetch the next night, not printed as over the bound).
    The new entries are the compare's own dicts, so a flag set on them later tonight is recorded too."""
    by_date = {c["date"]: c for c in new}
    for c in earlier:
        if c["date"] in by_date:
            if c.get("payout_settled") and not by_date[c["date"]].get("payout_settled"):
                by_date[c["date"]]["payout_settled"] = c["payout_settled"]
            continue
        e = dict(c)
        if not (e["within"] and e.get("written", True)):
            e["withdrawn"] = True
        by_date[c["date"]] = e
    return [by_date[d] for d in sorted(by_date)]


def acted_on(c: dict) -> bool:
    """Whether a correction entry is one the night acts on: any but one the provider has gone back on."""
    return not c.get("withdrawn")


def shown_entries(corrections: list[dict], since: date) -> list[dict]:
    """A name's correction entries to log and record (PRICE_ENTRIES_SHOWN): the most recent ones, and every one over
    the bound dated on or after `since` (D-1) and not withdrawn, or with a payout settled on it, in date order (a
    withdrawn one may be dropped: the planner, 21:24Z)."""
    if len(corrections) <= PRICE_ENTRIES_SHOWN:
        return list(corrections)
    by_date = sorted(range(len(corrections)), key=lambda i: corrections[i]["date"])
    keep = set(by_date[-PRICE_ENTRIES_SHOWN:])
    keep |= {i for i, c in enumerate(corrections) if c.get("payout_settled")
             or (not c["within"] and acted_on(c) and date.fromisoformat(c["date"]) >= since)}
    return [corrections[i] for i in sorted(keep, key=lambda i: corrections[i]["date"])]


def over_bound(corrections: list[dict], since: date) -> list[dict]:
    """The corrections over the bound dated on or after `since`."""
    return [c for c in corrections if not c["within"] and date.fromisoformat(c["date"]) >= since]


def _history_at(history: pd.DataFrame):
    h = history.copy()
    h["date"] = pd.to_datetime(h["date"]).dt.date
    h = h.drop_duplicates("date", keep="last").set_index("date")
    adj = pd.to_numeric(h["adj_close"], errors="coerce")
    return lambda d: _num(adj.get(d))


# ------------------------------------------------------------------------------------------------- the book


def _act(a: dict) -> dict:
    """An action as the record keeps it."""
    return {"kind": a["kind"], "amount": a.get("amount")}


def _group(a: dict | list[dict]) -> list[dict]:
    """The actions of one ex-date: every one is kept, held, waited for and tested together (the reviewer's 2,
    12-23: a payout and a split, or two payouts, on one date must not lose one another)."""
    return list(a) if isinstance(a, list) else [a]


def _record_acts(e: dict) -> list[dict]:
    return [dict(x) for x in (e.get("actions") or [])]


@dataclass
class Book:
    """The night's basis bookkeeping. Keyed by ticker, then ex-date (an ISO string), for pack names only:
    `held` {kind, since, nights, actions}; `pending` {why, since, nights, actions}, `actions` every action of the
    ex-date. Tonight's own: `within` {step, floor}, `applied` {kind, factor, ...}, `differs` [entries], `missing` n.
    `tonight` is the same night's completeness.basis stored by an earlier entry (the reviewer's A4); `since` the
    first night of each carried (ticker, ex-date); `due` the carried actions to settle tonight; `carried` how each
    carried (ticker, ex-date) stood, ("held", KIND) or ("pending", why), so a night that cannot settle it records it
    as it was; `recheck` the date-dispute holds no amount can end, tried against tonight's history; `relist` the
    carried split holds, judged again tonight from the name's own split list; `withdrawn` {actions, since, nights,
    moved_to} the split holds that ended tonight because the list no longer names them (the planner, 12-23).
    U-B2a's compare (refetch.compare): `corrections` and `disputes` per pack name; `compared` {ticker: its
    corrections} for every name whose history was compared tonight, a board-only fund included, for the counts."""
    day: date
    held: dict = field(default_factory=dict)
    pending: dict = field(default_factory=dict)
    within: dict = field(default_factory=dict)
    applied: dict = field(default_factory=dict)
    differs: dict = field(default_factory=dict)
    missing: dict = field(default_factory=dict)
    no_carry: str | None = None
    tonight: dict = field(default_factory=dict)
    since: dict = field(default_factory=dict)
    due: dict = field(default_factory=dict)
    late_ex: dict = field(default_factory=dict)      # {ticker: ex-dates whose action waits for the ex-date's row}
    late_rows: dict = field(default_factory=dict)    # {ticker: [dates]}: such rows inserted tonight (D1)
    carried: dict = field(default_factory=dict)
    recheck: dict = field(default_factory=dict)      # {ticker: {ex-date: the hold}}
    relist: dict = field(default_factory=dict)       # {(ticker, ex-date): a carried split hold}, judged again
    withdrawn: dict = field(default_factory=dict)    # {ticker: {ex-date: a split hold its listing gone ended}}
    corrections: dict = field(default_factory=dict)  # {ticker: [price corrections]} (U-B2a), pack names only
    disputes: dict = field(default_factory=dict)     # {ticker: [date disputes]} (U-B2a), pack names only
    compared: dict = field(default_factory=dict)     # {ticker: [price corrections]}, every name compared tonight
    over: dict = field(default_factory=dict)         # {ticker: [corrections over the bound]} (U-B2b), any name
    fault: bool = False                              # tonight's compares are a file fault (is_fault, U-B2b)
    price_held: dict = field(default_factory=dict)   # {ticker: [corrections over the bound at D-1 or D]} (U-B2b)
    price_recheck: set = field(default_factory=set)  # names the last saved pack held for an over-bound D (U-B2b)
    price_last: dict = field(default_factory=dict)   # those names' over-bound entries in that pack

    def first_night(self, t: str, ex: date) -> str:
        return self.since.get((t, str(ex)), str(self.day))

    def hold(self, t: str, a: dict | list[dict], kind: str, why: str | None = None, absent: int | None = None
             ) -> None:
        g = _group(a)
        since = self.first_night(t, g[0]["ex"])
        e = {"kind": kind, "since": since, "nights": nights(since, self.day), "actions": [_act(x) for x in g]}
        if why:
            e["why"] = why
        if absent:          # nights running a held split's own list was read and did not name it
            e["absent"] = absent
        self.held.setdefault(t, {})[str(g[0]["ex"])] = e
        self.pending.get(t, {}).pop(str(g[0]["ex"]), None)

    def wait(self, t: str, a: dict | list[dict], why: str) -> None:
        g = _group(a)
        since = self.first_night(t, g[0]["ex"])
        self.pending.setdefault(t, {})[str(g[0]["ex"])] = {"why": why, "since": since,
                                                            "nights": nights(since, self.day),
                                                            "actions": [_act(x) for x in g]}

    def keep(self, t: str, group: list[dict]) -> bool:
        """A carried ex-date tonight does not settle (a run for a past day, or a failed re-fetch) recorded as it
        stood, its why kept, so a payout waiting for its ex-date's row is still asked for (the reviewer's 3 and 6,
        12-23). False when the ex-date was not carried."""
        was = self.carried.get((t, str(group[0]["ex"])))
        if was is None:
            return False
        if was[0] == "held":
            e = self.relist.get((t, str(group[0]["ex"]))) or {}
            self.hold(t, group, was[1], e.get("why"), e.get("absent"))
        else:
            self.wait(t, group, was[1])
        return True

    def keep_due(self, log_fn) -> None:
        """Every carried action a run for a past day does not settle, recorded as it stood: that run settles
        nothing on the guarded path, and the next night carries from its pack (the reviewer's 3, 12-23)."""
        for t, acts in sorted(self.due.items()):
            for ex, g in sorted(by_ex(acts).items()):
                if self.keep(t, g):
                    log_fn(f"  {t} ex {ex}: carried as it stood; a run for a past day settles no carried action")

    def stored_tonight(self, key: str, t: str, ex: date | None = None):
        got = (self.tonight.get(key) or {}).get(t)
        return got if ex is None or not isinstance(got, dict) else got.get(str(ex))

    def factor_tonight(self, t: str, ex: date) -> float:
        """The factor an earlier entry tonight applied for the actions ex `ex`, or 1 (A1's late row)."""
        e = self.stored_tonight("applied", t, ex)
        return float(e.get("factor") or 1.0) if isinstance(e, dict) else 1.0

    def compared_tonight(self, t: str, got: dict, fund: bool, log_fn) -> None:
        """One name's compare (refetch.compare), recorded: its corrections and disputes for a pack name, and its
        corrections in the night's counts for any name. A later entry tonight that finds none keeps the earlier
        entry's (a full write by it leaves the stored rows as the history)."""
        # The fault test and the counts read only this entry's own compare (the reviewer and the planner, 21:19Z);
        # the record merges it with an earlier entry's (merged_entries).
        own = list(got["corrections"])
        cs, ds = own, list(got["disputes"])
        if not fund:
            cs = merged_entries(own, self.stored_tonight("price_corrections", t) or [])
            ds = ds or list(self.stored_tonight("date_disputes", t) or [])
            if cs:
                self.corrections[t] = cs
            if ds:
                self.disputes[t] = ds
        self.compared[t] = own
        self.over[t] = [dict(c, bound=got["bound"]) for c in got["corrections"] if not c["within"]]
        shown = shown_entries(got["corrections"], clock.previous_trading_day(self.day))
        for c in shown:
            log_fn(f"  {t} {c['date']}: the history's raw close {c['provider']} against the stored {c['stored']} "
                   f"({c['change']:+.4%}), {'within' if c['within'] else 'over'} the bound ({got['bound']:.2e}, one "
                   "cent allowed); recorded")
        if len(shown) < len(got["corrections"]):
            log_fn(f"  {t}: {len(got['corrections'])} closes differ in all; {len(shown)} shown and recorded (the "
                   f"most recent {PRICE_ENTRIES_SHOWN} and any over the bound since "
                   f"{clock.previous_trading_day(self.day)}), every one counted")

    def counts(self) -> dict:
        """The night's price-correction counts (U-B2a; the planner's Q1, 16:32Z): names compared, and the rows and
        names within and over the bound."""
        within = {t: sum(c["within"] for c in cs) for t, cs in self.compared.items()}
        over = {t: sum(not c["within"] for c in cs) for t, cs in self.compared.items()}
        out = {"names_compared": len(self.compared), "names_within": sum(1 for n in within.values() if n),
               "rows_within": sum(within.values()), "names_over": sum(1 for n in over.values() if n),
               "rows_over": sum(over.values())}
        if self.fault:          # U-B2b: only on a fault night, so other nights' records are as they were
            out["fault"] = True
        return out

    def price_record(self) -> dict:
        """price_corrections as recorded: tonight's merged entries (compared_tonight) and, for a pack name this entry
        did not compare, an earlier entry's as it recorded them (the planner, 21:19Z). On a fault night this
        entry's own entries within the bound are marked "written": false, so a later entry can tell (merged_entries)."""
        out = {t: list(cs) for t, cs in (self.tonight.get("price_corrections") or {}).items()
               if t not in self.compared and cs}
        for t, cs in self.corrections.items():
            own = {id(c) for c in self.compared.get(t, [])}
            out[t] = [dict(c, written=False) if self.fault and c["within"] and id(c) in own else c for c in cs]
        return {t: cs for t, cs in out.items() if cs}

    def price_holds(self) -> dict:
        """price_held, and the names held for: this entry's own, and an earlier entry's tonight for a name this entry
        did not compare (the reviewer's gap and the planner, 22:59Z: an entry that cannot read the night's lists
        compares no name, and the last entry's pack must still hold one whose close is over the bound)."""
        out = {t: v for t, v in (self.tonight.get("price_held") or {}).items() if t not in self.compared and v}
        return {**out, **self.price_held}

    def merged_counts(self) -> dict:
        """price_counts: each count the larger of this entry's own and an earlier entry's tonight (the reviewer and
        the planner, 21:19Z), so a name an earlier entry corrected keeps its count. `fault` is this entry's own
        judgement; `fault_earlier` that an earlier entry tonight judged one (the planner, 21:24Z)."""
        own, was = self.counts(), self.tonight.get("price_counts") or {}
        out = {k: max(int(v), int(was.get(k) or 0)) for k, v in own.items() if k != "fault"}
        if own.get("fault"):
            out["fault"] = True
        if was.get("fault") or was.get("fault_earlier"):
            out["fault_earlier"] = True
        return out

    def count_line(self) -> str:
        """The run log's price-correction line, printed every night."""
        k = self.counts()
        m = k["names_compared"]
        if not m:
            return "  price corrections in re-fetched histories: no history compared tonight"
        return (f"  price corrections in re-fetched histories: {k['rows_within']} within the bound on "
                f"{k['names_within']} of {m} name{'s' if m != 1 else ''} compared ({k['names_within'] / m:.0%}); "
                f"{k['rows_over']} over it on {k['names_over']} ({k['names_over'] / m:.0%})")

    def judge_fault(self, log_fn, past: bool = False) -> bool:
        """Once every name tonight is compared, before any is written (U-B2b): whether the night is a file fault
        (is_fault), with a warning naming the names over the bound (at most FAULT_NAMES_SHOWN, and their count).
        `past`: a run for a past day, which holds every re-based name for it (the planner's E, 17:44Z)."""
        self.fault = is_fault(self.compared)
        if self.fault:
            over = sorted(t for t, cs in self.compared.items() if any(not c["within"] for c in cs))
            shown = ", ".join(over[:FAULT_NAMES_SHOWN]) + (", ..." if len(over) > FAULT_NAMES_SHOWN else "")
            then = ("a run for a past day: every re-based name is held for the fault and none of its rows written"
                    if past else "no close corrected and no history written in full tonight; payouts and splits "
                    "settle on the stored rows")
            log_fn(f"::warning::price corrections: {len(over)} of {len(self.compared)} names compared are over the "
                   f"bound ({shown}), a fault in the provider's file: {then}")
        return self.fault

    def reasons(self, held_back: dict[str, str]) -> None:
        """Each held name's reason: its oldest hold; with none, its oldest action pending ex on or before tonight
        (the planner's D2). A name held back for another reason keeps that reason."""
        for t in sorted(set(self.held) | set(self.pending)):
            if t in held_back and not is_payout_reason(held_back[t]):
                continue
            exs = self.held.get(t) or {}
            if exs:
                _ex, e = min(exs.items(), key=lambda kv: (kv[1]["since"], kv[0]))
                held_back[t] = reason(e["kind"], e["since"], e["nights"])      # fixed words only (U-B1c)
                continue
            due = {ex: e for ex, e in (self.pending.get(t) or {}).items() if date.fromisoformat(ex) <= self.day}
            if due:
                _ex, e = min(due.items(), key=lambda kv: (kv[1]["since"], kv[0]))
                held_back[t] = waiting_reason(e["why"], e["since"], e["nights"])
        # A close over the bound at D-1 or D (U-B2b): held tonight, unless held back already. A payout hold's or
        # wait's words win (the planner's B, 17:42Z): it is carried, and its night count must not skip a night.
        for t in sorted(self.price_holds()):
            held_back.setdefault(t, PRICE_REASON)

    def record(self) -> dict:
        """completeness.basis: only the keys with an entry, so a night with nothing to record keeps its pack as it
        was (the planner's M1: nothing is carried but the holds and the pending actions)."""
        out = {"within_rounding": self.within, "applied": self.applied, "history_differs": self.differs,
               "held": self.held, "pending": self.pending, "missing_rows": self.missing, "withdrawn": self.withdrawn,
               "price_corrections": self.price_record(), "date_disputes": self.disputes,
               "price_held": self.price_holds()}
        rec = {k: {t: (dict(sorted(v.items())) if isinstance(v, dict) else v) for t, v in sorted(x.items()) if v}
               for k, x in out.items()}
        rec = {k: v for k, v in rec.items() if v}
        if "price_corrections" in rec:      # at most the most recent PRICE_ENTRIES_SHOWN a name, plus its total
            since = clock.previous_trading_day(self.day)
            # A second entry merges with the first entry's capped record, so a total the first stored is kept,
            # never recounted from the capped list (the planner, 21:10Z).
            stored = self.tonight.get("price_corrections_total") or {}
            totals = {t: max(len(cs), int(stored.get(t) or 0)) for t, cs in rec["price_corrections"].items()
                      if len(shown_entries(cs, since)) < len(cs) or t in stored}
            rec["price_corrections"] = {t: shown_entries(cs, since) for t, cs in rec["price_corrections"].items()}
            if totals:
                rec["price_corrections_total"] = totals
        late = {t: sorted(set(self.late_rows.get(t, [])) | set((self.tonight.get("late_rows") or {}).get(t, [])))
                for t in sorted(set(self.late_rows) | set(self.tonight.get("late_rows") or {}))}
        if late:     # a second entry finds the rows stored and keeps the first entry's list (as for `applied`)
            rec["late_rows"] = late
        # the counts, kept with the corrections they count (U-B2a)
        if "price_corrections" in rec or self.tonight.get("price_counts"):
            rec["price_counts"] = self.merged_counts()
        if self.no_carry:
            rec["no_carry"] = self.no_carry
        return rec


def by_ex(acts: list[dict]) -> dict[date, list[dict]]:
    """Actions by ex-date, a split first in each date's group."""
    out: dict[date, list[dict]] = {}
    for a in sorted(acts, key=lambda a: (a["ex"], a["kind"] != "split")):
        out.setdefault(a["ex"], []).append(dict(a))
    return out


def carry(book: Book, prev: dict, store, log_fn, s=None) -> None:
    """The holds and pending actions of the latest saved pack (prev: its completeness.basis). A hold ends when the
    stored factor carries every action of its ex-date (mca dividend by hand); a hold for no amount is tried again
    (the planner's Q6), and so is every pending action and every split hold (judged first from the name's own split
    list: _relist); a date-dispute hold no amount can end (a run for a past day
    holds a name so when no list names it) waits for tonight's history (`recheck`, the reviewer's 5, 12-23). `s`:
    the settings, for the name's own list when the stored factor is not flat near a held payout (the reviewer's 4)."""
    gone, still = [], []
    for t, exs in sorted(((prev or {}).get("held") or {}).items()):
        for ex, e in sorted(exs.items()):
            g = [{"ex": date.fromisoformat(ex), **x} for x in _record_acts(e)]
            book.since[(t, ex)] = e["since"]
            book.carried[(t, ex)] = ("held", e.get("kind"))
            if e.get("kind") == NO_AMOUNT:
                book.due.setdefault(t, []).extend(g)
                continue
            if _in_factor(s, store, t, g, log_fn):
                gone.append(f"{t} ex {ex}: the held {'split' if any(a['kind'] == 'split' for a in g) else 'payout'}")
                continue
            if e.get("kind") in SPLIT_HOLDS:     # judged again tonight from its own split list (the planner, 12-23)
                book.relist[(t, ex)] = e
                book.due.setdefault(t, []).extend(g)
                continue
            book.held.setdefault(t, {})[ex] = dict(e, nights=nights(e["since"], book.day))
            if e.get("kind") == dividend.DATE_DISPUTE and any(_num(a.get("amount")) is None for a in g):
                book.recheck.setdefault(t, {})[ex] = book.held[t][ex]
            still.append(f"{t} ex {ex} (night {book.held[t][ex]['nights']})")
    for t, exs in sorted(((prev or {}).get("pending") or {}).items()):
        for ex, e in sorted(exs.items()):
            book.since[(t, ex)] = e["since"]
            book.carried[(t, ex)] = ("pending", e.get("why"))
            if e.get("why") == WAIT_EX:          # late_closes asks for that row (the planner's D1, 12-23)
                book.late_ex.setdefault(t, set()).add(date.fromisoformat(ex))
            book.due.setdefault(t, []).extend({"ex": date.fromisoformat(ex), **x} for x in _record_acts(e))
    # U-B2b (the reviewer and the planner, 18:05Z): a name held last night for a close over the bound on its D is
    # re-fetched tonight, once, whether or not anything else is due for it, so its D, now D-1, is compared again.
    # Read from that pack's price_corrections (over the bound, dated the session before tonight); not a carried
    # hold, so a night later it is not fetched for this reason.
    # A run for a past day fetches none of them for this reason; it holds each from these entries (the reviewer's
    # 2, 20:19Z, and the planner, 20:20Z), so the log line is printed where they are fetched or held.
    prev_day = clock.previous_trading_day(book.day)
    held_last = (prev or {}).get("price_held") or {}
    for t, cs in sorted(((prev or {}).get("price_corrections") or {}).items()):
        last = [c for c in cs if not c.get("within") and acted_on(c) and c.get("date") == str(prev_day)]
        if last:
            book.price_recheck.add(t)
            book.price_last[t] = [x for x in held_last.get(t) or [] if x.get("date") == str(prev_day)] or last
    for x in gone:
        log_fn(f"  {x} is now in the stored factor; no longer held")
    if still:
        log_fn(f"  still held, payout not applied: {', '.join(still)}")
    if book.due:
        log_fn("  carried to settle tonight: " + ", ".join(f"{t} ex {ex}" for t, acts in sorted(book.due.items())
                                                           for ex in sorted(by_ex(acts))))


def split_state(rows: pd.DataFrame, ex: date, group: list[dict]) -> dividend.SplitCarried:
    """What the stored factor says of a split ex `ex` (with any payout of the same date in `group`):
    dividend.split_carried on the group's basis.implied_ratio and payout share, the one test (the planner's (h),
    12-23). The stored rows decide, as for a payout, never tonight's record alone (the reviewer's 1, 12-23: a split
    applied by an entry whose day was not saved, or a fund's, which no record keeps, must not be applied again).
    `rows`: the name's stored rows, sorted, `date` as a date, with a row before `ex`."""
    dates = list(rows["date"])
    c = _num(rows.at[dates.index(ex) - 1, "close"])
    if c is None:
        return dividend.split_carried(rows, ex, None)
    ratio = basis.implied_ratio([dict(a, ex=ex) for a in group], {ex: c})
    pay = sum(_num(a.get("amount")) or 0.0 for a in group if a["kind"] == "dividend") / c
    return dividend.split_carried(rows, ex, ratio, pay)


def split_why(sc: dividend.SplitCarried, group: list[dict]) -> str:
    """A split held as not as listed, in words: the stored step and the listed one (the planner's (g), 12-23)."""
    what = ", ".join(f"{a['kind']} {_num(a.get('amount')) or 0.0:g}" for a in group)
    at = "no stored step readable at the ex-date" if sc.q is None else f"stored step {sc.q:.6g} at the ex-date"
    if sc.near:
        at += f" and {sc.near[1]:.6g} on {sc.near[0]}"
    return f"{at}, listed {'none' if sc.want is None else f'{sc.want:.6g}'} ({what})"


def _in_factor(s, store, ticker: str, group: list[dict], log_fn) -> bool:
    """Whether the stored rows carry every action of the held ex-date: for payouts dividend.carried, the one test
    (mca dividend's "already applied" and the guard's; the planner's D3, 12-23), on their sum; with a split,
    split_state. An action with no amount is never resolved here. The stored factor not flat near the payouts: the
    name's own list is read first, as on the guarded path, so a real payout stored near them is that payout's
    own (the reviewer's 4, 12-23)."""
    if not group or any(_num(a.get("amount")) is None for a in group):
        return False
    ex = group[0]["ex"] if isinstance(group[0]["ex"], date) else date.fromisoformat(str(group[0]["ex"]))
    rows = dividend.stored_rows(store, ticker)
    dates = list(rows["date"])
    if ex not in dates or dates.index(ex) == 0 or _num(rows.at[dates.index(ex) - 1, "close"]) is None:
        return False
    if any(a["kind"] == "split" for a in group):
        return split_state(rows, ex, group).verdict == ALREADY
    xs = [float(a["amount"]) for a in group]
    c = dividend.carried(rows, ex, sum(xs), {ex: xs})
    if c.verdict == dividend.NOT_FLAT and s is not None:
        start = ex - timedelta(days=dividend.LIST_DAYS)
        own, own_s = _own_dividends(s, ticker, start, log_fn), _own_splits(s, ticker, start, log_fn)
        if own or own_s:
            c = dividend.carried(rows, ex, sum(xs), {**(own or {}), ex: xs}, own_s)
    return c.verdict == dividend.ALREADY


# ------------------------------------------------------------------------------------------------- settling


@dataclass
class Outcome:
    status: str
    kind: str | None = None                          # a hold's KIND, or a pending action's why
    entry: dict = field(default_factory=dict)        # the record's applied or within entry
    within: dict | None = None                       # a payout within rounding beside an applied split ((h), 12-23)
    issue: str | None = None                         # only for a write whose check failed: a person must look


def _why_r(s, ticker: str, day: date, stored: pd.DataFrame, log_fn) -> str | None:
    """The factor at R is unexplained: read the name's two lists (the only extra calls, the planner's Q1) and say
    why, when they do: a listed split the stored factor lacks, or a listed payout after R the store lacks."""
    from .data import eodhd
    from .data.http import SourceError
    from .jobs import symbol

    start = day - timedelta(days=dividend.LIST_DAYS)
    try:
        divs = dividend.listed_dividends(eodhd.dividends(symbol(ticker), s.eodhd_key, start))
        splits = eodhd.splits(symbol(ticker), s.eodhd_key, start)
    except SourceError as e:
        log_fn(f"  {ticker}: the lists were not read to explain the factor at R ({e})")
        return None
    rows = stored.copy()
    rows["date"] = pd.to_datetime(rows["date"]).dt.date
    f = (pd.to_numeric(rows["adj_close"], errors="coerce") / pd.to_numeric(rows["close"], errors="coerce")).to_numpy()
    dates = list(rows["date"])
    why = []
    for d, x in zip(splits.index, splits["split"] if "split" in splits.columns else [], strict=False):
        d = pd.Timestamp(d).date()
        k = basis._split_factor(x)
        if d in dates and k and dates.index(d) > 0:
            j = dates.index(d)
            if not abs(f[j - 1] / f[j] * k - 1.0) <= 0.02:      # a k-for-1 steps by 1 / k (the reviewer's 3)
                why.append(f"the listed split {x} ex {d} is not in the stored factor")
    for d, xs in sorted(divs.items()):
        if d != day and d in dates and d >= day - timedelta(days=dividend.LIST_DAYS):
            j = dates.index(d)
            if j > 0 and all(x is not None for x in xs):
                c = _num(rows.at[j - 1, "close"])
                st = 1 - (f[j - 1] / f[j]) if f[j] else float("nan")
                if c and not abs(st - sum(xs) / c) <= dividend.SAME_SIZE * sum(xs) / c:
                    why.append(f"the listed payout {sum(xs):g} ex {d} is not in the stored factor")
    line = "; ".join(why) or "the lists name nothing that explains it"
    log_fn(f"  {ticker}: factor at R: {line}")
    return line


def _list_amount(s, ticker: str, ex: date, log_fn) -> list[float] | None:
    """A payout the night's list gives no amount for: the name's own dividend list (one call, the planner's Q6)."""
    from .data import eodhd
    from .data.http import SourceError
    from .jobs import symbol

    try:
        got = dividend.listed_dividends(eodhd.dividends(symbol(ticker), s.eodhd_key, ex - timedelta(days=7)))
    except SourceError as e:
        log_fn(f"  {ticker}: its dividend list was not read for the amount ex {ex} ({e})")
        return None
    xs = got.get(ex) or []
    return xs if xs and all(x is not None for x in xs) else None


@dataclass
class _Ready:
    """A payout whose arithmetic can be tried tonight: its amounts known, its ex-date row stored, a close before."""
    ex: date
    group: list[dict]
    amounts: list[float]
    gap: bool                    # the session before has no stored close: applied over the last stored one


def _ready(s, t: str, day: date, ex: date, group: list[dict], rows: pd.DataFrame, book: Book, log_fn
           ) -> _Ready | Outcome:
    amounts = [a.get("amount") for a in group]
    if any(v is None for v in amounts):
        amounts = _list_amount(s, t, ex, log_fn)
        if amounts is None:
            log_fn(f"  {t}: payout ex {ex} not applied: no amount listed; nothing written")
            return Outcome(HELD, NO_AMOUNT)
        group[0]["amount"] = float(sum(amounts))
        del group[1:]
    dates = list(rows["date"])
    if ex not in dates:
        log_fn(f"  {t}: payout ex {ex} waits: no stored close on the ex-date yet")
        return Outcome(PENDING, WAIT_EX)
    i = dates.index(ex)
    if i == 0:
        log_fn(f"  {t}: payout ex {ex}: no stored row before the ex-date, so nothing to scale")
        return Outcome(NOTHING)
    before = clock.previous_trading_day(ex)
    gap = dates[i - 1] != before or _num(rows.at[i - 1, "close"]) is None
    if gap and book.first_night(t, ex) == str(day):
        # The ordering rule: the close on the session before is part of the arithmetic, so the payout waits a
        # night for it; still missing then, it is applied over the last stored close if the factor at R agrees.
        log_fn(f"  {t}: payout ex {ex} waits: no stored close on {before}, the session before")
        return Outcome(PENDING, WAIT_BEFORE)
    if _num(rows.at[i - 1, "close"]) is None:
        log_fn(f"  {t}: payout ex {ex} waits: no stored close before the ex-date")
        return Outcome(PENDING, WAIT_BEFORE)
    return _Ready(ex, group, [float(x) for x in amounts], gap)


def _own_dividends(s, ticker: str, start: date, log_fn) -> dict | None:
    """The name's own dividend list from `start` (one call: the planner's Q1, the rare extra call)."""
    from .data import eodhd
    from .data.http import SourceError
    from .jobs import symbol

    try:
        return dividend.listed_dividends(eodhd.dividends(symbol(ticker), s.eodhd_key, start))
    except SourceError as e:
        log_fn(f"  {ticker}: its dividend list was not read ({e})")
        return None



def _own_splits(s, ticker: str, start: date, log_fn) -> dict[date, float] | None:
    """The name's own split list from `start`, {ex-date: ratio} (one call, read where its dividend list is read: a
    stored step near a payout may be a split's, the reviewer's B, 12-23)."""
    from .data import eodhd
    from .data.http import SourceError
    from .jobs import symbol

    try:
        frame = eodhd.splits(symbol(ticker), s.eodhd_key, start)
    except SourceError as e:
        log_fn(f"  {ticker}: its split list was not read ({e})")
        return None
    out = {}
    for d, x in zip(frame.index, frame["split"] if "split" in frame.columns else [], strict=False):
        k = basis._split_factor(x)
        if k:
            out[pd.Timestamp(d).date()] = k
    return out

def _payouts(s, store, t: str, day: date, groups: list[tuple[date, list[dict]]], h: pd.DataFrame, book: Book,
             log_fn, split_steps: dict[date, float] | None = None) -> dict[date, Outcome]:
    """Every payout due for `t` tonight, oldest ex-date first, on the stored rows. Several not yet in the store are
    planned in turn on the rows as the earlier ones leave them, the factor at R of each the product of its own and
    every later one's 1 / f, and written once; a refusal of any of them holds them all and writes nothing (the
    planner and the reviewer, 12-23: they must not block each other, as mca dividend's "apply those first" would).
    `split_steps`: tonight's listed splits for the name, {ex-date: ratio} (the reviewer's B, 12-23)."""
    orig = dividend.stored_rows(store, t)
    rows = orig.copy()
    out: dict[date, Outcome] = {}
    ready: list[_Ready] = []
    for ex, group in groups:
        r = _ready(s, t, day, ex, group, rows, book, log_fn)
        if isinstance(r, Outcome):
            out[ex] = r
        else:
            ready.append(r)
    divs = {r.ex: r.amounts for r in ready}
    at = _history_at(h)
    done: list[tuple[_Ready, dividend.Plan]] = []
    for k, r in enumerate(ready):
        also = [(q.ex, sum(q.amounts)) for q in ready[k + 1:]
                if dividend.carried(rows, q.ex, sum(q.amounts), divs, split_steps).verdict != dividend.ALREADY]
        dates = list(rows["date"])
        i = dates.index(r.ex)
        log_fn(f"  {t}: the listed payout ex {r.ex}, on the stored rows"
               + (f" (over the close on {dates[i - 1]}, the last stored)" if r.gap else "")
               + (f" (with {len(also)} later payout{'s' if len(also) > 1 else ''} due tonight)" if also else "") + ":")
        p = dividend.plan(t, rows, r.ex, r.amounts, divs, at, splits=None, night=True, require_r=r.gap, also=also,
                          split_steps=split_steps, out=log_fn)
        if p.outcome == dividend.REFUSED and p.kind in (dividend.NOT_FLAT, dividend.DATE_DISPUTE):
            # A step near the ex-date: the name's own list may name a payout there, one tonight's list does not
            # (listed on its own night, applied since): read before refusing (the planner, 12-23). Its own split
            # list too, for a split stored near it (the reviewer's B, 12-23).
            start = r.ex - timedelta(days=dividend.LIST_DAYS)
            own, own_s = _own_dividends(s, t, start, log_fn), _own_splits(s, t, start, log_fn)
            if own or own_s:
                p = dividend.plan(t, rows, r.ex, r.amounts, {**(own or {}), **divs}, at, splits=None, night=True,
                                  require_r=r.gap, also=also, split_steps={**(own_s or {}), **(split_steps or {})},
                                  out=log_fn)
        o = _one(t, r, p, book, s, rows, log_fn)
        if o is not None and o.status == HELD and (done or also):
            names = ", ".join(str(q.ex) for q, _ in done) + (", " if done else "") + str(r.ex)
            names += "".join(f", {q.ex}" for q in ready[k + 1:])
            log_fn(f"  {t}: payouts ex {names} not applied: the one ex {r.ex} was refused ({o.kind}), so none of "
                   "them is written")
            for q, _ in done:
                out[q.ex] = Outcome(HELD, o.kind, dict(o.entry))
            for q in ready[k:]:
                out[q.ex] = Outcome(HELD, o.kind, dict(o.entry))
            return out
        if o is not None:
            out[r.ex] = o
            continue
        rows["adj_close"] = p.new_adj                     # in memory; written once below
        done.append((r, p))
    if done:
        out.update(_write(store, t, orig, rows, done, log_fn))
    return out


def _one(t: str, r: _Ready, p: dividend.Plan, book: Book, s, rows: pd.DataFrame, log_fn) -> Outcome | None:
    """A payout's plan as tonight's outcome; None when it is to be applied."""
    if p.outcome == dividend.ALREADY:
        return Outcome(ALREADY, entry=book.stored_tonight("applied", t, r.ex) or {})
    if p.outcome == dividend.WITHIN:
        return Outcome(WITHIN, entry={"step": round(p.step, 8), "floor": round(p.floor, 8)})
    if p.outcome == dividend.REFUSED:
        if p.kind == dividend.NO_CLOSE:
            dates = list(rows["date"])
            i = dates.index(r.ex)
            on_ex = [_num(rows.at[i, c]) for c in ("adj_close", "close")]
            why = WAIT_EX if None in on_ex else WAIT_BEFORE
            log_fn(f"  {t}: payout ex {r.ex} waits: {why}")
            return Outcome(PENDING, why)
        o = Outcome(HELD, p.kind)
        if p.kind == dividend.R_UNEXPLAINED:
            why = _why_r(s, t, r.ex, rows, log_fn)
            if why:
                o.entry = {"why": why}
        return o
    if dividend.LIST_ONLY in p.notes and p.step > LIST_ONLY_CAP:
        log_fn(f"  {t}: payout ex {r.ex} not applied: from the list alone, a step of {p.step:.2%}, above "
               f"{LIST_ONLY_CAP:.0%}; held until confirmed")
        return Outcome(HELD, LIST_ONLY_KIND)
    return None


def _write(store, t: str, orig: pd.DataFrame, rows: pd.DataFrame, done: list[tuple[_Ready, dividend.Plan]],
           log_fn) -> dict[date, Outcome]:
    """The planned rows in one write, then the check of the rows read back: every one-day return as planned."""
    old = pd.to_numeric(orig["adj_close"], errors="coerce").to_numpy(dtype=float)
    new = pd.to_numeric(rows["adj_close"], errors="coerce").to_numpy(dtype=float)
    changed = np.isfinite(new) & np.isfinite(old) & (new != old)
    dividend.write_rows(store, orig, new, changed)
    after = dividend.stored_rows(store, t)
    dates = list(orig["date"])
    if list(after["date"]) == dates:
        got = pd.to_numeric(after["adj_close"], errors="coerce").to_numpy(dtype=float)
        planned = pd.Series(new).pct_change(fill_method=None).to_numpy()
        moved, _ = dividend.moved_days(dates, 0, planned, float("nan"), got)
    else:
        moved = ["the stored dates changed"]
    exs = ", ".join(str(r.ex) for r, _ in done)
    if moved:
        log_fn(f"::error::{t}: the check after the payout's write failed (one-day returns not as planned: "
               f"{', '.join(map(str, moved))}); a person must look")
        issue = f"{t}: the check after a payout's write failed; a person must look"
        return {r.ex: Outcome(HELD, dividend.ROWS_CHECK, issue=issue) for r, _ in done}
    log_fn(f"  {t}: payout{'s' if len(done) > 1 else ''} ex {exs} applied to {int(changed.sum())} stored adjusted "
           "closes" + (" in one write" if len(done) > 1 else ""))
    res = {}
    for r, p in done:
        entry = {}
        if p.notes or r.gap:
            entry = {"kind": "dividend", "amount": p.v, "factor": round(p.f, 10), "notes": list(p.notes)}
            if r.gap:
                entry["over"] = str(dates[list(orig["date"]).index(r.ex) - 1])
        res[r.ex] = Outcome(WRITTEN, entry=entry)
    return res


def _split(s, store, t: str, day: date, ex: date, group: list[dict], h: pd.DataFrame, listed: set[date],
           splits: set[date], book: Book, log_fn) -> Outcome:
    done = book.stored_tonight("applied", t, ex)
    if isinstance(done, dict) and done.get("kind") == "split":
        log_fn(f"  {t}: the split ex {ex} was applied by an earlier entry tonight")
        return Outcome(ALREADY, entry=done)
    for a in group:
        if a["kind"] == "dividend" and a.get("amount") is None:
            got = _list_amount(s, t, ex, log_fn)
            if got is None:
                log_fn(f"  {t}: the split and payout ex {ex} not applied: no amount listed for the payout")
                return Outcome(HELD, NO_AMOUNT)
            a["amount"] = float(sum(got))
    rows = dividend.stored_rows(store, t)
    dates = list(rows["date"])
    if ex not in dates:
        log_fn(f"  {t}: the split ex {ex} waits: no stored close on the ex-date yet")
        return Outcome(PENDING, WAIT_EX)
    i = dates.index(ex)
    if i == 0:
        log_fn(f"  {t}: split ex {ex}: no stored row before the ex-date, so nothing to scale")
        return Outcome(NOTHING)
    ratio = basis.implied_ratio([dict(a, ex=ex) for a in group], {ex: _num(rows.at[i - 1, "close"])})
    if ratio is None:
        log_fn(f"  {t}: the split ex {ex} waits: its factor cannot be computed (no stored close before it)")
        return Outcome(PENDING, WAIT_BEFORE)
    entry = {"kind": "split", "ratio": round(ratio, 10), "factor": round(1.0 / ratio, 10)}
    sc = split_state(rows, ex, group)
    if sc.verdict == ALREADY:
        log_fn(f"  {t}: the split ex {ex} is already in the stored factor (1 / {ratio:.6g}); nothing written")
        within = None
        if sc.within:
            within = {"step": round(sc.within[0], 8), "floor": round(sc.within[1], 8)}
            log_fn(f"  {t}: the payout ex {ex} with the split is within rounding (step {sc.within[0]:.3g}, rounding "
                   f"{sc.within[1]:.3g}): the split alone reads the same; recorded as within rounding")
        return Outcome(ALREADY, entry=dict(entry, how="already in the stored factor"), within=within)
    if sc.verdict == SPLIT_DIFFERS:
        why = split_why(sc, group)
        log_fn(f"  {t}: the split ex {ex} not applied: {why}; nothing written; held for a repair by hand "
               "(mca rebase)")
        return Outcome(HELD, SPLIT_DIFFERS, entry={"why": why})
    found = split_found(rows, h, ex, ratio)
    # U-B2b: never written in full over a close out by more than the bound, nor on a file-fault night
    full = (found and covers(rows, h, ex) and not unexplained(rows, h, day, listed, splits) and not book.fault
            and not book.over.get(t))
    xr = split_returns(rows, i, ratio)
    shown = dividend.split_shown(xr)
    if shown == dividend.CONTRADICTED or (shown == dividend.UNSURE and not found):
        why = unshown_why(xr, group, shown, found)
        n = nights(book.first_night(t, ex), day)
        log_fn(f"  {t}: the split ex {ex} not applied: {why}; nothing written; held, judged again each night"
               + (BY_HAND if n >= RETRY_SESSIONS else ""))
        return Outcome(HELD, SPLIT_UNSHOWN, entry={"why": why})
    if full:
        store.upsert_prices(h)
        log_fn(f"  {t}: the split ex {ex} is in the history (factor 1 / {ratio:.6g}); the history is written in full")
        return Outcome(FULL, entry=dict(entry, how="history"))
    keep = rows[rows["date"] < ex].copy()
    keep["adj_close"] = pd.to_numeric(keep["adj_close"], errors="coerce") / ratio
    if found:
        # U-B2b (the planner's change 3, 17:37Z, and 17:40Z): the kept rows take no price from the history. A close
        # within the bound was corrected before the settling (jobs._settle_name), none on a file-fault night; open,
        # high and low stay as stored. The volume is copied as before, on a fault night too: the history's volume
        # before a split is in new shares (the planner's read of XLK, XLY and XLE at 2025-12-05), and stored
        # volume in old shares would read about twice its average for 20 sessions after the split.
        hh = h.copy()
        hh["date"] = pd.to_datetime(hh["date"]).dt.date
        hh = hh.drop_duplicates("date", keep="last").set_index("date")
        if "volume" in hh.columns:
            got = keep["date"].map(hh["volume"])
            keep["volume"] = got.where(got.notna(), keep["volume"])
        how = "kept rows, volume from the history"
        said = "volume from the history, prices as stored" + (" (a file fault tonight)" if book.fault else "")
    else:
        how, said = "kept rows; the history has no step at the split", "the history has no step at the split"
    keep["date"] = pd.to_datetime(keep["date"])
    store.upsert_prices(keep[PRICE_COLS])
    log_fn(f"  {t}: the split ex {ex} applied to {len(keep)} stored adjusted closes (factor 1 / {ratio:.6g}); {said}")
    return Outcome(WRITTEN, entry=dict(entry, how=how))


BY_HAND = "; for a decision by hand"     # a split hold's nightly line from night RETRY_SESSIONS on (the planner)


def split_returns(rows: pd.DataFrame, i: int, ratio: float) -> dividend.ExReturns:
    """The ex-date's returns (dividend.ex_returns) if the split at session i were written: the stored rows before it
    divided by `ratio`. The history is written in full only when it carries that step (split_found, to its
    tolerance), so the same returns stand for that write."""
    adj = pd.to_numeric(rows["adj_close"], errors="coerce").to_numpy(dtype=float)
    close = pd.to_numeric(rows["close"], errors="coerce").to_numpy(dtype=float)
    return dividend.ex_returns(adj, close, i, adj[i - 1] / ratio, adj[i])


def unshown_why(xr: dividend.ExReturns, group: list[dict], shown: str, found: bool) -> str:
    """A split held as not shown in the closes, in words: what is listed, the raw ex-date return and the one the
    write would leave, with their z when there is a scale (the planner, 12-23)."""
    what = ", ".join(f"{a['kind']} {_num(a.get('amount')) or 0.0:g}" for a in group)
    z = (lambda r: f" (z {xr.z(r):+.1f})") if xr.judged else (lambda r: "")
    said = ("the closes contradict it" if shown == dividend.CONTRADICTED
            else "the closes cannot tell and the history has no step at it")
    return (f"listed {what}: raw return {xr.r_raw:+.1%}{z(xr.r_raw)}, after the write {xr.r_new:+.1%}{z(xr.r_new)}"
            f"{'' if xr.judged else f' ({xr.n} stored returns, no scale)'}; {said}"
            + ("; the history carries it" if found and shown == dividend.CONTRADICTED else ""))


def _relist(s, store, t: str, day: date, due: list[dict], book: Book, log_fn) -> tuple[list[dict], dict]:
    """The carried split holds of `t` judged first from the name's own split list, read once (the planner and the
    reviewer, 12-23). Still listed at its ex-date: settled tonight on the list's ratio now (a corrected ratio or the
    same; the stored factor, the closes and the history decide as on its first night). A failed read: held as it
    stood. Not listed, ABSENT_NIGHTS nights running, from lists really read: the hold ends, nothing written,
    recorded as withdrawn, only if the stored factor is flat at the ex-date with no split-sized step near it, or
    steps as listed on the session the list now names (the split was stored there); otherwise it stays held for a
    repair by hand. A payout of the same date goes back as due and takes the payout path tonight. A split the
    list now names on another date up to tonight, at any distance, that the stored factor does not carry and that
    is not carried itself, is judged there tonight, and the hold does not end on the night it is first judged, so
    it has its own outcome (applied, held or waiting) first. Returns tonight's due actions and the outcomes
    already settled, by ex-date."""
    mine = {ex: g for ex, g in by_ex(due).items() if (t, str(ex)) in book.relist}
    if not mine:
        return due, {}
    fixed: dict[date, Outcome] = {}
    own = _own_splits(s, t, min(mine) - timedelta(days=dividend.LIST_DAYS), log_fn)
    keep = [a for a in due if a["ex"] not in mine]
    rows = dividend.stored_rows(store, t)
    dates = list(rows["date"])
    for ex, g in sorted(mine.items()):
        e = book.relist[(t, str(ex))]
        n = nights(book.first_night(t, ex), day)
        tail = BY_HAND if n >= RETRY_SESSIONS else ""
        if own is None:
            log_fn(f"  {t} ex {ex}: its split list was not read; still held as it stood{tail}")
            keep.extend(g)
            fixed[ex] = Outcome(HELD, e.get("kind"), entry={"why": e.get("why")})
            continue
        if ex in own:
            was = math.prod(float(a["amount"]) for a in g if a["kind"] == "split")
            if abs(own[ex] / was - 1.0) > 1e-9:
                log_fn(f"  {t} ex {ex}: its split list now gives the split as {own[ex]:g} (was {was:g})")
            keep.extend(dict(a, amount=own[ex]) if a["kind"] == "split" else a for a in g)
            continue
        i = dates.index(ex) if ex in dates else None
        new = []
        for d in sorted(own):          # any distance, up to tonight (the planner's 12:56Z, the reviewer's 2, 13:21Z)
            if d == ex or d > day or not dates or d <= dates[0] or any(a["ex"] == d for a in keep) \
                    or (t, str(d)) in book.since:
                continue
            if d in dates and split_state(rows, d, [{"ex": d, "kind": "split", "amount": own[d]}]).verdict == ALREADY:
                continue               # a split already in the stored factor makes no new entry
            log_fn(f"  {t} ex {ex}: its split list now names the split ex {d} ({own[d]:g}); judged there tonight")
            keep.append({"ex": d, "kind": "split", "amount": own[d], "text": f"split {own[d]:g} (moved from {ex})"})
            new.append(d)
        absent = int(e.get("absent") or 0) + 1
        if absent < ABSENT_NIGHTS or new:
            # The hold's why, in the log only (the planner's Q4, 16:32Z): the pack's reason keeps its fixed words.
            why = f" ({e['why']})" if e.get("why") else ""
            log_fn(f"  {t} ex {ex}: its split list no longer names it (night {absent} of {ABSENT_NIGHTS}); still "
                   f"held{why}{tail}" + (f"; the split it now names ex {', '.join(map(str, new))} is settled first"
                                    if new and absent >= ABSENT_NIGHTS else ""))
            keep.extend(g)
            fixed[ex] = Outcome(HELD, e.get("kind"), entry={"why": e.get("why"), "absent": absent})
            continue
        sc = split_state(rows, ex, g) if i else None
        at = sc.near[0] if sc is not None and sc.near and sc.near[0] in own else None
        if sc is None or not (sc.verdict is None or at is not None):
            log_fn(f"  {t} ex {ex}: its split list no longer names it, but the stored factor steps at or near it; "
                   f"still held for a repair by hand (mca rebase)")
            keep.extend(g)
            fixed[ex] = Outcome(HELD, e.get("kind"), entry={"why": e.get("why"), "absent": absent})
            continue
        since = book.first_night(t, ex)
        w = {"actions": [_act(a) for a in g], "since": since, "nights": n}
        if at is not None:
            w["moved_to"] = str(at)
        book.withdrawn.setdefault(t, {})[str(ex)] = w
        pays = [a for a in g if a["kind"] != "split"]
        log_fn(f"  {t} ex {ex}: its split list has not named it for {absent} nights and the stored factor "
               + (f"steps as listed on {at}, where the list now names it" if at else "is flat there")
               + "; the listing is withdrawn; no longer held, nothing written"
               + ("; the payout of the same date is settled as a payout" if pays else ""))
        keep.extend(pays)
        if not pays:
            fixed[ex] = Outcome(WITHDRAWN)
    return keep, fixed


def settle(s, store, t: str, day: date, due: list[dict], h: pd.DataFrame, book: Book, log_fn
           ) -> list[tuple[dict, Outcome]]:
    """Every action due for `t` tonight, on the stored rows, oldest ex-date first (the planner's order: late rows
    are stored before this runs). Returns (the ex-date's actions, their outcome) per ex-date, every action of the
    date in the group (the reviewer's 2, 12-23); the caller records them. A split and a payout on one ex-date are
    one action: the split path with both factors. A carried split hold is judged first from the name's own split
    list (_relist)."""
    due, fixed = _relist(s, store, t, day, due, book, log_fn)
    groups = by_ex(due)
    listed = set(groups)
    splits = {ex for ex, g in groups.items() if any(a["kind"] == "split" for a in g)}
    ratios = {ex: math.prod(float(a["amount"]) for a in groups[ex] if a["kind"] == "split") for ex in splits
              if all(_num(a.get("amount")) for a in groups[ex] if a["kind"] == "split")}
    out, run = [], []

    def flush():
        if run:
            got = _payouts(s, store, t, day, list(run), h, book, log_fn, ratios)
            out.extend((g, got[ex]) for ex, g in run)
            run.clear()

    for ex, group in sorted(groups.items()):
        if ex in fixed:
            flush()
            out.append((group, fixed[ex]))
        elif ex in splits:
            flush()
            out.append((group, _split(s, store, t, day, ex, group, h, listed, splits, book, log_fn)))
        else:
            run.append((ex, group))
    flush()
    return out


def differs_after(store, t: str, day: date, due: list[dict], h: pd.DataFrame, s=None, log_fn=None
                  ) -> tuple[list[dict], int]:
    """The cross-check once the actions are settled: the history's factor against the stored rows, at dates no
    list names (a late payout told apart, late_payouts, given the settings `s`), and the history rows the store
    lacks."""
    rows = dividend.stored_rows(store, t)
    listed = {a["ex"] for a in due}
    splits = {a["ex"] for a in due if a["kind"] == "split"}
    steps = unexplained(rows, h, day, listed, splits)
    if s is not None:
        steps = late_payouts(s, t, rows, h, day, steps, splits, log_fn or (lambda *_: None))
    return steps, missing_rows(rows, h, day)


def late_check(history: pd.DataFrame, prev: date, prev2: date, pending_ex: set[date]) -> dict | None:
    """The history's own factor from the session before a late row's to the late row's: a step there that no
    pending action ex `prev` explains is recorded, never used (the planner's Q7: the history only detects)."""
    if prev in pending_ex:
        return None
    hh = history.copy()
    hh.index = pd.to_datetime(hh.index).date
    if prev not in hh.index or prev2 not in hh.index:
        return None
    vals = [_num(hh.at[prev2, "adj_close"]), _num(hh.at[prev2, "close"]), _num(hh.at[prev, "adj_close"]),
            _num(hh.at[prev, "close"])]
    if any(x is None for x in vals):
        return None
    q = (vals[0] / vals[1]) / (vals[2] / vals[3])
    if abs(q - 1.0) <= dividend.step_tolerance(*vals):
        return None
    return {"kind": "late row step", "date": str(prev), "ratio": round(q, 6)}


def lists_since(s, since: date, day: date, log_fn) -> dict[date, dict] | None:
    """A stale fund's retry (the planner's Q8): the split and dividend lists for every trading day from its first
    failed night to the night before tonight (two calls a day). None when one cannot be read."""
    from .data import eodhd
    from .data.http import SourceError

    out, x = {}, since
    while x < day:
        if clock.is_trading_day(x):
            try:
                out[x] = eodhd.corporate_actions(s.eodhd_key, x)
            except SourceError as e:
                log_fn(f"  the split and dividend list for {x} was not read ({e})")
                return None
        x += timedelta(days=1)
    return out


def quiet_differs(stored: pd.DataFrame, history: pd.DataFrame, since: date, day: date) -> list[dict]:
    """A stale industry fund no list names an action for from its first failed night `since` to tonight (the
    planner's D4, 12-23): the steps of the history's factor over the stored one dated on or after `since`, holes
    excepted, as in the cross-check. Empty: the two agree over the span, and the fund is ok again."""
    out = []
    for x in unexplained(stored, history, day, set()):
        if x["kind"] != "hole" and date.fromisoformat(x["date"]) >= since:
            out.append(x)
    return out


def unapplied(rows: pd.DataFrame, since: date, day: date, divs: dict[date, list[float | None]], splits: pd.DataFrame
              ) -> list[str]:
    """A stale industry fund beyond the retry cap (the planner's D4 as corrected, 12-23): every action its own lists
    name ex from `since` to `day` that the stored factor does not carry, in words. Payouts by dividend.carried,
    with a split of the same date by split_state. Empty: the stored rows carry every one. A provider that is late
    with a payout leaves its history and the stored rows agreeing without it, so the history alone cannot say."""
    acts = [{"ex": d, "kind": "dividend", "amount": x} for d, xs in divs.items() for x in xs]
    for d, x in zip(splits.index, splits["split"] if "split" in splits.columns else [], strict=False):
        acts.append({"ex": pd.Timestamp(d).date(), "kind": "split", "amount": basis._split_factor(x)})
    ratios = {a["ex"]: a["amount"] for a in acts if a["kind"] == "split" and a["amount"]}  # its own splits (B)
    dates = list(rows["date"])
    out = []
    for ex, g in sorted(by_ex([a for a in acts if since <= a["ex"] <= day]).items()):
        what = ", ".join(f"{a['kind']} {a['amount']:g}" if a["amount"] is not None else f"{a['kind']} (no amount)"
                         for a in g)
        if any(a["amount"] is None for a in g):
            out.append(f"{what} ex {ex}: no amount listed")
        elif ex not in dates or dates.index(ex) == 0 or _num(rows.at[dates.index(ex) - 1, "close"]) is None:
            out.append(f"{what} ex {ex}: no stored row there with a close before it")
        elif any(a["kind"] == "split" for a in g):
            if split_state(rows, ex, g).verdict != ALREADY:
                out.append(f"{what} ex {ex}: not in the stored factor")
        else:
            xs = [float(a["amount"]) for a in g]
            v = dividend.carried(rows, ex, sum(xs), divs, ratios).verdict
            if v != dividend.ALREADY:
                out.append(f"{what} ex {ex}: not in the stored factor ({v or 'no step there'})")
    return out


def board_ok(o: Outcome) -> bool:
    """An industry fund's re-fetch counts as done (its record ok) on these outcomes."""
    return o.status in (WRITTEN, ALREADY, WITHIN, FULL, NOTHING)
