"""Re-base named instruments' stored adjusted closes on the provider's present basis, by hand (mca rebase).

The nightly re-fetch after a split or dividend runs once, on the ex-date night, and stores the provider's per-symbol
history as it is at that minute. When the provider has not yet carried the action into that history, the name stays
on the old basis with nothing to fetch it again (ADI, ex 2026-12-07; JNJ's row of 2026-11-23; the first real basis
runs, 2026-12-16). This is the one-time repair for such a name, designed with the planner and the reviewer
(2026-12-16):

- one bulk-file read at R and one per-symbol history read per name, at the nightly re-fetch's depth;
- a name is refused, and nothing of it written, unless (a) the provider's history at R agrees with the bulk file at
  R within basis.step_tolerance (otherwise the provider has not caught up, and a re-fetch would store the same old
  basis again) and (b) every raw close the history shares with the store agrees within rounding (a changed raw close
  is a data question, not a basis change);
- only the adjusted close of dates already stored changes: no date is added, and open, high, low, close, volume and
  source are written back as stored;
- nothing else is written: no pack, brief, first print or board, and no save of any day.

A dry run unless `write`. It prints, per name, the rows that change, their first and last date, the largest
|stored / provider - 1| and the stored one-day returns that change by more than RETURN_SHOWN.
"""

from __future__ import annotations

import math
from datetime import date

import pandas as pd

from . import basis, jobs
from .store import PRICE_COLS

RETURN_SHOWN = 1e-4     # a one-day return that changes by more than this is listed with its old and new value
SAME = 1e-12            # adjusted closes this close (relative) are the same value: float residue, not a change


def depth(ticker: str, meta: pd.DataFrame, today: date) -> date:
    """The first date the nightly re-fetch asks for (jobs.update_day): an industry fund from inception, a
    universe name 30 years back, any other 11."""
    if "asset_class" in meta.columns and str(meta.at[ticker, "asset_class"]) == jobs.INDUSTRY:
        return jobs.INDUSTRY_START
    in_uni = bool(meta.at[ticker, "in_universe"]) if "in_universe" in meta.columns and \
        pd.notna(meta.at[ticker, "in_universe"]) else False
    return date(today.year - (30 if in_uni else 11), 1, 1)


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def _rounding(a: float, b: float) -> float:
    """Half a unit in the last decimal of each value (basis.value_decimals), absolute, summed."""
    return 0.5 * 10.0 ** -basis.value_decimals(a, None) + 0.5 * 10.0 ** -basis.value_decimals(b, None)


def plan(stored: pd.DataFrame, fresh: pd.DataFrame, ref: date, bulk_at_ref: float | None) -> dict:
    """What re-basing one name would do. `stored`: its stored rows (PRICE_COLS); `fresh`: the provider's per-symbol
    history (eodhd.history: indexed by date, with close and adj_close); `bulk_at_ref`: the bulk file's adjusted close
    at `ref`. Returns {"refused": reason or None, "check": text, "rows": the stored rows with the new adjusted close
    (only those that change), "first", "last", "largest", "largest_date", "returns": [(date, old, new)],
    "unshared": stored dates the history lacks, "raw_checked": shared dates whose raw closes were compared}."""
    st = stored.assign(date=pd.to_datetime(stored["date"]).dt.date).sort_values("date").reset_index(drop=True)
    fr = fresh.copy()
    fr.index = pd.to_datetime(fr.index).date
    fr = fr[~pd.Index(fr.index).duplicated(keep="last")]
    out = {"refused": None, "check": "", "rows": st.iloc[0:0], "first": None, "last": None, "largest": 0.0,
           "largest_date": None, "returns": [], "unshared": 0, "raw_checked": 0}

    f_ref = _num(fr.at[ref, "adj_close"]) if ref in fr.index else None
    b_ref = _num(bulk_at_ref)
    if f_ref is None or b_ref is None:
        out["refused"] = (f"no {'row in the provider history' if f_ref is None else 'bulk-file row'} at R {ref}: "
                          "the basis cannot be checked")
        return out
    dev, tol = abs(f_ref / b_ref - 1), basis.step_tolerance(f_ref, b_ref)
    out["check"] = (f"at R {ref} the provider history {f_ref:.10g} and the bulk file {b_ref:.10g} "
                    f"(|ratio - 1| {dev:.1e}, tolerance {tol:.1e})")
    if dev > tol:
        out["refused"] = (f"the provider history is not on the bulk file's basis at R {ref} ({f_ref:.10g} against "
                          f"{b_ref:.10g}, |ratio - 1| {dev:.1e} above {tol:.1e}): a re-fetch now would store the old "
                          "basis again")
        return out

    shared = st[st["date"].isin(fr.index)]
    out["unshared"] = len(st) - len(shared)
    bad = []
    for d, c in zip(shared["date"], shared["close"], strict=True):
        a, b = _num(c), _num(fr.at[d, "close"])
        if a is None or b is None:
            continue
        out["raw_checked"] += 1
        if abs(a - b) > _rounding(a, b) + 1e-9:
            bad.append((d, a, b))
    if bad:
        shown = "; ".join(f"{d} stored {a:.10g}, provider {b:.10g}" for d, a, b in bad[:5])
        out["refused"] = (f"{len(bad)} raw close{'s' if len(bad) != 1 else ''} differ from the provider's beyond "
                          f"rounding ({shown}{'; ...' if len(bad) > 5 else ''}): a data question, not a basis change")
        return out

    old = pd.to_numeric(st["adj_close"], errors="coerce")
    new = old.copy()
    for i, d in enumerate(st["date"]):
        v = _num(fr.at[d, "adj_close"]) if d in fr.index else None
        if v is not None:
            new.iloc[i] = v
    changed = new.notna() & (old.isna() | ((new - old).abs() > SAME * old.abs().clip(lower=1.0)))
    rows = st[changed].copy()
    rows["adj_close"] = new[changed]
    rows["date"] = pd.to_datetime(rows["date"])
    out["rows"] = rows[PRICE_COLS]
    if changed.any():
        dates = st.loc[changed, "date"]
        out["first"], out["last"] = dates.iloc[0], dates.iloc[-1]
        ratio = (old[changed] / new[changed] - 1).abs()
        if ratio.notna().any():
            j = ratio.idxmax()
            out["largest"], out["largest_date"] = float(ratio[j]), st.at[j, "date"]
        r_old, r_new = old / old.shift(1) - 1, new / new.shift(1) - 1
        moved = (r_new - r_old).abs() > RETURN_SHOWN
        out["returns"] = [(st.at[i, "date"], float(r_old[i]), float(r_new[i])) for i in st.index[moved.fillna(False)]]
    return out


