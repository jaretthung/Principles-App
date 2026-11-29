"""Stooq: a free second source for the nightly price cross-check."""

from __future__ import annotations

import io

import pandas as pd

from . import http

URL = "https://stooq.com/q/d/l/"


def history(ticker: str) -> pd.Series:
    text = http.get(URL, {"s": f"{ticker.lower()}.us", "i": "d"}, expect="text")
    df = pd.read_csv(io.StringIO(text))
    if "Date" not in df.columns:
        raise http.SourceError(f"stooq returned no data for {ticker}")
    return pd.Series(df["Close"].to_numpy(dtype=float), index=pd.to_datetime(df["Date"]), name=ticker).sort_index()
