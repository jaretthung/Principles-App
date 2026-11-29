"""GDELT DOC 2.0: how much of world news coverage a topic gets, day by day.

The API searches a rolling three months, so the news-spike check compares
today with the last 30 days rather than with years of history.
"""

from __future__ import annotations

import json
import time

import pandas as pd

from . import http

URL = "https://api.gdeltproject.org/api/v2/doc/doc"
MIN_INTERVAL = 5.5  # GDELT asks for at most one request every 5 seconds
_last_call = 0.0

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
    global _last_call
    for attempt in range(3):
        wait = _last_call + MIN_INTERVAL - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        text = http.get(URL, {"query": query, "mode": "timelinevol", "format": "json", "timespan": timespan},
                        expect="text", retries=2)
        _last_call = time.monotonic()
        # Too-fast requests get a plain-text notice instead of JSON.
        if text.lstrip().startswith("{"):
            data = json.loads(text)
            break
    else:
        raise http.SourceError("GDELT kept asking to slow down")
    tl = (data or {}).get("timeline") or []
    if not tl:
        return pd.Series(dtype=float)
    pts = tl[0].get("data", [])
    s = pd.Series({pd.to_datetime(p["date"], format="%Y%m%dT%H%M%SZ"): float(p["value"]) for p in pts}, dtype=float)
    return s.groupby(s.index.normalize()).mean()


def coverage(topics: dict[str, str] | None = None) -> pd.DataFrame:
    """date x topic frame of coverage shares, stored as macro series 'news:<topic>'.

    A topic that still fails after its retries is left out, never filled in, and
    named in `attrs["missing"]`; after two failures in a row GDELT is refusing this
    address, so the rest are not tried and are named too. The day still runs: the
    news-spike check covers the topics that came back, and the pack's `news`
    section says which did not.
    """
    topics = topics or TOPICS
    out, missing, failures = {}, [], 0
    for name, q in topics.items():
        if failures >= 2:
            missing.append(name)
            continue
        try:
            out[name] = timeline(q)
            failures = 0
        except http.SourceError:
            failures += 1
            missing.append(name)
    df = pd.DataFrame(out)
    df.attrs["missing"] = missing
    return df
