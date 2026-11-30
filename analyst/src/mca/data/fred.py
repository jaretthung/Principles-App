"""FRED: macro series with long history, and the economic release calendar."""

from __future__ import annotations

from datetime import date

import pandas as pd

from . import http

BASE = "https://api.stlouisfed.org/fred"

# FRED release names -> (event_key, usual release time ET). Times come from
# the agencies' published schedules; FRED itself gives dates only.
KEY_RELEASES = {
    "Employment Situation": ("JOBS", "08:30"),
    "Consumer Price Index": ("CPI", "08:30"),
    "Producer Price Index": ("PPI", "08:30"),
    "Gross Domestic Product": ("GDP", "08:30"),
    "Personal Income and Outlays": ("PCE", "08:30"),
    "Advance Monthly Sales for Retail and Food Services": ("RETAIL_SALES", "08:30"),
    "Unemployment Insurance Weekly Claims Report": ("JOBLESS_CLAIMS", "08:30"),
    "Job Openings and Labor Turnover Survey": ("JOLTS", "10:00"),
    "Industrial Production and Capacity Utilization": ("INDUSTRIAL_PRODUCTION", "09:15"),
    "New Residential Construction": ("HOUSING_STARTS", "08:30"),
    "Surveys of Consumers": ("UMICH_SENTIMENT", "10:00"),
}


def _get(path: str, key: str, **params):
    if not key:
        raise http.SourceError("FRED_API_KEY is not set")
    return http.get(f"{BASE}/{path}", {"api_key": key, "file_type": "json", **params})


def series(series_id: str, key: str, start: str | date | None = None) -> pd.Series:
    params = {"series_id": series_id}
    if start:
        params["observation_start"] = str(start)
    data = _get("series/observations", key, **params)
    obs = data.get("observations", [])
    s = pd.Series({pd.Timestamp(o["date"]): (float(o["value"]) if o["value"] not in (".", "") else float("nan")) for o in obs},
                  dtype=float, name=series_id)
    return s.sort_index()


# Releases FRED lists more than once a month though the agency publishes once: the ALFRED probe (runs
# 46466596997, 46468885686) found HOUSING_STARTS dated on the 17th-19th, when HOUST gets its new vintage, and
# again on the 22nd-27th, when it does not. The month's first date is the release; later ones are dropped
# when events are read (one_per_month), so stored rows need no edit.
ONE_PER_MONTH = ("HOUSING_STARTS",)
# Released every week: on about one session in five, so a day "with" one is not set apart by it.
WEEKLY = ("JOBLESS_CLAIMS",)


def one_per_month(events: pd.DataFrame) -> pd.DataFrame:
    """`events` without the later dates of a ONE_PER_MONTH release within a calendar month."""
    if events.empty or "event_key" not in events.columns:
        return events
    d = pd.to_datetime(events["date"])
    month = d.dt.to_period("M")
    first = d.groupby([events["event_key"], month]).transform("min")
    later = events["event_key"].isin(ONE_PER_MONTH) & (d > first)
    return events[~later.to_numpy()]


def _key_release(name: str | None) -> str | None:
    """The KEY_RELEASES name this FRED release name is, or None. FRED prefixes some releases with the
    Federal Reserve's statistical-release code ("G.17 Industrial Production and Capacity Utilization")."""
    if not name:
        return None
    if name in KEY_RELEASES:
        return name
    code, _, rest = name.partition(" ")
    return rest if rest in KEY_RELEASES and code[:1].isalpha() and "." in code else None


def release_dates(key: str, start: str | date, end: str | date) -> pd.DataFrame:
    """Scheduled dates of the key releases between start and end."""
    rows, offset = [], 0
    while True:
        data = _get("releases/dates", key, realtime_start=str(start), realtime_end=str(end),
                    include_release_dates_with_no_data="true", limit=1000, offset=offset, sort_order="asc")
        batch = data.get("release_dates", [])
        rows += batch
        if len(batch) < 1000:
            break
        offset += 1000
    out = []
    for r in rows:
        name = _key_release(r.get("release_name"))
        if name:
            k, t = KEY_RELEASES[name]
            out.append({"event_key": k, "name": name, "date": pd.Timestamp(r["date"]), "time_et": t,
                        "source": "fred", "source_url": f"https://fred.stlouisfed.org/releases/calendar"})
    return pd.DataFrame(out).drop_duplicates(["event_key", "date"]) if out else pd.DataFrame(
        columns=["event_key", "name", "date", "time_et", "source", "source_url"])
