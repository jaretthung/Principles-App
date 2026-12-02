"""Treasury.gov daily par yield curve. Usually posted by 6:00 pm ET the same day.

Where it is read from, in order (the planner, 2026-12-01, after the CSV and the XML feed both answered 404 for
every year on 12-01 while 11-30 had fetched fine):

1. the year's CSV (URL), as before;
2. the year's XML feed (XML_FEED), Treasury's documented API for the same table (developer-notice-xml-changes);
3. the daily XML file (DAILY_XML, also documented there): the current week only, so it is used for the run day
   alone, and only when it holds that day (daily_curve);
4. FRED's constant-maturity series (FRED_CURVE), in jobs.update_macro, stored under source "fred" with FRED's own
   dates. FRED usually posts a day late: a FRED curve dated before the run day never completes the day.

No source here scrapes the HTML table. Each frame carries its source in `attrs["source"]`.
"""

from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET

import pandas as pd

from . import http

URL = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all"
XML_FEED = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml"
DAILY_XML = "https://home.treasury.gov/sites/default/files/interest-rates/yield.xml"
SOURCE_URL = "https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics"
SOURCES = {"csv": "treasury", "xml": "treasury_xml", "daily": "treasury_daily_xml"}
MAX_PAGES = 12   # a year is one page today; the cap stops a feed that ignores `page` from looping

# Treasury column label -> series name. The FRED-style names match the long
# FRED histories, so the same-day Treasury value simply extends them.
COLUMNS = {
    "1 Mo": "UST_1M", "2 Mo": "UST_2M", "3 Mo": "DGS3MO", "6 Mo": "UST_6M", "1 Yr": "UST_1Y",
    "2 Yr": "DGS2", "3 Yr": "UST_3Y", "5 Yr": "UST_5Y", "7 Yr": "UST_7Y", "10 Yr": "DGS10",
    "20 Yr": "UST_20Y", "30 Yr": "DGS30",
}
# The XML element for each CSV column (BC_ = "bond curve"); 1.5 and 4 months have no stored series.
XML_COLUMNS = {
    "BC_1MONTH": "1 Mo", "BC_2MONTH": "2 Mo", "BC_3MONTH": "3 Mo", "BC_6MONTH": "6 Mo", "BC_1YEAR": "1 Yr",
    "BC_2YEAR": "2 Yr", "BC_3YEAR": "3 Yr", "BC_5YEAR": "5 Yr", "BC_7YEAR": "7 Yr", "BC_10YEAR": "10 Yr",
    "BC_20YEAR": "20 Yr", "BC_30YEAR": "30 Yr",
}
# FRED's daily constant-maturity series for the same tenors (H.15; FRED has no 2-month series).
FRED_CURVE = {
    "DGS1MO": "UST_1M", "DGS3MO": "DGS3MO", "DGS6MO": "UST_6M", "DGS1": "UST_1Y", "DGS2": "DGS2",
    "DGS3": "UST_3Y", "DGS5": "UST_5Y", "DGS7": "UST_7Y", "DGS10": "DGS10", "DGS20": "UST_20Y",
    "DGS30": "DGS30",
}


def parse(csv_text: str) -> pd.DataFrame:
    df = pd.read_csv(io.StringIO(csv_text))
    df["Date"] = pd.to_datetime(df["Date"], format="%m/%d/%Y")
    df = df.set_index("Date").sort_index()
    keep = {c: COLUMNS[c] for c in df.columns if c in COLUMNS}
    return df[list(keep)].rename(columns=keep).apply(pd.to_numeric, errors="coerce")


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _frame(rows: dict) -> pd.DataFrame:
    """{Timestamp: {csv column: value}} -> the same frame parse() makes."""
    df = pd.DataFrame.from_dict(rows, orient="index").sort_index()
    df.index.name = "Date"
    keep = {c: COLUMNS[c] for c in df.columns if c in COLUMNS}
    return df[list(keep)].rename(columns=keep).apply(pd.to_numeric, errors="coerce")


