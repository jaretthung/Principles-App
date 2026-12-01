"""The surprise table (surprises.py): first prints as published that day, a naive proxy, sized by earlier releases."""

import numpy as np
import pandas as pd
import pytest

from mca import surprises as sp

DAY = pd.Timestamp("2026-11-06")


def _monthly(levels: list[float], revise_by: float = 0.0, end_release: pd.Timestamp = DAY) -> list[dict]:
    """ALFRED rows for a monthly series. Month k's value is first published on the release date of month k
    (the 6th of the next month, the last one on `end_release`) and revised by `revise_by` at the next release."""
    n = len(levels)
    months = pd.date_range(end=end_release - pd.DateOffset(months=1), periods=n, freq="MS")
    rel = [(m + pd.DateOffset(months=1)).replace(day=6) for m in months]
    rel[-1] = end_release
    rows = []
    for k, m in enumerate(months):
        if k + 1 < n and revise_by:
            rows.append({"date": str(m.date()), "realtime_start": str(rel[k].date()),
                         "realtime_end": str((rel[k + 1] - pd.Timedelta(days=1)).date()), "value": str(levels[k])})
            rows.append({"date": str(m.date()), "realtime_start": str(rel[k + 1].date()), "realtime_end": "9999-12-31",
                         "value": str(levels[k] + revise_by)})
        else:
            rows.append({"date": str(m.date()), "realtime_start": str(rel[k].date()), "realtime_end": "9999-12-31",
                         "value": str(levels[k])})
    return rows


def test_a_change_is_against_the_prior_month_as_published_that_day():
    levels = [100.0 + 2 * k for k in range(30)]           # +2 a month as first printed
    fp = sp.first_prints(_monthly(levels, revise_by=1.0), "change", pd.Timestamp("2000-01-01"))
    # Each later month is first printed against the prior month already revised up by 1: a change of +1, not +2.
    assert fp["value"].iloc[0] is not None and (fp["value"].iloc[1:] == 1.0).all()
    assert fp["released"].iloc[-1] == DAY and len(fp) == len(levels) - 1      # the first month has no prior
    lv = sp.first_prints(_monthly(levels, revise_by=1.0), "level", pd.Timestamp("2000-01-01"))
    assert list(lv["value"]) == levels                                        # a level: the first print itself
    mom = sp.first_prints(_monthly(levels), "mom", pd.Timestamp("2000-01-01"))
    assert mom["value"].iloc[-1] == pytest.approx((levels[-1] / levels[-2] - 1) * 100)


def test_a_revision_only_vintage_is_not_a_release_and_the_window_start_is_not_one():
    rows = _monthly([100.0, 101.0, 102.0])
    rows.append({"date": rows[0]["date"], "realtime_start": "2026-10-20", "realtime_end": "9999-12-31", "value": "99"})
    fp = sp.first_prints(rows, "level", pd.Timestamp("2000-01-01"))
    assert pd.Timestamp("2026-10-20") not in set(fp["released"]) and len(fp) == 3
    clipped = sp.first_prints(rows, "level", pd.Timestamp(rows[0]["realtime_start"]))
    assert len(clipped) == 2                                                  # clipped start: not a release


def test_the_days_release_is_sized_by_earlier_surprises_only():
    rng = np.random.default_rng(1)
    noise = rng.normal(0, 1, 40)
    levels = list(4.0 + 0.1 * noise)
    levels[-1] = levels[-2] + 0.5                                             # a big jump today
    fp = sp.first_prints(_monthly(levels), "level", pd.Timestamp("2000-01-01"))
    got = sp.score(fp, DAY, "level")
    past = [levels[k] - levels[k - 1] for k in range(1, len(levels) - 1)]
    typical = float(np.median(np.abs(past)))
    assert got["proxy"] == pytest.approx(round(levels[-2], 4)) and got["surprise"] == pytest.approx(0.5, abs=1e-3)
    assert got["typical"] == pytest.approx(round(typical, 4)) and got["n_history"] == len(past)
    assert got["size"] == pytest.approx(round(0.5 / typical, 2), abs=0.01) and got["released"] == str(DAY.date())
    assert got["direction"] == "above the proxy"
    drop = levels[:-1] + [levels[-2] - 0.5]
    assert sp.score(sp.first_prints(_monthly(drop), "level", pd.Timestamp("2000-01-01")), DAY, "level")[
        "direction"] == "below the proxy"
    # A change release: the mean of the last 3 first prints.
    ch = sp.score(fp, DAY, "change")
    assert ch["proxy"] == pytest.approx(round(float(np.mean(levels[-4:-1])), 4))
    # Too little history: a surprise but no size.
    short = sp.score(sp.first_prints(_monthly(levels[-8:]), "level", pd.Timestamp("2000-01-01")), DAY, "level")
    assert short["size"] is None and short["typical"] is None and short["surprise"] is not None
    # No vintage dated the release day (FRED late): missing, never a later vintage.
    late = sp.score(fp, DAY + pd.Timedelta(days=1), "level")
    assert late == {"missing": "no vintage dated the release day"}


def test_the_section_covers_only_the_days_tracked_releases_and_lists_gaps():
    calls = []
    levels = [150000.0 + 150 * k for k in range(40)]

    def fetch(sid, day):
        calls.append(sid)
        if sid == "UNRATE":
            raise TimeoutError("slow")
        return _monthly(levels)

    ev = [{"event_key": "JOBS"}, {"event_key": "UMICH_SENTIMENT"}, {"event_key": "FOMC"}, {"event_key": "JOBS"}]
    out = sp.build(DAY, ev, fetch)
    assert calls == ["PAYEMS", "UNRATE"] and out["version"] == sp.VERSION
    (item,) = out["items"]
    assert item["series"] == "PAYEMS" and item["first_print"] == 150 and item["proxy_rule"] == "mean of the last 3 first prints"
    assert out["missing"] == [{"event_key": "JOBS", "series": "UNRATE", "name": "Unemployment rate", "units": "%",
                               "stat": "level", "proxy_rule": "previous first print",
                               "reason": "fetch failed: TimeoutError"}]
    assert out["proxy_note"] == "naive proxy, not a consensus forecast" and out["note"] is None
    assert sp.build(DAY, [{"event_key": "FOMC"}], fetch)["note"] == "no tracked release today"
    off = sp.build(DAY, ev, None)
    assert off["items"] == [] and {m["reason"] for m in off["missing"]} == {"not fetched (stored data only)"}


def test_the_release_revises_last_periods_print_and_the_table_says_by_how_much():
    levels = [100.0 + 2 * k for k in range(30)]
    rows = _monthly(levels, revise_by=1.0)
    out = sp.build(DAY, [{"event_key": "HOUSING_STARTS"}], lambda sid, day: rows)
    (item,) = out["items"]
    # A level: last month was first printed at levels[-2] and is revised up by 1 in today's release.
    assert item["previous"] == levels[-2] and item["previous_now"] == levels[-2] + 1 and item["revision"] == 1.0
    ch = sp.build(DAY, [{"event_key": "JOBS"}], lambda sid, day: rows)["items"]
    payems = next(i for i in ch if i["series"] == "PAYEMS")
    # A change: last month's first-printed change was +1 (against a revised prior); as published today it is
    # levels[-2] + 1 - (levels[-3] + 1) = +2.
    assert payems["previous"] == 1.0 and payems["previous_now"] == 2.0 and payems["revision"] == 1.0
