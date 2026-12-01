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

The free Alpha Vantage key allows 25 calls a day, one call per company. `pick` chooses which names to ask
today: names with no stored Alpha Vantage row first, in ticker order, so repeated runs work through the list.
"""

from __future__ import annotations

import pandas as pd

from .data.earnhist import AV_SOURCE

WINDOW_DAYS = 5
PRIORITY = (AV_SOURCE, "sec_edgar")
AV_DAILY_CALLS = 25


def _earnings(df: pd.DataFrame | None) -> pd.DataFrame:
    if df is None or df.empty or "event_key" not in df.columns:
        return pd.DataFrame(columns=["event_key", "date", "source"])
    x = df[df["event_key"].astype(str).str.startswith("EARNINGS:")].copy()
    x["date"] = pd.to_datetime(x["date"]).dt.normalize()
    if "source" not in x.columns:
        x["source"] = None
    return x


def pick(tickers, stored: pd.DataFrame | None, limit: int = AV_DAILY_CALLS, source: str = AV_SOURCE) -> list[str]:
    """Up to `limit` names to fetch today: those with no stored row from `source`, in ticker order."""
    ev = _earnings(stored)
    done = set(ev.loc[ev["source"] == source, "event_key"].str.split(":", n=1).str[1])
    return [t for t in sorted(set(tickers)) if t not in done][:max(0, limit)]


def plan(fetched: pd.DataFrame, stored: pd.DataFrame | None, tickers,
         window_days: int = WINDOW_DAYS) -> tuple[pd.DataFrame, list[dict]]:
    """(rows to add, skipped rows with a reason). Nothing is written here."""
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


def summary(add: pd.DataFrame, skipped: list[dict], asked: list[str], errors: dict[str, str]) -> dict:
    """Per name: reports to add, the earliest, and the share with an estimate and with a timing."""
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
            "skipped_by_reason": reasons, "errors": errors,
            "no_reports": [t for t in asked if t not in names and t not in errors]}


def run(tickers, stored: pd.DataFrame | None, fetch, asof, limit: int = AV_DAILY_CALLS) -> tuple[pd.DataFrame, dict]:
    """Ask `fetch(ticker) -> rows` for today's names, then plan. A refused or failed call is reported, and after
    a refusal (Alpha Vantage's daily limit) no further name is asked. Returns (rows to add, summary)."""
    from .data import http
    from .data.earnhist import Refused

    asked, frames, errors = [], [], {}
    for t in pick(tickers, stored, limit):
        asked.append(t)
        try:
            frames.append(fetch(t))
        except Refused as e:
            errors[t] = str(e)
            break
        except http.SourceError as e:
            errors[t] = str(e)[:200]
    rows = [f for f in frames if f is not None and not f.empty]
    fetched = pd.concat(rows, ignore_index=True) if rows else pd.DataFrame()
    if not fetched.empty:
        fetched = fetched[pd.to_datetime(fetched["date"]) <= pd.Timestamp(asof)]
    add, skipped = plan(fetched, stored, tickers)
    return add, summary(add, skipped, asked, errors)
