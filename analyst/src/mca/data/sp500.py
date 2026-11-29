"""The sector and index-weight lookup table.

EODHD's EOD + Intraday plan has no sector tags, so they come from the S&P
500 member list (GICS sector and sub-industry), and the weights from the SPY
fund's published daily holdings. Refresh monthly; sectors rarely change.
"""

from __future__ import annotations

import io

import pandas as pd

from . import http

MEMBERS_URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
SPY_HOLDINGS_URL = ("https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/"
                    "holdings-daily-us-en-spy.xlsx")


def to_eodhd(symbol: str) -> str:
    """'BRK.B' -> 'BRK-B' (EODHD and Finnhub use a hyphen for share classes)."""
    return str(symbol).strip().upper().replace(".", "-")


def parse_members(html: str) -> pd.DataFrame:
    tables = pd.read_html(io.StringIO(html), attrs={"id": "constituents"})
    t = tables[0]
    df = pd.DataFrame({
        "ticker": t["Symbol"].map(to_eodhd),
        "name": t["Security"],
        "sector": t["GICS Sector"],
        "industry": t["GICS Sub-Industry"],
    })
    return df.drop_duplicates("ticker").set_index("ticker")


def parse_holdings(xlsx: bytes) -> pd.Series:
    """Ticker -> weight (fraction) from the SPY holdings file."""
    raw = pd.read_excel(io.BytesIO(xlsx), header=None)
    header_row = next(i for i, row in raw.iterrows()
                      if {"Ticker", "Weight"} <= {str(v).strip() for v in row.values})
    df = raw.iloc[header_row + 1:].copy()
    df.columns = [str(c).strip() for c in raw.iloc[header_row].values]
    df = df[df["Ticker"].notna() & pd.to_numeric(df["Weight"], errors="coerce").notna()]
    w = pd.Series(pd.to_numeric(df["Weight"]).to_numpy() / 100.0, index=df["Ticker"].map(to_eodhd))
    w = w[~w.index.isin(["-", "CASH_USD", "NAN"])]
    return w.groupby(level=0).sum()


def build() -> pd.DataFrame:
    members = parse_members(http.get(MEMBERS_URL, expect="text"))
    try:
        weights = parse_holdings(http.get(SPY_HOLDINGS_URL, expect="bytes"))
        members["index_weight"] = weights.reindex(members.index)
    except http.SourceError:
        members["index_weight"] = float("nan")
    members["is_sp500"] = True
    return members
