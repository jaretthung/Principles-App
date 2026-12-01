"""News coverage by topic from GDELT's Global Knowledge Graph files (GKG 2.1), in place of the DOC API.

The DOC API refuses the runner (HTTP 429 every night). The same news is published as plain files, one GKG file
every 15 minutes (https://data.gdeltproject.org/gdeltv2/lastupdate.txt). Format, from GDELT's codebook
(https://data.gdeltproject.org/documentation/GDELT-Global_Knowledge_Graph_Codebook-V2.1.pdf, read 2026-12-01):
one tab-delimited record per line, 27 columns; V1THEMES (column 7) is the semicolon-delimited list of the
record's theme codes. Checked on a real file the same day (20261201023000.gkg.csv.zip: 987 records, all 27
columns).

A topic is counted by theme code, never by phrase: a record matches when it carries any of the topic's codes.
Every code in THEME_MAP is in GDELT's theme list
(https://data.gdeltproject.org/api/v2/guides/LOOKUP-GKGTHEMES.TXT, read 2026-12-01). A topic with no theme of
its own is listed in NOT_COVERED and never approximated.

Per UTC day, every 4th file is read (the file on each hour: 24 of 96). A topic's value is the share of the
records read that carry one of its codes, in percent. It is a share of GKG records, not of articles as the DOC
API's was, so the two are different measures. A day gets values only when at least MIN_FILES of its 24 files
were read; otherwise it is missing, never filled in.

Terms (https://www.gdeltproject.org/about.html, read 2026-12-01): "unlimited and unrestricted use ... any use
or redistribution of the data must include a citation to the GDELT Project and a link to this website
(https://www.gdeltproject.org/)." Any page that shows these numbers carries CITATION.
"""

from __future__ import annotations

import io
import zipfile
from datetime import date, datetime, timedelta

import pandas as pd
import requests

from . import http

BASE = "https://data.gdeltproject.org/gdeltv2/"     # lastupdate.txt lists http:// URLs; the same paths serve https
SOURCE = "gdelt_gkg"
# The pack's news `citation`: an object, never free text with a link in it; the url is always https.
CITATION = {"text": "The GDELT Project", "url": "https://www.gdeltproject.org/"}
N_COLS = 27
THEMES = 7                    # V1THEMES
EVERY = 4                     # read every 4th 15-minute file
SLOTS = 96 // EVERY           # 24 files a day
MIN_FILES = 20                # a day with fewer files read has no value
MAX_UNZIPPED = 1 << 30        # a GKG file is tens of MB; refuse anything near a gigabyte

THEME_MAP: dict[str, tuple[str, ...]] = {
    "inflation": ("ECON_INFLATION",),
    "federal_reserve": ("EPU_POLICY_FEDERAL_RESERVE",),
    "trade_policy": ("EPU_CATS_TRADE_POLICY", "ECON_TRADE_DISPUTE"),   # no tariff theme exists
    "oil_price": ("ECON_OILPRICE",),                                    # no oil-supply theme exists
    "debt_ceiling": ("EPU_CATS_DEBT_CEILING_GOV_SHUTDOWN",),
}
NOT_COVERED = ("recession", "export_controls", "taiwan", "ai_spending", "bank_stress")
# gdelt.TOPICS name -> the name here, where the theme measures something narrower than the old phrase query.
RENAMED = {"tariffs": "trade_policy", "oil_supply": "oil_price", "us_treasury_debt": "debt_ceiling"}


class Refused(http.SourceError):
    """GDELT refused a file (403 or 429): no further file is asked for this run."""


def slot_urls(day: date | str) -> list[str]:
    """The 24 files read for a UTC day: the one stamped on each hour."""
    d = pd.Timestamp(day).normalize().to_pydatetime()
    return [f"{BASE}{(d + timedelta(minutes=15 * EVERY * k)):%Y%m%d%H%M%S}.gkg.csv.zip" for k in range(SLOTS)]


def count_lines(lines, theme_map: dict[str, tuple[str, ...]] = THEME_MAP) -> tuple[int, dict[str, int]]:
    """Records read and, per topic, how many carry any of its codes. A line with too few columns is skipped."""
    want = {c: t for t, codes in theme_map.items() for c in codes}
    counts = dict.fromkeys(theme_map, 0)
    n = 0
    for line in lines:
        cols = line.rstrip("\r\n").split("\t")
        if len(cols) < N_COLS:
            continue
        n += 1
        # V1THEMES holds bare codes; strip any ",offset" defensively (that form belongs to V2ENHANCEDTHEMES).
        hit = {want[c] for c in (x.split(",")[0] for x in cols[THEMES].split(";")) if c in want}
        for t in hit:
            counts[t] += 1
    return n, counts


