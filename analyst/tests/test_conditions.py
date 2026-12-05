"""The conditions panel (conditions.py): what was knowable on the day, never a later revision."""

from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca import conditions as cd


def _vintages(values: dict[str, list[tuple[str, str, float | str]]]) -> list[dict]:
    """{obs date: [(realtime_start, realtime_end, value), ...]} -> ALFRED rows."""
    return [{"date": d, "realtime_start": a, "realtime_end": b, "value": str(v)}
            for d, periods in values.items() for a, b, v in periods]


def _cpi(day_after_revision: bool = False):
    # Monthly CPI, Jan 2025 .. Mar 2026, each first printed on the 12th of the next month at 100 + month index.
    # March 2026's value is revised from 115 to 116 on 2026-05-12.
    months = pd.date_range("2025-01-01", "2026-03-01", freq="MS")
    vals = {}
    for k, m in enumerate(months):
        rel = (m + pd.DateOffset(months=1)).replace(day=12)
        if m == months[-1]:
            vals[str(m.date())] = [(str(rel.date()), "2026-05-11", 100 + k), ("2026-05-12", "9999-12-31", 100 + k + 1)]
        else:
            vals[str(m.date())] = [(str(rel.date()), "9999-12-31", 100 + k)]
    return _vintages(vals)


def test_a_revised_series_reads_the_vintage_current_at_the_days_close():
    rows = _cpi()
    before = cd.revised_row("CPIAUCSL", rows, pd.Timestamp("2026-05-11"))
    after = cd.revised_row("CPIAUCSL", rows, pd.Timestamp("2026-05-12"))
    assert before["level"] == 114 and before["known_from"] == "2026-04-12" and before["observed"] == "2026-03-01"
    assert after["level"] == 115 and after["known_from"] == "2026-05-12"
    # Released that morning: known by the close. The day before: February is the latest.
    on = cd.revised_row("CPIAUCSL", rows, pd.Timestamp("2026-04-12"))
    eve = cd.revised_row("CPIAUCSL", rows, pd.Timestamp("2026-04-11"))
    assert on["observed"] == "2026-03-01" and eve["observed"] == "2026-02-01" and eve["level"] == 113
    # % changes over 3 and 12 months, from the same vintage.
    assert before["change_3m"] == pytest.approx(round((114 / 111 - 1) * 100, 4))
    assert before["change_12m"] == pytest.approx(round((114 / 102 - 1) * 100, 4))
    assert after["change_3m"] == pytest.approx(round((115 / 111 - 1) * 100, 4))


def test_units_series_change_in_units_and_short_history_gives_no_change():
    months = pd.date_range("2025-10-01", "2026-03-01", freq="MS")
    rows = _vintages({str(m.date()): [(str((m + pd.DateOffset(months=1)).date()), "9999-12-31", 4.0 + 0.1 * k)]
                      for k, m in enumerate(months)})
    r = cd.revised_row("UNRATE", rows, pd.Timestamp("2026-04-15"))
    assert r["level"] == pytest.approx(4.5) and r["change_3m"] == pytest.approx(0.3) and r["change_12m"] is None
    assert r["freq"] == "m" and r["kind"] == "diff" and r["block"] == "growth"


def test_missing_values_are_skipped_and_nothing_known_is_listed_missing():
    rows = _vintages({"2026-01-01": [("2026-02-06", "9999-12-31", ".")],
                      "2025-12-01": [("2026-01-09", "9999-12-31", 150.0)]})
    assert cd.revised_row("PAYEMS", rows, pd.Timestamp("2026-03-01"))["observed"] == "2025-12-01"
    assert "missing" in cd.revised_row("PAYEMS", rows, pd.Timestamp("2026-01-01"))


@pytest.fixture(scope="module")
def mpanel(panel):
    p = panel.asof(panel.dates[-1])
    macro = p.macro.copy()
    idx = macro.index
    macro["DFEDTARU"], macro["DFEDTARL"] = 4.5, 4.25
    macro["T10Y3M"] = macro["DGS10"] - macro["DGS3MO"]
    macro.loc[idx[-6]:, "T10Y3M"] = np.nan          # stale by 5 sessions: past the carry limit
    return replace(p, macro=macro)


