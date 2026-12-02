"""Deep earnings history for the backfill (earnbackfill.py): quarterly EPS, the estimate and the report's timing.

Finnhub's calendar is the nightly source, but its free tier serves "1 month of historical earnings and new
updates" (https://finnhub.io/docs/api/earnings-calendar, read 2026-12-01), so stored reports start in late 2026.
Older reports come from here, one source per row, labelled by source.

Alpha Vantage EARNINGS (https://www.alphavantage.co/documentation/, "Earnings History", read 2026-12-01):
"the annual and quarterly earnings (EPS) for the company of interest. Quarterly data also includes analyst
estimates and surprise metrics." One call per company returns its whole history (IBM's demo: 1996 on). Each
quarter has fiscalDateEnding, reportedDate, reportedEPS, estimatedEPS and reportTime ("pre-market" or
"post-market"). The free key allows 25 requests a day (https://www.alphavantage.co/support/) and is licensed
"for personal, non-commercial use" (https://www.alphavantage.co/terms_of_service/). The key is
ALPHAVANTAGE_API_KEY, an owner's step; nothing here runs without it.

Rows come out in finnhub.earnings()' shape, so the store and every reader take them as they are. The quarter is
named by its fiscal end date, never "Q3 2019": Alpha Vantage gives no fiscal quarter number, and a calendar
month is not a fiscal quarter for a company whose year ends in September.

Alpha Vantage also returns a row dated on a company's listing day (ARM 2023-09-14, PLTR 2020-09-30), which is not
an earnings release. The backfill does not write it, and readers leave out the ones already stored
(store.listing_cut, store.without_listing_rows).
"""

from __future__ import annotations

import math

import pandas as pd

from . import http

AV_URL = "https://www.alphavantage.co/query"
AV_SOURCE = "alphavantage"
AV_SOURCE_URL = "https://www.alphavantage.co/documentation/#earnings"
AV_TIMING = {"pre-market": "bmo", "post-market": "amc"}
# Alpha Vantage answers HTTP 200 with one of these keys instead of data. "Note" and "Information" are about the
# key (the daily limit, a bad key): no further call can succeed today. "Error Message" is about the call (an
# unknown symbol): the next name can still be asked.
AV_REFUSALS = ("Note", "Information")
AV_SYMBOL_ERROR = "Error Message"
COLUMNS = ["event_key", "name", "date", "time_et", "ticker", "actual", "expected", "unit", "source", "source_url"]


class Refused(http.SourceError):
    """Alpha Vantage refused the key (daily limit reached, bad key): no further call this run."""


class SymbolError(http.SourceError):
    """Alpha Vantage answered "Error Message" for this symbol: this name failed, the run goes on."""


def _num(x) -> float | None:
    """Alpha Vantage writes numbers as strings and a missing one as "None"."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def av_fetch(symbol: str, key: str | None) -> dict:
    """One EARNINGS call. The notice text is not kept: it can quote the key."""
    if not key:
        raise http.SourceError("ALPHAVANTAGE_API_KEY is not set")
    data = http.get(AV_URL, {"function": "EARNINGS", "symbol": symbol, "apikey": key}, retries=2)
    if not isinstance(data, dict):
        raise http.SourceError(f"Alpha Vantage: unexpected answer for {symbol}")
    for k in AV_REFUSALS:
        if k in data:
            raise Refused(f"Alpha Vantage refused {symbol} ({k})")
    if AV_SYMBOL_ERROR in data:
        raise SymbolError(f"Alpha Vantage has no earnings for {symbol} ({AV_SYMBOL_ERROR})")
    return data


def av_rows(data: dict, ticker: str, asof=None) -> pd.DataFrame:
    """Quarterly reports as calendar rows. A quarter with no report date, a report date after `asof`, or no
    reported EPS is left out: it is not a report yet. A missing estimate stays missing (no beat or miss)."""
    asof = pd.Timestamp(asof).normalize() if asof is not None else None
    out = []
    for q in (data or {}).get("quarterlyEarnings") or []:
        d = pd.to_datetime(q.get("reportedDate"), errors="coerce")
        act = _num(q.get("reportedEPS"))
        if pd.isna(d) or act is None or (asof is not None and d > asof):
            continue
        end = str(q.get("fiscalDateEnding") or "")[:10]
        out.append({
            "event_key": f"EARNINGS:{ticker}",
            "name": f"{ticker} earnings (quarter ended {end})" if end else f"{ticker} earnings",
            "date": d.normalize(), "time_et": AV_TIMING.get(str(q.get("reportTime") or "").lower()),
            "ticker": ticker, "actual": act, "expected": _num(q.get("estimatedEPS")), "unit": "EPS",
            "source": AV_SOURCE, "source_url": AV_SOURCE_URL,
        })
    return pd.DataFrame(out, columns=COLUMNS)