def read_zip(content: bytes):
    """The lines of the one file inside a GKG zip, streamed; refuses an oversized file."""
    z = zipfile.ZipFile(io.BytesIO(content))
    info = z.infolist()[0]
    if info.file_size > MAX_UNZIPPED:
        raise http.SourceError(f"GKG file {info.filename}: {info.file_size:,} bytes unzipped is too large")
    with z.open(info) as f:
        yield from io.TextIOWrapper(f, encoding="utf-8", errors="replace")


def fetch(url: str, timeout: float = 120) -> bytes | None:
    """A file's bytes; None when GDELT has no such file (404: a slot can be missing) or answers with a redirect,
    which is not followed. 403 or 429 is a refusal."""
    try:
        r = http.session().get(url, timeout=timeout, allow_redirects=False)
    except requests.RequestException as e:
        raise http.SourceError(f"GKG {url.rsplit('/', 1)[-1]}: {type(e).__name__}") from e
    if r.status_code == 404 or 300 <= r.status_code < 400:    # no file, or sent elsewhere: not followed
        return None
    if r.status_code in (403, 429):
        raise Refused(f"GDELT refused a GKG file (HTTP {r.status_code})")
    if r.status_code != 200:
        raise http.SourceError(f"GKG {url.rsplit('/', 1)[-1]}: HTTP {r.status_code}")
    return r.content


def day_counts(day, get=fetch, theme_map=THEME_MAP) -> dict:
    """{records, counts, files_read, files_missing} for one UTC day. A refusal propagates; any other failure on a
    file (network, a bad or encrypted zip, corrupt compressed data) makes that slot missing and counts none of
    its records."""
    records, counts, read, missing = 0, dict.fromkeys(theme_map, 0), 0, []
    for url in slot_urls(day):
        name = url.rsplit("/", 1)[-1]
        try:
            content = get(url)
            if content is None:
                missing.append(name)
                continue
            n, c = count_lines(read_zip(content), theme_map)
        except Refused:
            raise
        except Exception:  # noqa: BLE001 - any unreadable file (bad zip, encrypted member, corrupt data) is a missing slot
            missing.append(name)
            continue
        read += 1
        records += n
        for t, k in c.items():
            counts[t] += k
    return {"records": records, "counts": counts, "files_read": read, "files_missing": missing}


def shares(dc: dict) -> dict[str, float] | None:
    """Percent of the day's records per topic; None when too few files were read or no record was."""
    if dc["files_read"] < MIN_FILES or dc["records"] == 0:
        return None
    return {t: 100.0 * k / dc["records"] for t, k in dc["counts"].items()}


def foreign_sources(sources: dict[str, set[str]]) -> dict[str, list[str]]:
    """Stored 'news:' series with any source other than SOURCE, from Store.macro_sources("news:")."""
    return {k: sorted(v - {SOURCE}) for k, v in sorted(sources.items()) if set(v) - {SOURCE}}


def coverage(days, get=fetch, theme_map=THEME_MAP) -> pd.DataFrame:
    """date x topic frame of shares, stored as macro series 'news:<topic>' with source SOURCE.

    Same contract as gdelt.coverage: attrs["missing"] names topics with no value on the last day asked,
    attrs["refused"] holds GDELT's refusal (then no further file is asked). Also attrs["not_covered"] (topics
    with no theme code) and attrs["days"] (files read and missing per day). A day with too few files has no row.
    """
    rows, info, refused = {}, {}, None
    days = [pd.Timestamp(d).normalize() for d in ([days] if isinstance(days, str | date | datetime) else days)]
    for d in days:
        try:
            dc = day_counts(d, get, theme_map)
        except Refused as e:
            refused = str(e)
            break
        info[str(d.date())] = {"files_read": dc["files_read"], "files_missing": len(dc["files_missing"]),
                               "records": dc["records"]}
        s = shares(dc)
        if s is not None:
            rows[d] = s
    df = pd.DataFrame.from_dict(rows, orient="index", columns=list(theme_map)) if rows else pd.DataFrame(
        columns=list(theme_map))
    last = days[-1] if days else None
    df.attrs["missing"] = [t for t in theme_map if last is None or last not in df.index]
    df.attrs["refused"] = refused
    df.attrs["not_covered"] = list(NOT_COVERED)
    df.attrs["days"] = info
    return df
