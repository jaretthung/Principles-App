"""Backfill older company results into calendar_events, from data/earnhist.py (no model).

Rules (agreed with the planner, 2026-12-01):
- Tracked names only: the stocks passed in (the universe's stocks by default).
- Never touch a stored row. A fetched report is skipped when any stored EARNINGS:<ticker> row, from any source,
  is within WINDOW_DAYS of it: the same report can carry a slightly different date at another provider, and a
  second row for it would show the stock reporting twice. Writing is INSERT ... ON CONFLICT DO NOTHING
  (Store.insert_events_if_absent), so even a row this misses cannot overwrite one.
- One source per row, named in `source`. Beat or miss is derived only from a row's own actual and estimate,
  which come from the same provider (stats/earnings.direction); actuals from different sources are never
  compared with each other's estimates.
- When two sources offer the same report, the earlier source in PRIORITY wins (Alpha Vantage before SEC).
- Dry run by default: the report says what would be added and what was skipped, and why.
- No report dated on or before the session after the name's first stored price date (store.listing_cut). Alpha
  Vantage returns a row dated on the listing day, which is not an earnings release (ARM 2023-09-14, PLTR
  2020-09-30, REAL 2019-06-28, stored before this rule; every reader drops them, store.without_listing_rows).
  Such rows are counted per name under `listing_day_rows`, not as reports, in a dry run and a write alike.
- No report whose date is not confirmed (store.unconfirmed_earnings_mask, the planner 2026-12-03): dated on or
  before the quarter end it reports, for a name none of whose printed quarter ends, stored or fetched, is
  mid-month. Such rows are counted per name under `unconfirmed_date_rows` and never added; readers already leave
  out the ones stored before this rule.

The free Alpha Vantage key allows 25 calls a day, one call per company. `pick` chooses which names to ask:
names with no stored Alpha Vantage row, in a rotation that moves one name each day, so a name that errors or returns
nothing never blocks the others. An unknown symbol is that name's error and the run goes on; only a refusal of
the key (the daily limit) stops it. Reports newer than FINNHUB_HORIZON_DAYS are left to the nightly Finnhub job.
"""

from __future__ import annotations

import time

import pandas as pd

from .data.earnhist import AV_SOURCE

WINDOW_DAYS = 5
# Finnhub's free calendar serves "1 month of historical earnings and new updates", so the nightly job stores
# reports from about a month back. The backfill keeps only reports older than this, so the two never offer the
# same recent report (dated a day apart) and nothing waits on the nightly run's timing.
FINNHUB_HORIZON_DAYS = 35
PRIORITY = (AV_SOURCE, "sec_edgar")
AV_DAILY_CALLS = 25
# Seconds between calls. Alpha Vantage's support page gives the free key "25 API requests per day"
# (https://www.alphavantage.co/support/, read 2026-12-01) and states no per-second or per-minute figure for it
# (the documentation's per-minute figures, 150 to 1200, are for premium plans). The pause is a courtesy.
PAUSE = 1.2


def _earnings(df: pd.DataFrame | None) -> pd.DataFrame:
    if df is None or df.empty or "event_key" not in df.columns:
        return pd.DataFrame(columns=["event_key", "date", "source"])
    x = df[df["event_key"].astype(str).str.startswith("EARNINGS:")].copy()
    x["date"] = pd.to_datetime(x["date"]).dt.normalize()
    if "source" not in x.columns:
        x["source"] = None
    return x