def run(s, store, names: list[str], ref: date, write: bool = False, max_calls: int = 20, out=print) -> int:
    """mca rebase: exit 0 when every name was re-based (or, in a dry run, would be) or needed nothing; 1 when any
    was refused or not read, or when the command refused before asking (an unknown name, too many calls)."""
    from .data import eodhd
    from .data.http import SourceError

    meta = store.instruments(industry=True)
    unknown = [t for t in names if t not in meta.index or jobs.exchange(t) != "US"]
    planned = 1 + len(names)
    out(f"planned EODHD calls: {planned} (1 bulk-file read for R {ref}; {len(names)} per-symbol histories); "
        f"--max-calls {max_calls}")
    if unknown:
        out(f"::error::rebase refused: not a stored US instrument: {', '.join(unknown)}; nothing was asked")
        return 1
    if planned > max_calls:
        out(f"::error::rebase refused: {planned} calls planned, more than --max-calls {max_calls}; nothing was asked")
        return 1
    try:
        bulk = eodhd.bulk_last_day(s.eodhd_key, ref)
    except SourceError as e:
        out(f"::error::rebase refused: the bulk file for R {ref} was not read ({e}); nothing was written")
        return 1
    bulk = bulk[~bulk.index.duplicated(keep="first")]
    dated = bulk[pd.to_datetime(bulk["date"]).dt.date == ref] if not bulk.empty else bulk
    today = jobs.today_et()
    plans: dict[str, dict] = {}
    failed = False
    for t in names:
        first = depth(t, meta, today)
        try:
            fresh = eodhd.history(jobs.symbol(t), s.eodhd_key, first)
        except SourceError as e:
            out(f"{t}: refused: the provider history was not read ({e})")
            failed = True
            continue
        stored = store.price_rows([t], first.isoformat(), today.isoformat())
        p = plan(stored, fresh, ref, dated.at[t, "adj_close"] if t in dated.index else None)
        if p["refused"]:
            out(f"{t}: refused: {p['refused']}")
            failed = True
            continue
        plans[t] = p
        n = len(p["rows"])
        span = f", {p['first']} to {p['last']}" if n else ""
        big = f"; largest |stored / provider - 1| {p['largest']:.2e} at {p['largest_date']}" if n else ""
        out(f"{t}: {n} row{'s' if n != 1 else ''} change{span}{big}; {p['check']}; raw closes agree on "
            f"{p['raw_checked']} shared dates; {p['unshared']} stored dates the history lacks, left as they are")
        if p["returns"]:
            out(f"  one-day returns that change by more than {RETURN_SHOWN:g}: "
                + "; ".join(f"{d} {o:+.4%} to {w:+.4%}" for d, o, w in p["returns"]))
    rows = [p["rows"] for p in plans.values() if len(p["rows"])]
    total = sum(len(r) for r in rows)
    if not write:
        which = ", ".join(t for t, p in plans.items() if len(p["rows"])) or "none"
        out(f"dry run: nothing was written; --write would change {total} adjusted closes of {len(rows)} "
            f"name{'s' if len(rows) != 1 else ''} ({which})")
        return 1 if failed else 0
    if rows:
        store.upsert_prices(pd.concat(rows, ignore_index=True))
    after = store.price_rows(sorted(plans), ref.isoformat(), ref.isoformat()) if plans else pd.DataFrame()
    at_ref = {x["ticker"]: x["adj_close"] for x in after.to_dict("records")} if len(after) else {}
    out(f"written: {total} adjusted closes of {len(rows)} name{'s' if len(rows) != 1 else ''} in prices_daily; "
        "nothing else")
    for t in plans:
        b = dated.at[t, "adj_close"] if t in dated.index else None
        out(f"  {t} at R {ref}: stored {_fmt(at_ref.get(t))}, bulk file {_fmt(b)}")
    return 1 if failed else 0


def _fmt(x) -> str:
    v = _num(x)
    return f"{v:.10g}" if v is not None else "none"
