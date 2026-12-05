"""GDELT DOC 2.0: how much of world news coverage a topic gets, day by day.

The API searches a rolling three months, so the news-spike check compares
today with the last 30 days rather than with years of history.
"""

from __future__ import annotations

import json
import re
import time

import pandas as pd
import requests

from . import http

URL = "https://api.gdeltproject.org/api/v2/doc/doc"
MIN_INTERVAL = 5.5  # GDELT asks for at most one request every 5 seconds; every attempt, retries too, waits this
ATTEMPTS = 3
_last_call = 0.0
# The plain-text notice GDELT sends a too-fast (or refused) address: "Please limit requests to one every 5 seconds".
RATE_NOTICE = re.compile(r"limit requests|one every \d+ seconds", re.IGNORECASE)

# Topic name -> GDELT query. Edit freely; quotes make an exact phrase. A query with OR is sent in parentheses
# (GDELT requires them around OR'd terms), see query_text.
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


class RateLimited(http.SourceError):
    """GDELT sent its rate notice: this address is refused for now, so no other request is made this run."""


def query_text(q: str) -> str:
    """The query as sent: OR'd terms inside parentheses."""
    q = q.strip()
    if re.search(r"\bOR\b", q) and not (q.startswith("(") and q.endswith(")")):
        return f"({q})"
    return q


def _request(query: str, timespan: str) -> dict:
    """One request, spaced MIN_INTERVAL after the last one (whatever its outcome)."""
    global _last_call
    wait = _last_call + MIN_INTERVAL - time.monotonic()
    if wait > 0:
        time.sleep(wait)
    try:
        r = http.session().get(URL, params={"query": query_text(query), "mode": "timelinevol", "format": "json",
                                            "timespan": timespan}, timeout=60)
    except requests.RequestException as e:
        raise http.SourceError(f"GDELT: {type(e).__name__}") from e
    finally:
        _last_call = time.monotonic()
    body = (r.text or "").strip()
    if not body.startswith("{") and RATE_NOTICE.search(body):
        raise RateLimited(f"GDELT sent its rate notice (HTTP {r.status_code})")  # the body names a person: not kept
    if r.status_code == 429 or r.status_code >= 500:
        raise http.SourceError(f"GDELT answered {r.status_code}")
    if r.status_code >= 400:
        raise http.ClientError(f"GDELT answered {r.status_code}: {body[:200]}", status=r.status_code)
    if not body.startswith("{"):
        raise http.SourceError(f"GDELT answered with text, not JSON: {body[:120]}")
    return json.loads(body)


def timeline(query: str, timespan: str = "3months") -> pd.Series:
    """Daily share of all monitored coverage (percent) that matches `query`.

    Up to ATTEMPTS requests, each MIN_INTERVAL after the last. The rate notice or a 4xx ends the tries at once.
    """
    last: Exception | None = None
    for _ in range(ATTEMPTS):
        try:
            data = _request(query, timespan)
            break
        except (RateLimited, http.ClientError):
            raise
        except (http.SourceError, ValueError) as e:
            last = e
    else:
        raise http.SourceError(f"GDELT failed after {ATTEMPTS} attempts: {last}")
    tl = (data or {}).get("timeline") or []
    if not tl:
        return pd.Series(dtype=float)
    pts = tl[0].get("data", [])
    s = pd.Series({pd.to_datetime(p["date"], format="%Y%m%dT%H%M%SZ"): float(p["value"]) for p in pts}, dtype=float)
    return s.groupby(s.index.normalize()).mean()


def coverage(topics: dict[str, str] | None = None) -> pd.DataFrame:
    """date x topic frame of coverage shares, stored as macro series 'news:<topic>'.

    A topic that still fails after its retries is left out, never filled in, and
    named in `attrs["missing"]`. GDELT's rate notice means this address is refused:
    no further request is made and every remaining topic is named (with the notice
    in `attrs["refused"]`). After two failures in a row the rest are not tried
    either. The day still runs: the news-spike check covers the topics that came
    back, and the pack's `news` section says which did not.
    """
    topics = topics or TOPICS
    out, missing, failures, refused = {}, [], 0, None
    for name, q in topics.items():
        if refused or failures >= 2:
            missing.append(name)
            continue
        try:
            out[name] = timeline(q)
            failures = 0
        except RateLimited as e:
            refused = str(e)
            missing.append(name)
        except http.SourceError:
            failures += 1
            missing.append(name)
    df = pd.DataFrame(out)
    df.attrs["missing"] = missing
    df.attrs["refused"] = refused
    return df