def parse_feed(xml_text: str) -> pd.DataFrame:
    """The XML feed (an Atom feed, one <entry> a day, its values in m:properties as d:NEW_DATE, d:BC_*)."""
    rows: dict = {}
    for entry in ET.fromstring(xml_text).iter():
        if _local(entry.tag) != "properties":
            continue
        vals = {_local(e.tag): (e.text or "").strip() for e in entry}
        if not vals.get("NEW_DATE"):
            continue
        rows[pd.Timestamp(vals["NEW_DATE"][:10])] = {c: vals[x] for x, c in XML_COLUMNS.items() if vals.get(x)}
    return _frame(rows)


def parse_daily(xml_text: str) -> pd.DataFrame:
    """The daily file (yield.xml): G_NEW_DATE blocks, NEW_DATE as MM-DD-YYYY, the values in G_BC_CAT."""
    rows: dict = {}
    for g in ET.fromstring(xml_text).iter("G_NEW_DATE"):
        when = (g.findtext("NEW_DATE") or "").strip()
        if not re.fullmatch(r"\d{2}-\d{2}-\d{4}", when):
            continue
        cat = g.find(".//G_BC_CAT")
        vals = {} if cat is None else {_local(e.tag): (e.text or "").strip() for e in cat}
        rows[pd.Timestamp(pd.to_datetime(when, format="%m-%d-%Y"))] = {
            c: vals[x] for x, c in XML_COLUMNS.items() if vals.get(x)}
    return _frame(rows)


# What a Treasury answer can raise when its content is not what the parsers expect (a malformed date, a missing
# column): each is the source failing, never a crash of the day's run (the reviewer, 2026-12-02).
BAD_ANSWER = (http.SourceError, ET.ParseError, ValueError, KeyError)


def _say(e: Exception) -> str:
    return str(e) if isinstance(e, http.SourceError) else f"{type(e).__name__}: {e}"


def _csv(year: int) -> pd.DataFrame:
    text = http.get(URL.format(year=year), {
        "type": "daily_treasury_yield_curve", "field_tdr_date_value": year, "page": "", "_format": "csv",
    }, expect="text")
    return parse(text)


def _feed(year: int) -> pd.DataFrame:
    frames, seen = [], set()
    for page in range(MAX_PAGES):
        df = parse_feed(http.get(XML_FEED, {"data": "daily_treasury_yield_curve", "field_tdr_date_value": year,
                                            "page": page}, expect="text"))
        new = df[~df.index.isin(seen)]
        if new.empty:
            break
        frames.append(new)
        seen.update(new.index)
    if not frames:
        raise http.SourceError(f"{XML_FEED} has no rows for {year}")
    return pd.concat(frames).sort_index()


def yield_curve(year: int) -> pd.DataFrame:
    """The year's curve: the CSV, or the XML feed when the CSV fails (attrs["source"] says which). Raises
    SourceError naming both when neither answers."""
    try:
        df = _csv(year)
        df.attrs["source"] = SOURCES["csv"]
        return df
    except BAD_ANSWER as e:
        first = e
    try:
        df = _feed(year)
    except BAD_ANSWER as e:
        raise http.SourceError(f"CSV: {_say(first)}; XML feed: {_say(e)}") from e
    df.attrs["source"] = SOURCES["xml"]
    return df


def daily_curve() -> pd.DataFrame:
    """The daily file: the current week's curve. The caller uses it only for a day it holds."""
    try:
        df = parse_daily(http.get(DAILY_XML, expect="text"))
    except ET.ParseError as e:
        raise http.SourceError(f"{DAILY_XML} is not XML: {e}") from e
    except (ValueError, KeyError) as e:   # a date or value code cannot read: the source failed, the run goes on
        raise http.SourceError(f"{DAILY_XML} could not be read: {_say(e)}") from e
    df.attrs["source"] = SOURCES["daily"]
    return df
