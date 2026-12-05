"""The pack's page-only `display` section (mca.display): hidden from the model and from the brief's checks."""

import json

import numpy as np
import pandas as pd
import pytest

from mca import display
from mca.brief import numbers, writer


@pytest.fixture(scope="module")
def result(day_results, plants):
    return day_results[plants.chip_crash]


@pytest.fixture(scope="module")
def pack(result):
    return result.data_pack()


def _without(pack):
    return {k: v for k, v in pack.items() if k != "display"}


def test_the_pack_carries_a_display_section(pack):
    d = pack["display"]
    assert set(d) == {"version", "glance", "surprise_history", "names", "unnamed"} and d["version"] == display.VERSION
    assert d["surprise_history"]["series"] == {} and d["surprise_history"]["n"] == 24   # nothing read from ALFRED
    assert [r["id"] for r in d["glance"]["rows"]] == [g[0] for g in display.GLANCE]
    assert d["glance"]["window"] == display.WINDOW


def test_each_glance_row_has_a_short_label_after_its_name(pack):
    """The planner (2026-12-03): a short label per row for a narrow strip; `name` keeps the full one, and so does the
    names book."""
    rows = pack["display"]["glance"]["rows"]
    assert [(r["id"], r["short"]) for r in rows] == [
        ("SPY", "S&P 500"), ("QQQ", "Nasdaq 100"), ("IWM", "Small caps"), ("RSP", "Equal weight"),
        ("DGS2", "2-year yield"), ("DGS10", "10-year yield"), ("2s10s", "10y minus 2y"), ("UUP", "Dollar"),
        ("HYG-IEF", "Credit"), ("USO", "Oil"), ("GLD", "Gold"), ("VIX", "VIX")]
    assert all(list(r)[:3] == ["id", "name", "short"] for r in rows)
    names = pack["display"]["names"]
    assert all(names[r["id"]] == r["name"] for r in rows if r["id"] in names)


def test_a_value_rounded_to_zero_is_never_stored_as_minus_zero():
    for x, k in ((-0.00001, 4), (-0.0004, 3), (-0.0, 2)):
        v = display._r(x, k)
        assert v == 0.0 and str(v) == "0.0" and json.dumps(v) == "0.0"
    assert display._r(-0.00051, 3) == -0.001 and display._r(float("nan")) is None and display._r(None) is None


@pytest.mark.parametrize("explainers", [False, True])
def test_display_changes_no_request_body(pack, explainers):
    old = _without(pack)
    assert writer.model_view(pack, explainers) == writer.model_view(old, explainers)
    assert writer.research_pack(pack, explainers) == writer.research_pack(old, explainers)
    for req in (writer.research_request, writer.write_request):
        assert (json.dumps(req(pack, explainers=explainers), sort_keys=True)
                == json.dumps(req(old, explainers=explainers), sort_keys=True))


def test_display_changes_no_number_or_name_the_brief_is_checked_against(pack):
    old = _without(pack)
    assert numbers.pack_values(pack) == numbers.pack_values(old)
    assert numbers.pack_names(pack) == numbers.pack_names(old)


def test_a_pack_without_display_still_reads(result):
    res = result.__class__(**{**result.__dict__, "display_glance": {}})
    old = res.data_pack()
    assert "display" not in old and numbers.pack_values(old) and writer.model_view(old)


def test_glance_rows_carry_their_units_and_the_pack_yardstick(pack, panel, plants):
    rows = {r["id"]: r for r in pack["display"]["glance"]["rows"]}
    day = pd.Timestamp(plants.chip_crash)
    spy = rows["SPY"]
    rets = panel.close["SPY"].pct_change()
    assert spy["change"] == pytest.approx(rets.loc[day] * 100, abs=1e-3) and spy["change_units"] == "%"
    assert spy["level"] == pytest.approx(panel.close.at[day, "SPY"], abs=1e-4) and spy["level_units"] == "price"
    assert spy["observed"] == str(day.date()) and spy["stale"] is False and spy["name"] == "S&P 500 (SPY)"
    assert spy["n_history"] and spy["history_since"] and 0 <= spy["percentile"] <= 1
    two = rows["DGS2"]
    s = panel.macro_series("DGS2").loc[:day].dropna()
    assert two["change_units"] == "bp" and two["change"] == pytest.approx((s.iloc[-1] - s.iloc[-2]) * 100, abs=0.01)
    assert rows["VIX"]["change_units"] == "points" and rows["2s10s"]["level_units"] == "% points"
    credit = rows["HYG-IEF"]
    assert credit["level"] is None and credit["change_units"] == "percentage points"
    assert credit["context"]["series"] == display.CREDIT_CONTEXT and credit["context"]["observed"]