def pick(tickers, stored: pd.DataFrame | None, limit: int = AV_DAILY_CALLS, source: str = AV_SOURCE,
         day=None, prefer=None) -> list[str]:
    """Up to `limit` names to fetch on `day`: those with no stored row from `source`, in ticker order, starting at
    a point that moves one name each day. Nothing is remembered between runs. Every pending name is first in line
    at least once every len(pending) days, so it is reached even when every run stops after its first call (the
    daily limit); a name that fails or returns nothing is not first again the next night."""
    ev = _earnings(stored)
    done = set(ev.loc[ev["source"] == source, "event_key"].str.split(":", n=1).str[1])
    todo = [t for t in sorted(set(tickers)) if t not in done]
    limit = max(0, limit)
    first = [t for t in todo if t in set(prefer or ())]           # e.g. names with Finnhub rows, for --compare
    rest = [t for t in todo if t not in set(first)]
    if not todo or limit == 0:
        return []
    if len(todo) <= limit:
        return first + rest
    if rest:
        start = pd.Timestamp(day if day is not None else "today").toordinal() % len(rest)
        rest = rest[start:] + rest[:start]
    return (first + rest)[:limit]


def listing_day_rows(fetched: pd.DataFrame, cut: dict | None) -> tuple[pd.DataFrame, dict[str, int]]:
    """(`fetched` without the rows dated on or before cut[ticker], how many each name lost). `cut` is
    store.listing_cut(): the session after each name's first stored price date."""
    if fetched is None or fetched.empty or not cut:
        return fetched, {}
    last = pd.to_datetime(fetched["ticker"].astype(str).map(cut))
    drop = (last.notna() & (pd.to_datetime(fetched["date"]).dt.normalize() <= last)).to_numpy()
    counts = fetched.loc[drop, "ticker"].astype(str).value_counts()
    return fetched[~drop], {str(t): int(n) for t, n in sorted(counts.items())}


def unconfirmed_date_rows(fetched: pd.DataFrame, stored: pd.DataFrame | None) -> tuple[pd.DataFrame, dict[str, int]]:
    """(`fetched` without the rows whose report date is not confirmed, how many each name lost). The mid-month test
    reads every printed quarter end of the name, stored and fetched (store.unconfirmed_earnings_mask)."""
    from .store import unconfirmed_earnings_mask

    if fetched is None or fetched.empty or "name" not in fetched.columns:
        return fetched, {}
    cols = ["event_key", "name", "date"]
    both = pd.concat([fetched.reindex(columns=cols), _earnings(stored).reindex(columns=cols)], ignore_index=True)
    drop = unconfirmed_earnings_mask(both)[:len(fetched)]
    counts = fetched.loc[drop, "ticker"].astype(str).value_counts()
    return fetched[~drop], {str(t): int(n) for t, n in sorted(counts.items())}


def plan(fetched: pd.DataFrame, stored: pd.DataFrame | None, tickers,
         window_days: int = WINDOW_DAYS) -> tuple[pd.DataFrame, list[dict]]:
    """(rows to add, skipped rows with a reason). Nothing is written here. Listing-day rows are taken out before
    (listing_day_rows)."""
    tickers = set(tickers)
    if fetched is None or fetched.empty:
        return pd.DataFrame(columns=list(fetched.columns) if fetched is not None else []), []
    f = fetched.copy()
    f["date"] = pd.to_datetime(f["date"]).dt.normalize()
    rank = {s: i for i, s in enumerate(PRIORITY)}
    f["_rank"] = f["source"].map(rank).fillna(len(PRIORITY))
    f = f.sort_values(["event_key", "_rank", "date"], kind="stable").reset_index(drop=True)
    have = _earnings(stored)
    by_key: dict[str, list[tuple[pd.Timestamp, str, str]]] = {}   # key -> (date, source, "stored" or "fetched")
    for k, d, s in zip(have["event_key"], have["date"], have["source"], strict=True):
        by_key.setdefault(k, []).append((d, str(s), "stored"))
    win = pd.Timedelta(days=window_days)
    keep, skipped = [], []
    for i, r in f.iterrows():
        base = {"ticker": r["ticker"], "date": str(r["date"].date()), "source": r["source"]}
        if r["ticker"] not in tickers:
            skipped.append({**base, "reason": "not a tracked name"})
            continue
        near = [x for x in by_key.get(r["event_key"], []) if abs(x[0] - r["date"]) <= win]
        if near:
            d, s, origin = min(near, key=lambda x: abs(x[0] - r["date"]))
            what = "a stored row from" if origin == "stored" else "this run's row from"
            skipped.append({**base, "reason": f"{what} {s} on {d.date()} (within {window_days} days)"})
            continue
        keep.append(i)
        by_key.setdefault(r["event_key"], []).append((r["date"], str(r["source"]), "fetched"))
    add = f.loc[keep].drop(columns="_rank").sort_values(["ticker", "date"]).reset_index(drop=True)
    return add, skipped


