"""Leads: timestamped headlines from news feeds, inputs only (the planner's (6), with the reviewer's limits).

Three feeds, each one call: Finnhub's general news (keyed, through data.http as the earnings calendar is), the
Fed's press and speeches RSS feeds (keyless; the standard library's XML parser), and eodhd.news() as it exists.
A feed that fails gives no leads and one log line, never an error.

Two uses, and no others:
  - hints to the research call: each lead's title and publisher, inside a block marked untrusted
    (request._leads_text); never to the write call or the check, never rendered, never a source;
  - a code time for a cited URL (fresh.derive): only on exact equality after fresh.lead_url, only to mark it
    fresh, and only the Fed's pubDate is authoritative (minute precision); a vendor's time is its claim (hour
    precision) and never outweighs a day signal from before the cut (stale wins).

A lead is {title, publisher, url, at (ISO, UTC), authoritative}.
"""

from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

import pandas as pd

from ..data import eodhd, http

log = logging.getLogger(__name__)

FINNHUB_NEWS = "https://finnhub.io/api/v1/news"
FED_FEEDS = ("https://www.federalreserve.gov/feeds/press_all.xml",
             "https://www.federalreserve.gov/feeds/speeches.xml")
FED = "Federal Reserve Board"
EODHD_SYMBOL = "SPY.US"   # eodhd.news needs a symbol or a tag; the market's own (as keycheck asks it)
MAX_LEADS = 40


def _iso(t) -> str | None:
    try:
        ts = pd.Timestamp(t)
    except (TypeError, ValueError):
        return None
    if pd.isna(ts):
        return None
    return (ts.tz_localize("UTC") if ts.tzinfo is None else ts.tz_convert("UTC")).isoformat()


def _lead(title, publisher, url, at, authoritative: bool) -> dict | None:
    if not (isinstance(url, str) and url.lower().startswith(("http://", "https://")) and title and at):
        return None
    return {"title": " ".join(str(title).split()), "publisher": " ".join(str(publisher or "").split()),
            "url": url.strip(), "at": at, "authoritative": authoritative}


def fed_items(xml: bytes | str) -> list[dict]:
    """The leads in one Fed RSS feed: each item's title, link and pubDate (authoritative, to the minute).
    As the server's bytes, so the parser reads the encoding itself: the feeds come as text/xml with no charset and a
    byte-order mark, which requests would decode as ISO-8859-1 (fetch)."""
    out = []
    for item in ET.fromstring(xml).iter("item"):
        pub = (item.findtext("pubDate") or "").strip()
        try:
            at = _iso(parsedate_to_datetime(pub)) if pub else None
        except (TypeError, ValueError):
            at = None
        lead = _lead(item.findtext("title"), FED, (item.findtext("link") or "").strip(), at, True)
        if lead:
            out.append(lead)
    return out


def finnhub_items(rows) -> list[dict]:
    """Finnhub /news rows: headline, source, url, and datetime (Unix seconds, the vendor's claim)."""
    out = []
    for r in rows or []:
        if not isinstance(r, dict):
            continue
        dt = r.get("datetime")
        at = _iso(pd.Timestamp(int(dt), unit="s", tz="UTC")) if isinstance(dt, (int, float)) and dt > 0 else None
        lead = _lead(r.get("headline"), r.get("source"), r.get("url"), at, False)
        if lead:
            out.append(lead)
    return out


def eodhd_items(df: pd.DataFrame) -> list[dict]:
    """eodhd.news rows: title, link and published_at (the vendor's claim)."""
    out = []
    for r in (df if df is not None else pd.DataFrame()).to_dict("records"):
        url = r.get("link")
        host = pd.Series([url]).str.extract(r"^https?://(?:www\.)?([^/]+)", expand=False).iloc[0] if url else None
        lead = _lead(r.get("title"), host if isinstance(host, str) else "", url, _iso(r.get("published_at")), False)
        if lead:
            out.append(lead)
    return out


def gather(feeds: dict, cut, now) -> list[dict]:
    """The leads from every feed's items, timed from the cut to `now`, each URL once (fresh.lead_url; the Fed's
    first), newest first, at most MAX_LEADS."""
    from .fresh import lead_url

    lo, hi = pd.Timestamp(cut).tz_convert("UTC"), pd.Timestamp(now).tz_convert("UTC")
    seen: dict[str, dict] = {}
    for items in feeds.values():
        for x in items:
            t = pd.Timestamp(x["at"])
            if not (lo <= t <= hi):
                continue
            k = lead_url(x["url"])
            if k not in seen or (x["authoritative"] and not seen[k]["authoritative"]):
                seen[k] = x
    return sorted(seen.values(), key=lambda x: x["at"], reverse=True)[:MAX_LEADS]


def fetch(settings, cut, now, say=None, counts: dict | None = None) -> list[dict]:
    """Every feed, each in its own try: a failure is one line (`say`, else the log) and no leads from it. `counts`
    gets how many leads each feed asked gave, before the cut and the dedupe (gather); None for one that failed."""
    say = say or log.warning
    feeds: dict[str, list[dict]] = {}

    def one(name: str, fn) -> None:
        try:
            feeds[name] = fn()
            n = len(feeds[name])
        except Exception as e:  # noqa: BLE001 - a lead feed never stops the edition
            say(f"  leads: {name} gave none ({type(e).__name__})")
            n = None
        if counts is not None:
            counts[name] = n

    if getattr(settings, "finnhub_key", None):
        one("finnhub", lambda: finnhub_items(http.get(FINNHUB_NEWS, {"category": "general",
                                                                     "token": settings.finnhub_key})))
    for url in FED_FEEDS:
        one(url.rsplit("/", 1)[-1], lambda url=url: fed_items(http.get(url, expect="bytes", retries=2)))
    if getattr(settings, "eodhd_key", None):
        day = pd.Timestamp(now).tz_convert("UTC").date()
        one("eodhd", lambda: eodhd_items(eodhd.news(EODHD_SYMBOL, settings.eodhd_key,
                                                    pd.Timestamp(cut).tz_convert("UTC").date(), day)))
    return gather(feeds, cut, now)