def test_market_series_come_from_the_store_under_the_carry_limit(mpanel):
    day = mpanel.dates[-1]
    r = cd.market_row(mpanel, "DGS2", day)
    s = mpanel.macro_series("DGS2")
    assert r["level"] == pytest.approx(round(float(s.loc[:day].iloc[-1]), 4)) and r["source"] == "stored"
    i = len(mpanel.dates) - 1
    assert r["change_3m"] == pytest.approx(round(float(s.reindex(mpanel.dates).iloc[i] - s.reindex(mpanel.dates).iloc[i - 63]), 4))
    assert "missing" in cd.market_row(mpanel, "T10Y3M", day)                 # 5 sessions stale
    assert "missing" not in cd.market_row(mpanel, "T10Y3M", mpanel.dates[-9])
    assert cd.market_row(mpanel, "SOFR", day)["missing"] == "not stored"
    earlier = mpanel.dates[-300]                                              # never reads after the day
    assert cd.market_row(mpanel, "DGS2", earlier)["observed"] <= str(earlier.date())


def test_the_section_lists_every_gap_and_never_stops_on_a_failed_fetch(mpanel):
    day = mpanel.dates[-1]
    off = cd.build(mpanel, day, None)
    assert {m["series"] for m in off["missing"]} >= set(cd.REVISED)
    assert all(m["reason"] == "not fetched (stored data only)" for m in off["missing"] if m["series"] in cd.REVISED)

    def fetch(sid, d):
        if sid == "NFCI":
            raise TimeoutError("slow")
        return _cpi() if sid == "CPIAUCSL" else []

    on = cd.build(mpanel, day, fetch)
    blocks = {b["block"]: b["rows"] for b in on["blocks"]}
    miss = {m["series"]: m["reason"] for m in on["missing"]}
    assert miss["NFCI"] == cd.FETCH_FAILED == "fetch failed tonight" and miss["PAYEMS"] == "no value known by this day"
    assert blocks["inflation"][0]["series"] == "CPIAUCSL"
    assert [b["block"] for b in on["blocks"]] == list(cd.BLOCKS) and on["version"] == cd.VERSION
    assert [b["label"] for b in on["blocks"]] == ["Growth", "Inflation", "Policy and pricing", "Curve", "Credit"]
    priced = next(r for r in blocks["policy"] if r["series"] == "DGS2-target_mid")
    y2 = next(r for r in blocks["policy"] if r["series"] == "DGS2")
    assert priced["level"] == pytest.approx(round(y2["level"] - 4.375, 4))
    want = ("cuts" if priced["level"] < 0 else "hikes") + " over two years"
    assert priced["reading"].endswith(want)
    assert all("missing" not in r and "reading" in r for b in blocks.values() for r in b)
    assert y2["reading"] is None                                   # a level with no fixed meaning: no reading


@pytest.mark.parametrize("sid, level, extra, want", [
    ("T10Y2Y", -0.3, {}, "the curve is inverted"),
    ("T10Y2Y", 0.4, {}, "the curve slopes up"),
    ("T10Y3M", -0.1, {}, "the curve is inverted"),
    ("DGS2-target_mid", -0.5, {}, "the market prices cuts over two years"),
    ("DGS2-target_mid", 0.2, {}, "the market prices hikes over two years"),
    ("DGS2-target_mid", 0.0, {}, "no change priced over two years"),
    ("NFCI", -0.4, {}, "looser than average"),
    ("NFCI", 0.1, {}, "tighter than average"),
    ("PCEPILFE", 125.0, {"change_12m": 2.8}, "above the Fed's 2% goal"),
    ("PCEPILFE", 125.0, {"change_12m": 1.7}, "below the Fed's 2% goal"),
    ("A191RL1Q225SBEA", -0.6, {}, "shrank"),
    ("DFF", 4.33, {}, "inside the target range"),
    ("DFF", 4.6, {}, "outside the target range"),
    ("UNRATE", 4.4, {}, None),
    ("BAMLH0A0HYM2", 3.1, {}, None),
])
def test_a_reading_only_where_the_meaning_follows_by_arithmetic(sid, level, extra, want):
    rows = {"DFEDTARL": {"level": 4.25}, "DFEDTARU": {"level": 4.5}}
    got = cd.reading({"series": sid, "level": level, **extra}, rows)
    assert got == want if want is None else want in got
    assert cd.reading({"series": "DFF", "level": 4.3}, {}) is None     # no target range stored: no reading