def summary(add: pd.DataFrame, skipped: list[dict], asked: list[str], errors: dict[str, str],
            listing: dict[str, int] | None = None, unconfirmed: dict[str, int] | None = None) -> dict:
    """Per name: reports to add, the earliest, and the share with an estimate and with a timing. `listing`: the
    listing-day rows each name returned (listing_day_rows), which are not reports and are never added.
    `unconfirmed`: the rows each name returned whose report date is not confirmed (unconfirmed_date_rows), never
    added."""
    names = {}
    for t, g in (add.groupby("ticker") if not add.empty else []):
        names[t] = {"reports": len(g), "first": str(g["date"].min().date()), "last": str(g["date"].max().date()),
                    "with_estimate": round(float(g["expected"].notna().mean()), 2),
                    "timed": round(float(g["time_et"].notna().mean()), 2)}
    reasons: dict[str, int] = {}
    for s in skipped:
        key = s["reason"].split(" on ")[0] if " on " in s["reason"] else s["reason"]
        reasons[key] = reasons.get(key, 0) + 1
    return {"asked": asked, "to_add": len(add), "names": names, "skipped": len(skipped),
            "skipped_by_reason": reasons, "listing_day_rows": dict(listing or {}),
            "unconfirmed_date_rows": dict(unconfirmed or {}), "errors": errors,
            "no_reports": [t for t in asked if t not in names and t not in errors]}


def fetch_many(names, fetch, pause: float = 0.0) -> tuple[pd.DataFrame, list[str], dict[str, str]]:
    """Ask `fetch(name) -> rows` for each name in order: (all rows, names asked, errors). A failed call (an
    unknown symbol, a network error) is that name's error; a refusal of the key (the daily limit) ends the asking."""
    from .data import http
    from .data.earnhist import Refused

    asked, frames, errors = [], [], {}
    for i, t in enumerate(names):
        if i and pause:
            time.sleep(pause)
        asked.append(t)
        try:
            frames.append(fetch(t))
        except Refused as e:
            errors[t] = str(e)
            break
        except http.SourceError as e:
            errors[t] = str(e)[:200]
    rows = [f for f in frames if f is not None and not f.empty]
    return (pd.concat(rows, ignore_index=True) if rows else pd.DataFrame()), asked, errors


def run(tickers, stored: pd.DataFrame | None, fetch, asof, limit: int = AV_DAILY_CALLS,
        today=None, pause: float = 0.0, cut: dict | None = None) -> tuple[pd.DataFrame, dict]:
    """Ask `fetch(ticker) -> rows` for the day's names, then plan. A failed call (an unknown symbol, a network
    error) is reported and the run goes on; after a refusal of the key (Alpha Vantage's daily limit) no further
    name is asked. Reports dated after `asof`, listing-day rows (`cut`, listing_day_rows) and rows whose report date
    is not confirmed (unconfirmed_date_rows) are left out. Returns (rows to add, summary)."""
    fetched, asked, errors = fetch_many(pick(tickers, stored, limit, day=today if today is not None else asof),
                                        fetch, pause)
    if not fetched.empty:
        fetched = fetched[pd.to_datetime(fetched["date"]) <= pd.Timestamp(asof)]
    fetched, listing = listing_day_rows(fetched, cut)
    fetched, unconfirmed = unconfirmed_date_rows(fetched, stored)
    add, skipped = plan(fetched, stored, tickers)
    return add, summary(add, skipped, asked, errors, listing, unconfirmed)
