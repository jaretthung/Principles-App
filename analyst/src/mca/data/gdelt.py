"""GDELT DOC 2.0: how much of world news coverage a topic gets, day by day.

The API searches a rolling three months, so the news-spike check compares
today with the last 30 days rather than with years of history.
"""

from __future__ import annotations

import pandas as pd

from . import http

URL = "https://api.gdeltproject.org/api/v2/doc/doc"

# Topic name -> GDELT query. Edit freely; quotes make an exact phrase.
TOPICS = {
    "tariffs": "tariff OR tariffs",
    "federal_reserve": '"Federal Reserve" OR "Fed chair"',
    "inflation": "inflation",
    "recession": "recession",
    "export_controls": '"export controls" chips',
    "taiwan": "Taiwan China military",
    "ai_spending": '"AI spending" OR "capital expenditure" datacenter',
    "bank_stress": '"bank run" OR "bank failure"',
    "oil_supply": "OPEC OR \"oil supply\"",
    "us_treasury_debt": '"debt ceiling" OR "Treasury auction"',
}


def timeline(query: str, timespan: str = "3months") -> pd.Series:
    """Daily share of all monitored coverage (percent) that matches `query`."""
    data = http.get(URL, {"query": query, "mode": "timelinevol", "format": "json", "timespan": timespan})
    tl = (data or {}).get("timeline") or []
    if not tl:
        return pd.Series(dtype=float)
    pts = tl[0].get("data", [])
    s = pd.Series({pd.to_datetime(p["date"], format="%Y%m%dT%H%M%SZ"): float(p["value"]) for p in pts}, dtype=float)
    return s.groupby(s.index.normalize()).mean()


def coverage(topics: dict[str, str] | None = None) -> pd.DataFrame:
    """date x topic frame of coverage shares, stored as macro series 'news:<topic>'."""
    out = {}
    for name, q in (topics or TOPICS).items():
        try:
            out[name] = timeline(q)
        except http.SourceError:
            continue
    return pd.DataFrame(out)
