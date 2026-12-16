"""Re-base named instruments' stored adjusted closes on the provider's present basis, by hand (mca rebase).

The nightly re-fetch after a split or dividend runs once, on the ex-date night, and stores the provider's per-symbol
history as it is at that minute. When the provider has not yet carried the action into that history, the name stays
on the old basis with nothing to fetch it again (ADI, ex 2026-12-07; JNJ's row of 2026-11-23; the first real basis
runs, 2026-12-16). This is the one-time repair for such a name, designed with the planner and the reviewer
(2026-12-16):

- run only as a Manual tasks run, never while a Daily close is running or queued (the workflow's concurrency group
  queues the two behind each other; the reviewer's ruling, 2026-12-16);
- per name, the provider's dividend and split lists after R (two calls), one per-symbol history read at the nightly
  re-fetch's depth, and one bulk-file read at R and at the session before each listed ex-date after R (shared
  between names);
- a name is refused, and nothing of it written, unless (a) the provider's history agrees with the bulk file within
  basis.step_tolerance at R and at the session before each ex-date its lists name after R, up to today (at R a
  whole-history miss shows; a stale tail like JNJ's shows only on the session before its ex-date; otherwise the
  provider has not caught up, and a re-fetch would store the same old basis again) and (b) every raw close the
  history shares with the store agrees within rounding (a changed raw close is a data question, not a basis change);
- only the adjusted close of dates already stored changes: no date is added, and open, high, low, close, volume and
  source are written back as stored;
- nothing else is written: no pack, brief, first print or board, and no save of any day.

A dry run unless `write`. It prints, per name, the rows that change, their first and last date, the largest
|stored / provider - 1| and the stored one-day returns that change by more than RETURN_SHOWN; then each saved pack
day on which such a return falls. Those packs are not rewritten (packs are write-once); the planner decides whether
they are noted.
"""

from __future__ import annotations

import math
from datetime import date, timedelta

import pandas as pd

from . import basis, clock, jobs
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


def listed_ex_dates(ticker: str, key: str, ref: date, today: date) -> list[date]:
    """The ex-dates after `ref`, up to `today`, in the provider's dividend and split lists for one name (two calls)."""
    from .data import eodhd

    sym, start = jobs.symbol(ticker), ref + timedelta(days=1)
    got = {pd.Timestamp(x).date() for f in (eodhd.dividends(sym, key, start), eodhd.splits(sym, key, start))
           for x in f.index}
    return sorted(e for e in got if ref < e <= today)


