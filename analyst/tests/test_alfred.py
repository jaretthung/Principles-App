"""The ALFRED probe, against a fake FRED: no network."""

import pandas as pd

from mca.data import alfred, fred


def test_compare_counts_same_day_vintages_and_lags():
    d = pd.Timestamp
    rel = [d("2026-09-05").date(), d("2026-10-03").date(), d("2026-11-07").date()]
    vin = [d("2026-09-05").date(), d("2026-10-06").date()]
    r = alfred.compare(rel, vin)
    assert r["lag_days"] == [0, 3, None] and r["same_day"] == 1 and r["checked"] == 3
    assert r["verdict"] == "not always same day"
    assert alfred.compare(rel[:1], vin)["verdict"] == "same day"
    assert alfred.compare(rel, [])["verdict"] == "no vintage found"


def test_probe_reads_the_calendar_and_each_series_and_survives_one_failing(monkeypatch):
    cal = pd.DataFrame([{"event_key": "CPI", "date": pd.Timestamp("2026-11-13")},
                        {"event_key": "CPI", "date": pd.Timestamp("2026-10-15")}])
    monkeypatch.setattr(fred, "release_dates", lambda key, start, end: cal)
    calls = []

    def fake(path, key, **params):
        calls.append((path, params.get("series_id"), params.get("output_type")))
        if params.get("series_id") == "PAYEMS":
            raise RuntimeError("boom")
        if path == "series/vintagedates":
            return {"vintage_dates": ["2026-10-15", "2026-11-13"]}
        return {"observations": [{"value": "0.3"}, {"value": "."}]}

    monkeypatch.setattr(fred, "_get", fake)
    res = alfred.probe("k", today="2026-11-30", n=12)
    cpi = res["series"]["CPIAUCSL"]
    assert cpi["releases"] == ["2026-10-15", "2026-11-13"] and cpi["verdict"] == "same day"
    assert cpi["first_prints"] == 1
    assert "boom" in res["series"]["PAYEMS"]["error"]
    assert res["series"]["UNRATE"]["verdict"] == "no release dates in FRED's calendar"   # no JOBS dates here
    assert ("series/observations", "CPIAUCSL", 4) in calls
    assert "CPIAUCSL" in alfred.render(res)
