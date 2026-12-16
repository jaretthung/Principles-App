"""EODHD, EOD + Intraday plan: daily prices, bulk closes, intraday bars, news.

Call costs on this plan (100,000 a day): one call per ticker history,
100+ for a whole-exchange bulk request.
"""

from __future__ import annotations

from datetime import date, datetime, time, timezone

import pandas as pd

from .. import clock
from . import http

BASE = "https://eodhd.com/api"
PRICE_COLS = ["open", "high", "low", "close", "adj_close", "volume"]


def _get(path: str, key: str, **params):
    if not key:
        raise http.SourceError("EODHD_API_KEY is not set")
    return http.get(f"{BASE}/{path}", {"api_token": key, "fmt": "json", **params})


def history(symbol: str, key: str, start: str | date | None = None, end: str | date | None = None) -> pd.DataFrame:
    """Daily bars for one symbol (e.g. 'SPY.US', 'VIX.INDX', 'EURUSD.FOREX', 'BTC-USD.CC')."""
    params = {}
    if start:
        params["from"] = str(start)
    if end:
        params["to"] = str(end)
    rows = _get(f"eod/{symbol}", key, **params)
    return _frame(rows)


def _frame(rows) -> pd.DataFrame:
    if not rows:
        return pd.DataFrame(columns=PRICE_COLS)
    df = pd.DataFrame(rows).rename(columns={"adjusted_close": "adj_close"})
    df["date"] = pd.to_datetime(df["date"])
    df = df.set_index("date").sort_index()
    for c in PRICE_COLS:
        if c not in df.columns:
            df[c] = pd.NA
    return df[PRICE_COLS].apply(pd.to_numeric, errors="coerce")


def bulk_last_day(key: str, day: str | date | None = None, exchange: str = "US", symbols: list[str] | None = None) -> pd.DataFrame:
    """Every symbol's bar for one day on an exchange, in one request.

    Returns a frame indexed by ticker (without the exchange suffix).
    """
    params = {}
    if day:
        params["date"] = str(day)
    if symbols:
        params["symbols"] = ",".join(symbols)
    rows = _get(f"eod-bulk-last-day/{exchange}", key, **params)
    if not rows:
        return pd.DataFrame(columns=["date", *PRICE_COLS])
    df = pd.DataFrame(rows).rename(columns={"adjusted_close": "adj_close", "code": "ticker"})
    df["date"] = pd.to_datetime(df["date"])
    df = df.set_index("ticker")
    return df[["date", *PRICE_COLS]].apply(lambda c: pd.to_numeric(c, errors="coerce") if c.name != "date" else c)


def dividends(symbol: str, key: str, start: str | date | None = None) -> pd.DataFrame:
    """Cash dividends by ex-date (index, ISO string) with the amount in `value`."""
    rows = _get(f"div/{symbol}", key, **({"from": str(start)} if start else {}))
    if not rows:
        return pd.DataFrame(columns=["value"])
    df = pd.DataFrame(rows)
    df["value"] = pd.to_numeric(df["value"], errors="coerce")
    return df.set_index("date")[["value"]].sort_index()


def splits(symbol: str, key: str, start: str | date | None = None) -> pd.DataFrame:
    """Splits by ex-date (index, ISO string) with the ratio as the provider writes it in `split` ("4.000000/1.000000").
    Raises SourceError on a reply without dates, so that a reader never takes it for "no splits"."""
    rows = _get(f"splits/{symbol}", key, **({"from": str(start)} if start else {}))
    if not rows:
        return pd.DataFrame(columns=["split"])
    if not isinstance(rows, list) or not all(isinstance(r, dict) and "date" in r for r in rows):
        raise http.SourceError(f"splits/{symbol}: a reply without dates")
    df = pd.DataFrame(rows)
    return df.set_index("date")[[c for c in ("split",) if c in df.columns]].sort_index()


def corporate_actions(key: str, day: str | date, exchange: str = "US") -> dict[str, pd.DataFrame]:
    """Splits and dividends with an ex-date of `day`. Any ticker in here needs its history re-fetched."""
    out = {}
    for kind in ("splits", "dividends"):
        rows = _get(f"eod-bulk-last-day/{exchange}", key, type=kind, date=str(day))
        out[kind] = pd.DataFrame(rows or [])
    return out


def intraday(symbol: str, key: str, day: str | date, interval: str = "5m") -> pd.DataFrame:
    """5-minute bars for one day, indexed by zone-less Eastern wall-clock start time (mca.clock)."""
    d = pd.Timestamp(day).date()
    start = datetime.combine(d, time(0), tzinfo=timezone.utc)
    end = datetime.combine(d, time(23, 59), tzinfo=timezone.utc)
    rows = _get(f"intraday/{symbol}", key, interval=interval, **{"from": int(start.timestamp()), "to": int(end.timestamp())})
    if not rows:
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
    df = pd.DataFrame(rows)
    df = df.assign(ts=clock.wallclock(df["timestamp"]).values).set_index("ts").sort_index()
    return df[["open", "high", "low", "close", "volume"]].apply(pd.to_numeric, errors="coerce")


def news(symbol: str | None, key: str, start: str | date, end: str | date, limit: int = 50, tag: str | None = None) -> pd.DataFrame:
    """Headlines with sentiment. Keeps link, title and a short summary, never article text."""
    params = {"from": str(start), "to": str(end), "limit": limit}
    if symbol:
        params["s"] = symbol
    if tag:
        params["t"] = tag
    rows = _get("news", key, **params)
    out = []
    for r in rows or []:
        sent = r.get("sentiment") or {}
        out.append({
            "published_at": pd.to_datetime(r.get("date"), utc=True),
            "title": r.get("title"), "link": r.get("link"),
            "symbols": r.get("symbols") or [], "tags": r.get("tags") or [],
            "summary": (r.get("content") or "")[:280],
            "polarity": sent.get("polarity"),
        })
    return pd.DataFrame(out)


def earnings_calendar(symbols: list[str], key: str, start: str | date, end: str | date | None = None):
    """EODHD's earnings calendar for the given symbols (e.g. 'AAPL.US'), raw JSON. Needs a plan with the
    calendar API; the read-only probe (earnprobe) reports what this plan serves."""
    params = {"symbols": ",".join(symbols), "from": str(start)}
    if end:
        params["to"] = str(end)
    return _get("calendar/earnings", key, **params)