def plan(stored: pd.DataFrame, fresh: pd.DataFrame, ref: date, bulk_at_ref: float | None,
         also: list[tuple[date, date, float | None]] | None = None) -> dict:
    """What re-basing one name would do. `stored`: its stored rows (PRICE_COLS); `fresh`: the provider's per-symbol
    history (eodhd.history: indexed by date, with close and adj_close); `bulk_at_ref`: the bulk file's adjusted close
    at `ref`; `also`: (the session before a listed ex-date, that ex-date, the bulk file's adjusted close there), each
    checked as R is. Returns {"refused": reason or None, "check": text, "rows": the stored rows with the new adjusted close
    (only those that change), "first", "last", "largest", "largest_date", "returns": [(date, old, new)],
    "unshared": stored dates the history lacks, "raw_checked": shared dates whose raw closes were compared}. A name is
    refused when a stored date on or before the last changed one has no usable adjusted close in the history: it
    would keep the old basis between re-based rows (the reviewer, 2026-12-16); such a date after the last change is
    harmless and left as it is."""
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
    for d, e, b in also or []:
        where = f"{d}, the session before ex-date {e}"
        f_d, b_d = (_num(fr.at[d, "adj_close"]) if d in fr.index else None), _num(b)
        if f_d is None or b_d is None:
            out["refused"] = (f"no {'row in the provider history' if f_d is None else 'bulk-file row'} at {where}: "
                              "the basis cannot be checked there")
            return out
        dev, tol = abs(f_d / b_d - 1), basis.step_tolerance(f_d, b_d)
        if dev > tol:
            out["refused"] = (f"the provider history is not on the bulk file's basis at {where} ({f_d:.10g} against "
                              f"{b_d:.10g}, |ratio - 1| {dev:.1e} above {tol:.1e}): a stale tail; a re-fetch now "
                              "would store it again")
            return out
        out["check"] += f"; at {where}, |ratio - 1| {dev:.1e}"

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
    gaps = []                                   # stored dates the history gives no usable adjusted close for
    for i, d in enumerate(st["date"]):
        v = _num(fr.at[d, "adj_close"]) if d in fr.index else None
        if v is not None:
            new.iloc[i] = v
        else:
            gaps.append(d)
    changed = new.notna() & (old.isna() | ((new - old).abs() > SAME * old.abs().clip(lower=1.0)))
    if changed.any():
        last = st.loc[changed, "date"].iloc[-1]
        held = [d for d in gaps if d <= last]   # one left on the old basis between re-based rows: false returns
        if held:
            shown = ", ".join(map(str, held[:10])) + (", ..." if len(held) > 10 else "")
            out["refused"] = (f"{len(held)} stored date{'s' if len(held) != 1 else ''} on or before the last "
                              f"changed date {last} {'have' if len(held) != 1 else 'has'} no usable adjusted close in "
                              f"the provider history ({shown}): {'they' if len(held) != 1 else 'it'} would keep the "
                              "old basis between re-based rows")
            return out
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
    planned = 1 + 3 * len(names)
    out(f"planned EODHD calls: {planned} (1 bulk-file read for R {ref}; {len(names)} per-symbol histories; "
        f"{2 * len(names)} per-symbol dividend and split lists after R), and 1 bulk-file read per further session "
        f"before a listed ex-date; --max-calls {max_calls}")
    if unknown:
        out(f"::error::rebase refused: not a stored US instrument: {', '.join(unknown)}; nothing was asked")
        return 1
    if planned > max_calls:
        out(f"::error::rebase refused: {planned} calls planned, more than --max-calls {max_calls}; nothing was asked")
        return 1
    today = jobs.today_et()
    failed = False
    listed: dict[str, list[date]] = {}
    for t in names:
        try:
            listed[t] = listed_ex_dates(t, s.eodhd_key, ref, today)
        except SourceError as e:
            out(f"{t}: refused: the provider's dividend and split lists were not read ({e})")
            failed = True
    before = {t: [(clock.previous_trading_day(e), e) for e in ex] for t, ex in listed.items()}
    further = sorted({d for pairs in before.values() for d, _ in pairs} - {ref})
    if planned + len(further) > max_calls:
        out(f"::error::rebase refused: the lists name {len(further)} further session{'s' if len(further) != 1 else ''}"
            f" to check ({', '.join(map(str, further))}), {planned + len(further)} calls in all, more than "
            f"--max-calls {max_calls}; nothing more was asked and nothing was written")
        return 1
    dated: dict[date, pd.DataFrame | None] = {}
    for d in [ref, *further]:
        try:
            bulk = eodhd.bulk_last_day(s.eodhd_key, d)
        except SourceError as e:
            if d == ref:
                out(f"::error::rebase refused: the bulk file for R {ref} was not read ({e}); nothing was written")
                return 1
            out(f"the bulk file for {d} was not read ({e}): the names it checks are refused")
            dated[d] = None
            continue
        bulk = bulk[~bulk.index.duplicated(keep="first")]
        dated[d] = bulk[pd.to_datetime(bulk["date"]).dt.date == d] if not bulk.empty else bulk

    def at(d, t):
        f = dated.get(d)
        return f.at[t, "adj_close"] if f is not None and t in f.index else None

    plans: dict[str, dict] = {}
    for t, ex_dates in listed.items():
        first = depth(t, meta, today)
        try:
            fresh = eodhd.history(jobs.symbol(t), s.eodhd_key, first)
        except SourceError as e:
            out(f"{t}: refused: the provider history was not read ({e})")
            failed = True
            continue
        stored = store.price_rows([t], first.isoformat(), today.isoformat())
        also = [(d, e, at(d, t)) for d, e in before[t] if d != ref]
        p = plan(stored, fresh, ref, at(ref, t), also)
        if p["refused"]:
            out(f"{t}: refused: {p['refused']}")
            failed = True
            continue
        plans[t] = p
        n = len(p["rows"])
        span = f", {p['first']} to {p['last']}" if n else ""
        big = f"; largest |stored / provider - 1| {p['largest']:.2e} at {p['largest_date']}" if n else ""
        ex = ", ".join(map(str, ex_dates)) or "none"
        out(f"{t}: {n} row{'s' if n != 1 else ''} change{span}{big}; {p['check']}; listed ex-dates after R: {ex}; "
            f"raw closes agree on {p['raw_checked']} shared dates; {p['unshared']} stored dates the history lacks, "
            "left as they are")
        if p["returns"]:
            out(f"  one-day returns that change by more than {RETURN_SHOWN:g}: "
                + "; ".join(f"{d} {o:+.4%} to {w:+.4%}" for d, o, w in p["returns"]))
    saved = set(store.saved_days()) if plans else set()
    packs: dict[date, list[str]] = {}
    for t, p in plans.items():
        for d, _, _ in p["returns"]:
            if d in saved:
                packs.setdefault(d, []).append(t)
    out(f"saved pack days whose one-day return from the stored adjusted closes would change by more than "
        f"{RETURN_SHOWN:g}: " + ("; ".join(f"{d} ({', '.join(ts)})" for d, ts in sorted(packs.items())) or "none")
        + "; no pack is rewritten")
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
        out(f"  {t} at R {ref}: stored {_fmt(at_ref.get(t))}, bulk file {_fmt(at(ref, t))}")
    return 1 if failed else 0


def _fmt(x) -> str:
    v = _num(x)
    return f"{v:.10g}" if v is not None else "none"
