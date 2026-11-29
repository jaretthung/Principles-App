"""FOMC meeting dates from the Federal Reserve's calendar page.

The statement is released at 2:00 pm ET on the last day of each meeting.
If the page layout changes and parsing finds nothing, the job logs a warning
and carries on; dates can also be added by hand to calendar_events.
"""

from __future__ import annotations

import re

import pandas as pd

from . import http

URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
MONTHS = {m: i for i, m in enumerate(
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"], 1)}


def parse(html: str) -> pd.DataFrame:
    rows = []
    # Each year's panel starts with a heading like "2026 FOMC Meetings".
    parts = re.split(r"(\d{4}) FOMC Meetings", html)
    for i in range(1, len(parts) - 1, 2):
        year, body = int(parts[i]), parts[i + 1]
        for month, cell in re.findall(
                r"fomc-meeting__month[^>]*>\s*(?:<strong>)?\s*([A-Za-z/]+)\s*(?:</strong>)?.*?fomc-meeting__date[^>]*>(.*?)</div>",
                body, flags=re.S):
            last_month = month.split("/")[-1]
            # A notation vote is a written vote: no meeting and no 2 pm statement.
            # Unscheduled meetings (March 2020) stay, because they move markets.
            if last_month not in MONTHS or "notation" in cell.lower() or not re.search(r"\d", cell):
                continue
            days = re.sub(r"<[^>]+>", "", cell).split("(")[0]
            last_day = int(re.findall(r"\d+", days)[-1])
            rows.append({"event_key": "FOMC", "name": "FOMC statement", "date": pd.Timestamp(year, MONTHS[last_month], last_day),
                         "time_et": "14:00", "source": "federalreserve.gov", "source_url": URL})
    return pd.DataFrame(rows, columns=["event_key", "name", "date", "time_et", "source", "source_url"]).drop_duplicates()


def meetings() -> pd.DataFrame:
    return parse(http.get(URL, expect="text"))
