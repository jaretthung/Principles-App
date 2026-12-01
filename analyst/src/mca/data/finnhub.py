"""Finnhub free tier: the earnings calendar (60 calls a minute, personal use)."""

from __future__ import annotations

from datetime import date

import pandas as pd

from . import http

BASE = "https://finnhub.io/api/v1"
# Finnhub's hour codes map onto the event log's timing words.
HOUR = {"bmo": "bmo", "amc": "amc", "dmh": "12:00"}


def earnings(key: str, start: str | date, end: str | date, symbols: set[str] | None = None,
             symbol: str | None = None) -> pd.DataFrame:
    """The earnings calendar from start to end. `symbol` asks Finnhub for one name only (the whole market's
    calendar for a long window can come back cut short); `symbols` filters the answer here."""
    if not key:
        raise http.SourceError("FINNHUB_API_KEY is not set")
    params = {"from": str(start), "to": str(end), "token": key}
    if symbol:
        params["symbol"] = symbol
    data = http.get(f"{BASE}/calendar/earnings", params)
    out = []
    for r in data.get("earningsCalendar", []):
        sym = (r.get("symbol") or "").replace(".", "-")
        if symbols and sym not in symbols:
            continue
        out.append({
            "event_key": f"EARNINGS:{sym}", "name": f"{sym} earnings (Q{r.get('quarter')} {r.get('year')})",
            "date": pd.Timestamp(r["date"]), "time_et": HOUR.get(r.get("hour") or ""),
            "ticker": sym, "actual": r.get("epsActual"), "expected": r.get("epsEstimate"),
            "unit": "EPS", "source": "finnhub", "source_url": "https://finnhub.io/docs/api/earnings-calendar",
        })
    return pd.DataFrame(out)