def test_a_series_not_yet_published_is_marked_stale_with_its_own_date(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    s = panel.macro_series("DGS10").loc[:day].copy()
    s.iloc[-1] = np.nan
    row = display._dated(s, day, "yield")
    assert row["stale"] is True and row["observed"] < str(day.date())
    assert display._dated(s.iloc[:1], day, "yield") == {"missing": "only one value stored"}


def test_a_fund_with_no_return_that_day_is_missing_not_zero(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    rets = panel.close.pct_change()
    rets.loc[day, "GLD"] = np.nan
    row = display._row(panel, rets, day, "GLD", "fund", "Gold (GLD)")
    assert row["change"] is None and row["z"] is None and "missing" in row


def test_names_cover_every_id_or_list_it_as_unnamed(pack):
    d = pack["display"]
    ids = display.ids_in(pack) | {r["id"] for r in d["glance"]["rows"]}
    assert set(d["names"]) | set(d["unnamed"]) == ids and not set(d["names"]) & set(d["unnamed"])
    assert all(n and n != i for i, n in d["names"].items())


def test_name_forms():
    book = {"NVDA": "NVIDIA", "SPY": "S&P 500 (SPY)", "CPIAUCSL": "CPI, m/m"}
    assert display.name_of("event:CPIAUCSL", book) == "CPI, m/m"
    assert display.name_of("EARNINGS:NVDA", book) == "NVIDIA (NVDA) results"
    assert display.name_of("EARNINGS:ZZZ", book) is None
    assert display.name_of("topic:tariffs", book) == "News volume: tariffs"
    assert display.name_of("SPY:200d", book) == "S&P 500 (SPY), distance from its 200-day average"
    assert display.name_of("NVDA|SPY", book) == "NVIDIA against S&P 500 (SPY)"
    assert display.name_of("NVDA|ZZZ", book) is None
    assert display.name_of("market:breadth", book) == "Market breadth"


def test_a_name_that_is_the_id_is_unnamed_and_held_back_names_count():
    glance = {"rows": []}
    pack = {"cards": [{"subject": "AAA"}, {"subject": "BBB"}], "held_back_names": {"BBB": "Bee Corp"}}
    d = display.section(glance, {"AAA": "AAA"}, pack)
    assert d["unnamed"] == ["AAA"] and d["names"] == {"BBB": "Bee Corp"}


def test_series_rows_name_their_series():
    pack = {"conditions": {"rows": [{"series": "XYZ", "name": "Some spread"}]}}
    assert display.section({"rows": []}, {}, pack)["names"] == {"XYZ": "Some spread"}


def test_vix_and_the_stored_fred_series_are_named(pack):
    from mca.panel import MACRO_SERIES
    d = pack["display"]
    assert d["names"]["VIX"] == "VIX (CBOE Volatility Index)"
    ids = display.ids_in(pack) | {r["id"] for r in d["glance"]["rows"]}
    assert {i for i in ids if i in MACRO_SERIES} and not {i for i in d["unnamed"] if i in MACRO_SERIES}
    assert display.name_book(display.Panel(close=pd.DataFrame(), volume=pd.DataFrame(), macro=pd.DataFrame(),
                                           meta=pd.DataFrame()))["SOFR"] == MACRO_SERIES["SOFR"]


def test_a_surprise_history_reaches_the_page_and_nothing_else(result):
    from mca import surprises
    rows = [{"released": "2023-11-14", "observed": "2023-10-01", "first_print": 0.2, "proxy": 0.3,
             "surprise": -0.1, "typical": 0.1, "size": -1.0, "n_earlier": 40}]
    hist = {"CPIAUCSL": {"event_key": "CPI", "name": "CPI, m/m", "units": "%", "stat": "mom", "releases": rows}}
    pack = result.__class__(**{**result.__dict__, "surprise_history": hist}).data_pack()
    sh = pack["display"]["surprise_history"]
    assert sh["series"] == hist and sh["proxy_note"] == surprises.PROXY_NOTE and sh["min_earlier"] == 12
    old = _without(pack)
    assert writer.model_view(pack, True) == writer.model_view(old, True)
    assert numbers.pack_values(pack) == numbers.pack_values(old)
    assert pack["surprises"] == result.data_pack()["surprises"]


def test_the_curve_levels_are_in_date_order_on_the_dates_both_series_are_stored():
    """The planner (2026-12-05): the 2s10s row's two levels, concatenated with an explicit sort (pandas deprecated
    sorting a DatetimeIndex union by default), keep the order they had: by date, only where both are stored."""
    class P:
        def macro_series(self, sid):
            return {"DGS10": pd.Series([4.0, 4.2, 4.1], index=pd.to_datetime(["2024-01-03", "2024-01-01", "2024-01-02"])),
                    "DGS2": pd.Series([3.0, 3.1, np.nan, 3.3],
                                      index=pd.to_datetime(["2024-01-02", "2024-01-04", "2024-01-03", "2024-01-01"]))}[sid]

    both = display.curve_levels(P())
    assert [str(d.date()) for d in both.index] == ["2024-01-01", "2024-01-02"]
    assert both.to_numpy().tolist() == [[4.2, 3.3], [4.1, 3.0]]
