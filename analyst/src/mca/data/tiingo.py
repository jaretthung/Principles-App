"""Tiingo end-of-day prices: the second source for single stocks and ETFs in `mca verify`.

Free tier, personal use: about 1,000 requests a day and 50 an hour, which is
plenty for verify's handful of tickers. The key goes in a header, never in
the URL, so it cannot end up in a logged address.
"""

from __future__ import annotations

from datetime import date

import pandas as pd

from . import http

BASE = "https://api.tiingo.com/tiingo/daily"


def history(ticker: str, key: str, start: str | date | None = None) -> pd.Series:
    """Adjusted closes (splits and dividends), indexed by date."""
    if not key:
        raise http.SourceError("TIINGO_API_KEY is not set")
    params = {"startDate": str(start)} if start else {}
    rows = http.get(f"{BASE}/{ticker.lower()}/prices", params, retries=2,
                    headers={"Authorization": f"Token {key}", "Content-Type": "application/json"})
    if not isinstance(rows, list) or not rows:
        raise http.SourceError(f"tiingo returned no data for {ticker}")
    df = pd.DataFrame(rows)
    idx = pd.to_datetime(df["date"], utc=True).dt.tz_localize(None).dt.normalize()
    col = "adjClose" if "adjClose" in df.columns else "close"
    return pd.Series(pd.to_numeric(df[col], errors="coerce").to_numpy(), index=idx, name=ticker).sort_index()
