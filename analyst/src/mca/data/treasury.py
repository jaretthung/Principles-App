"""Treasury.gov daily par yield curve. Usually posted by 6:00 pm ET the same day."""

from __future__ import annotations

import io

import pandas as pd

from . import http

URL = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all"
SOURCE_URL = "https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics"

# Treasury column label -> series name. The FRED-style names match the long
# FRED histories, so the same-day Treasury value simply extends them.
COLUMNS = {
    "1 Mo": "UST_1M", "2 Mo": "UST_2M", "3 Mo": "DGS3MO", "6 Mo": "UST_6M", "1 Yr": "UST_1Y",
    "2 Yr": "DGS2", "3 Yr": "UST_3Y", "5 Yr": "UST_5Y", "7 Yr": "UST_7Y", "10 Yr": "DGS10",
    "20 Yr": "UST_20Y", "30 Yr": "DGS30",
}


def parse(csv_text: str) -> pd.DataFrame:
    df = pd.read_csv(io.StringIO(csv_text))
    df["Date"] = pd.to_datetime(df["Date"], format="%m/%d/%Y")
    df = df.set_index("Date").sort_index()
    keep = {c: COLUMNS[c] for c in df.columns if c in COLUMNS}
    return df[list(keep)].rename(columns=keep).apply(pd.to_numeric, errors="coerce")


def yield_curve(year: int) -> pd.DataFrame:
    text = http.get(URL.format(year=year), {
        "type": "daily_treasury_yield_curve", "field_tdr_date_value": year, "page": "", "_format": "csv",
    }, expect="text")
    return parse(text)
