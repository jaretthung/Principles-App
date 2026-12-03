"""The industry funds and the industries board (mca/industries.py; schema/library_and_sectors.md B and the
reviewer's A): stored for the board only, never in the pack, its hash, its request body or its completeness."""

import json

import numpy as np
import pandas as pd
import pytest
from test_jobs import (  # noqa: F401 - fake_sources is a fixture
    _booted,
    _missing_from_bulk,
    fake_sources,
)

from mca import industries, jobs, synthetic
from mca.brief import pack_hash
from mca.brief.writer import build_requests
from mca.data import eodhd, fred
from mca.data.http import SourceError
from mca.library_sample import board_panel, with_industries
from mca.panel import BOARD_ONLY_MACRO, HISTORY_ONLY_SERIES, MACRO_SERIES
from mca.store import build_panel, prices_long
from mca.universe import BY_TICKER, INDUSTRY, INDUSTRY_FUNDS, UNIVERSE

TICKERS = [i.ticker for i in INDUSTRY_FUNDS]


@pytest.fixture(scope="module")
def world(market):
    return with_industries(market[0])


@pytest.fixture()
def panel(world):
    """The fake providers (test_jobs.fake_sources) serve this panel: the synthetic market plus the 16 funds."""
    return world


# ---------------------------------------------------------------- the lists


def test_the_sixteen_are_outside_the_universe():
    assert len(TICKERS) == 16 == len(set(TICKERS))
    assert all(i.asset_class == INDUSTRY and i.stands_for for i in INDUSTRY_FUNDS)
    assert not set(TICKERS) & {i.ticker for i in UNIVERSE} and not set(TICKERS) & set(BY_TICKER)
    p, _ = synthetic.make_panel()
    assert not set(TICKERS) & set(p.close.columns)          # the synthetic market (and every fixture) is unchanged


def test_macro_additions():
    assert {"DFII10", "SAHMREALTIME"} <= set(MACRO_SERIES) and set(BOARD_ONLY_MACRO) <= set(MACRO_SERIES)
    assert "DFEDTAR" in HISTORY_ONLY_SERIES and "DFEDTAR" not in MACRO_SERIES      # ended 2008: never nightly


# ---------------------------------------------------------------- isolation (the reviewer's A)


def test_build_panel_leaves_the_funds_out_unless_asked(world):
    rows = pd.concat([prices_long(t, pd.DataFrame({"close": world.close[t], "adj_close": world.close[t],
                                                   "volume": world.volume[t]}).dropna(subset=["close"]))
                      for t in ["SPY", "XLE", "KRE", "JETS"]], ignore_index=True)
    meta = world.meta.loc[["SPY", "XLE", "KRE", "JETS"]]
    p = build_panel(rows, pd.DataFrame(), meta, pd.DataFrame())
    assert set(p.close.columns) == {"SPY", "XLE"} and set(p.meta.index) == {"SPY", "XLE"}
    q = build_panel(rows, pd.DataFrame(), meta, pd.DataFrame(), industry=True)
    assert {"KRE", "JETS"} <= set(q.close.columns) and q.asset_class("KRE") == INDUSTRY


def _day(tmp_path, monkeypatch, name, without=False):
    if without:      # as before the build: no lookup rows and no prices for the 16
        monkeypatch.setattr(jobs, "industry_meta", lambda: pd.DataFrame(columns=["name"]).rename_axis("ticker"))
        real = eodhd.bulk_last_day
        monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: real(*a, **k).drop(index=TICKERS, errors="ignore"))
    s, store = _booted(tmp_path / name, monkeypatch)
    return s, store


def _pack_of(store, day):
    pack = store.load_pack(day)
    req = build_requests(json.loads(json.dumps(pack)))
    return pack, pack_hash(pack), json.dumps(req, sort_keys=True, default=str)


@pytest.mark.usefixtures("fake_sources")
def test_the_pack_its_hash_and_request_body_are_the_same_with_and_without_the_funds(
        tmp_path, world, monkeypatch):
    """The whole nightly save, end to end: once with the 16 stored, once as before the build."""
    day = world.dates[-4].date()
    s, store = _day(tmp_path, monkeypatch, "with")
    stored = store.load_panel(industry=True)
    assert set(TICKERS) <= set(stored.close.columns)                         # they are stored ...
    assert not set(TICKERS) & set(store.load_panel().close.columns)          # ... and not in the pack's panel
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    with_ = _pack_of(store, day)
    assert store.day_status(day) == "complete"

    with monkeypatch.context() as m:
        s2, store2 = _day(tmp_path, m, "without", without=True)
        assert not set(TICKERS) & set(store2.instruments().index)
        assert jobs.run_daily(s2, store2, day, None, log_fn=lambda *_: None) == 0
        without = _pack_of(store2, day)
        # The names the brief's validator, the writer and the case research read are the same too.
        names = store2.instruments()
    pd.testing.assert_frame_equal(store.instruments().sort_index(), names.sort_index())
    assert set(TICKERS) <= set(store.instruments(industry=True).index)
    assert with_[0] == without[0]
    assert with_[1] == without[1]
    assert with_[2] == without[2]
    text = json.dumps(with_[0])
    for t in ("KRE", "JETS", "HACK", "XBI", "Regional banks", "Airlines"):
        assert t not in text


@pytest.mark.usefixtures("fake_sources")
def test_a_fund_with_no_close_leaves_the_day_complete(tmp_path, world, monkeypatch):
    """JETS missing from the bulk file is not an issue, not held back and not retried (the board lists it)."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    asked = _missing_from_bulk(monkeypatch, "JETS", per_symbol=False)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    pack = store.load_pack(day)
    assert "JETS" not in json.dumps(pack["completeness"]) and "JETS" not in json.dumps(pack["data_quality"])
    assert asked == []
    b = industries.board(store.load_panel(industry=True), day, "h" * 64)
    assert {"ticker": "JETS", "reason": f"no close for {day}"} in b["missing"]
    assert "JETS" not in {r["ticker"] for r in b["funds"]}


@pytest.mark.usefixtures("fake_sources")
def test_a_failed_refetch_of_a_fund_is_not_an_issue(tmp_path, world, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["XRT"]})})
    real = eodhd.history

    def history(sym, key, start=None, end=None):
        if sym.startswith("XRT.") and end is None:
            raise SourceError("down")
        return real(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert store.day_status(day) == "complete"
    assert any("XRT (industry fund, board only)" in str(m) for m in logged)
    # The planner (2026-12-02): the board says the fund's closes are on the old basis, from the action's day.
    stale = store.stale_funds(day)
    assert set(stale) == {"XRT"} and stale["XRT"]["since"] == str(day)
    b = industries.board(store.load_panel(industry=True), pd.Timestamp(day), "h" * 64, basis_stale=stale)
    row = next(r for r in b["funds"] if r["ticker"] == "XRT")
    assert row["basis_stale"] == stale["XRT"]
    assert all(r["basis_stale"] is None for r in b["funds"] if r["ticker"] != "XRT")
    # The next night retries it (no new corporate action) and, once it works, the flag is gone.
    nxt = world.dates[-3].date()
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {})
    calls = []
    monkeypatch.setattr(eodhd, "history", lambda sym, key, start=None, end=None: (
        calls.append((sym, str(start))), real(sym, key, start, end))[1])
    assert jobs.run_daily(s, store, nxt, None, log_fn=lambda *_: None) == 0
    assert ("XRT.US", "1990-01-01") in calls
    assert store.stale_funds(nxt) == {} and set(store.stale_funds(day)) == {"XRT"}


@pytest.mark.usefixtures("fake_sources")
def test_the_funds_are_stored_and_refetched_from_inception(tmp_path, world, monkeypatch):
    """The planner (2026-12-02): each fund from inception, and a split or dividend re-fetch never caps the depth,
    so the adjusted closes are rebased in full and no return jumps at a depth boundary."""
    starts: dict[str, list] = {}
    real = eodhd.history

    def history(sym, key, start=None, end=None):
        starts.setdefault(sym.split(".")[0], []).append(str(start))
        return real(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    s, store = _booted(tmp_path, monkeypatch)
    assert {t: starts[t] for t in TICKERS} == {t: ["1990-01-01"] for t in TICKERS}
    assert starts["SPY"] != ["1990-01-01"]
    day = world.dates[-4].date()
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["XRT", "SPY"]})})
    starts.clear()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert starts["XRT"] == ["1990-01-01"]
    assert starts["SPY"] == [f"{day.year - 30}-01-01"]


@pytest.mark.usefixtures("fake_sources")
def test_a_malformed_refetch_of_a_fund_never_raises_out_of_the_save(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-02): any error re-fetching one of the 16 is a failed re-fetch, not a failed save."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["XRT"]})})
    real = eodhd.history

    def history(sym, key, start=None, end=None):
        if sym.startswith("XRT.") and end is None:
            raise ValueError("malformed")
        return real(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    assert store.stale_funds(day)["XRT"]["reason"] == ("history not re-fetched after a split or dividend "
                                                       "(ValueError: malformed)")


@pytest.mark.usefixtures("fake_sources")
def test_a_failed_board_only_macro_fetch_is_not_an_issue(tmp_path, world, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    real = fred.series

    def series(sid, key, start=None):
        if sid in BOARD_ONLY_MACRO:
            raise SourceError("FRED down for this one")
        return real(sid, key, start)

    monkeypatch.setattr(fred, "series", series)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"


# ---------------------------------------------------------------- the board


@pytest.fixture(scope="module")
def board_world(market):
    p = board_panel(listed={"HACK": str(market[0].dates[-100].date())})
    m = p.macro.copy()
    m.loc[p.dates[-3], "DGS10"] = np.nan                 # FRED had no value that day
    from dataclasses import replace
    return replace(p, macro=m)


def test_board_shape(board_world):
    p = board_world
    day = p.dates[-1]
    b = industries.board(p, day, "a" * 64)
    assert b["asof"] == str(day.date()) and b["pack_hash"] == "a" * 64 and b["version"] == industries.VERSION
    assert b["label"] == "measured co-movement, not cause"
    groups = pd.Series([r["group"] for r in b["funds"]]).value_counts().to_dict()
    assert groups == {"sector": 14, "industry": 16, "commodity": 6}
    assert [r["id"] for r in b["ratios"]] == [f"{a}/{c}" for a, c, _ in industries.RATIOS]
    json.dumps(b, allow_nan=False)
    for r in b["funds"]:
        assert set(r["ret"]) == set(r["rel_spy"]) == {"d1", "d5", "d20", "ytd"}
        assert set(r["sens"]) == {"w60", "w250"}
        for w in r["sens"].values():
            assert set(w) == set(industries.DRIVERS)
    for r in b["ratios"]:
        assert r["n"] == industries.RATIO_YEAR and 0 <= r["pctile_1y"] <= 100


def test_returns_and_relative_to_spy(board_world):
    p = board_world
    day = p.dates[-1]
    b = industries.board(p, day, "a" * 64)
    kre = next(r for r in b["funds"] if r["ticker"] == "KRE")
    c, spy = p.close["KRE"], p.close["SPY"]
    d5 = (c.iloc[-1] / c.iloc[-6] - 1) * 100
    assert kre["ret"]["d5"] == round(d5, 2)
    assert kre["rel_spy"]["d5"] == round(d5 - (spy.iloc[-1] / spy.iloc[-6] - 1) * 100, 2)
    prior = c[c.index.year < day.year].iloc[-1]
    assert kre["ret"]["ytd"] == round((c.iloc[-1] / prior - 1) * 100, 2)
    assert kre["label"] == "Regional banks" and kre["group"] == "industry"


def test_sensitivity_matches_a_plain_fit_and_reads_per_10_bp(board_world):
    p = board_world
    b = industries.board(p, p.dates[-1], "a" * 64)
    xle = next(r for r in b["funds"] if r["ticker"] == "XLE")
    y = (p.close["XLE"].pct_change(fill_method=None) * 100).iloc[-60:]
    x = (p.macro["DGS10"].reindex(p.dates).diff() * 10).iloc[-60:]
    ok = y.notna() & x.notna()
    beta = np.polyfit(x[ok], y[ok], 1)[0]
    s = xle["sens"]["w60"]["y10"]
    assert s["n"] == int(ok.sum()) == 58          # the missing DGS10 day costs two changes; nothing is filled
    assert s["beta"] == pytest.approx(beta, abs=5e-4)
    assert s["r2"] == pytest.approx(np.corrcoef(x[ok], y[ok])[0, 1] ** 2, abs=5e-4)
    credit = (p.close["HYG"].pct_change(fill_method=None) - p.close["IEF"].pct_change(fill_method=None)) * 100
    pd.testing.assert_series_equal(industries.drivers(p)["credit"], credit, check_names=False)


def test_a_new_fund_shows_too_few_and_no_ytd(board_world):
    p = board_world
    b = industries.board(p, p.dates[-1], "a" * 64)
    hack = next(r for r in b["funds"] if r["ticker"] == "HACK")
    assert hack["sens"]["w60"]["y10"]["too_few"] is False
    w250 = hack["sens"]["w250"]["oil"]
    assert w250 == {"beta": None, "r2": None, "n": 99, "too_few": True, "se": None, "typical_move": None,
                    "per_typical": None, "beta_within_2se": None}
    if p.dates[-100].year == p.dates[-1].year:
        assert hack["ret"]["ytd"] is None and {"field": "ret.ytd", "reason": "no close in the prior year"} in \
            hack["missing"]


def test_held_back_and_suspect_funds_are_missing_not_shown(board_world):
    from dataclasses import replace
    p = board_world
    day = p.dates[-1]
    close = p.close.copy()
    close.loc[day, "URA"] = close["URA"].iloc[-2] * 0.5          # looks like a 2:1 split
    q = replace(p, close=close)
    b = industries.board(q, day, "a" * 64, held_back={"XLE": "history not re-fetched after a split or dividend"})
    miss = {m.get("ticker"): m["reason"] for m in b["missing"]}
    assert miss["XLE"] == "history not re-fetched after a split or dividend"
    assert miss["URA"].startswith("held back: ") and "split" in miss["URA"]
    assert not {"XLE", "URA"} & {r["ticker"] for r in b["funds"]}


def test_an_industry_fund_is_suspect_beyond_30_percent(board_world):
    from dataclasses import replace
    p = board_world
    day = p.dates[-1]
    close = p.close.copy()
    close.loc[day, "JETS"] = close["JETS"].iloc[-2] * 0.6        # -40%: no split ratio, beyond the funds' 30%
    close.loc[day, "KRE"] = close["KRE"].iloc[-2] * 0.75         # -25%: inside it
    b = industries.board(replace(p, close=close), day, "a" * 64)
    miss = {m.get("ticker"): m["reason"] for m in b["missing"]}
    assert miss["JETS"] == "held back: move beyond 30% for an industry fund"
    assert "KRE" not in miss and "KRE" in {r["ticker"] for r in b["funds"]}


def test_a_ratio_with_a_missing_input_is_omitted_and_listed(board_world):
    from dataclasses import replace
    p = board_world
    day = p.dates[-1]
    close = p.close.copy()
    close.loc[day, "KRE"] = np.nan
    b = industries.board(replace(p, close=close), day, "a" * 64)
    assert "KRE/SPY" not in {r["id"] for r in b["ratios"]}
    assert {"ratio": "KRE/SPY", "reason": f"no close for KRE on {day.date()}"} in b["missing"]


def test_pctile_needs_200_sessions(board_world):
    p = board_world
    i = 150
    row, why = industries.ratio(p, "XLY", "XLP", "x", i)
    assert why is None and row["n"] == i + 1 and row["pctile_1y"] is None


# ---------------------------------------------------------------- industries/2: what the page adds


def _v1_board():
    """The board the golden file holds (tests/golden/industries_v1_board.json, written by the industries/1 code):
    the board sample with a fund listed 100 sessions ago, no CPER close today, a held-back and a basis-stale fund."""
    from dataclasses import replace

    from mca.library_sample import board_panel
    p = board_panel()
    day = p.dates[-1]
    p = board_panel(listed={"HACK": str(p.dates[-100].date())})
    close = p.close.copy()
    close.loc[day, "CPER"] = np.nan
    return industries.board(replace(p, close=close), day, "a" * 64, held_back={"XOP": "held"},
                            basis_stale={"KRE": {"since": str(p.dates[-3].date()), "reason": "r"}})


V2_FUND = {"score", "closes_60"}
V2_SENS = {"se", "typical_move", "per_typical", "beta_within_2se"}   # beta_within_2se since /3
V2_RATIO = {"levels_1y", "read_as", "also_moves_with"}
V2_BOARD = {"drivers_today", "sessions_60", "sessions_250", "read_as_note", "r2_negligible_below"}


def test_every_industries_1_number_is_unchanged():
    from pathlib import Path
    golden = json.loads((Path(__file__).parent / "golden" / "industries_v1_board.json").read_text())
    b = json.loads(json.dumps(_v1_board(), allow_nan=False))
    assert b["version"] == "industries/3" and golden["version"] == "industries/1"
    assert set(b) - set(golden) == V2_BOARD and not set(golden) - set(b)
    assert set(b["units"]) > set(golden["units"]) and all(b["units"][k] == v for k, v in golden["units"].items())
    for r in b["funds"]:
        for w in r["sens"].values():
            for f in w.values():
                assert V2_SENS <= set(f)
                for k in V2_SENS:
                    del f[k]
        for k in V2_FUND:
            del r[k]
    for r in b["ratios"]:
        assert V2_RATIO <= set(r)
        for k in V2_RATIO:
            del r[k]
    for k in V2_BOARD:
        del b[k]
    b["version"], b["units"] = golden["version"], golden["units"]
    assert json.dumps(b, sort_keys=True) == json.dumps(golden, sort_keys=True)


def test_se_is_hc1_and_per_typical_uses_the_fitted_days(board_world):
    from dataclasses import replace
    close = board_world.close.copy()
    close.loc[board_world.dates[-10], "XLE"] = np.nan       # two days with a driver change but no fund return
    p = replace(board_world, close=close)
    b = industries.board(p, p.dates[-1], "a" * 64)
    xle = next(r for r in b["funds"] if r["ticker"] == "XLE")
    y = (p.close["XLE"].pct_change(fill_method=None) * 100).iloc[-60:]
    x = (p.close["USO"].pct_change(fill_method=None) * 100).iloc[-60:]           # oil, in %
    ok = y.notna() & x.notna()
    assert int(ok.sum()) == 58 < len(x.dropna()) == 60      # the typical move is over the 58 fitted days only
    X = np.column_stack([np.ones(int(ok.sum())), x[ok]])
    coef, *_ = np.linalg.lstsq(X, y[ok].to_numpy(), rcond=None)
    e = y[ok].to_numpy() - X @ coef
    inv = np.linalg.inv(X.T @ X)
    hc1 = len(e) / (len(e) - 2) * inv @ (X.T * e ** 2) @ X @ inv
    s = xle["sens"]["w60"]["oil"]
    assert s["beta"] == round(float(coef[1]), 3) and s["n"] == 58
    assert s["se"] == round(float(np.sqrt(hc1[1, 1])), 3)
    typical = float(np.median(np.abs(x[ok])))
    assert typical != float(np.median(np.abs(x.dropna())))   # so the check below tells the two apart
    assert s["typical_move"] == round(typical, 3)
    assert s["per_typical"] == round(float(coef[1]) * typical, 3)


def test_a_sensitivity_within_two_standard_errors_of_zero_is_flagged(board_world):
    """industries/3 (the planner, 2026-12-03): the page greys a sensitivity on `beta_within_2se`, set by the analyst
    from the unrounded beta and HC1 se: one fixed r2 line cannot say it, since for one driver |t| < 2 is about
    r2 < 4 / (n + 2) (0.065 at n = 60, 0.016 at n = 250). Checked cell by cell against an independent HC1 fit; null
    whenever beta is."""
    from dataclasses import replace
    close = board_world.close.copy()
    close.loc[board_world.dates[-10], "XLE"] = np.nan
    p = replace(board_world, close=close)
    b = industries.board(p, p.dates[-1], "a" * 64)
    drv = industries.drivers(p)
    seen = set()
    for r in b["funds"]:
        y_all = p.close[r["ticker"]].pct_change(fill_method=None) * 100
        for w, (size, _) in industries.WINDOWS.items():
            for d, s in r["sens"][w].items():
                if s["beta"] is None:
                    assert s["beta_within_2se"] is None
                    continue
                y, x = y_all.iloc[-size:], drv[d].iloc[-size:]
                ok = (y.notna() & x.notna()).to_numpy()
                X = np.column_stack([np.ones(int(ok.sum())), x.to_numpy()[ok]])
                coef, *_ = np.linalg.lstsq(X, y.to_numpy()[ok], rcond=None)
                e = y.to_numpy()[ok] - X @ coef
                inv = np.linalg.inv(X.T @ X)
                se = float(np.sqrt((len(e) / (len(e) - 2) * inv @ (X.T * e ** 2) @ X @ inv)[1, 1]))
                assert s["beta_within_2se"] is bool(abs(coef[1]) < 2 * se), (r["ticker"], w, d)
                seen.add(s["beta_within_2se"])
    assert seen == {True, False}                     # the sample board draws both
    assert "beta_within_2se" in b["units"] and b["version"] == "industries/3"


def test_a_fund_that_did_not_move_is_drawn_grey():
    """The reviewer: a fund carried flat over the window (halted, delisted) has beta 0 and se 0; |0| < 0 is false,
    so without its own case a zero slope would read as detectable."""
    x = pd.Series(np.random.default_rng(3).normal(size=60))
    s = industries.fit(pd.Series(np.zeros(60)), x, 40)
    assert (s["beta"], s["se"], s["beta_within_2se"]) == (0.0, 0.0, True)


def test_drivers_today_are_in_the_units_beta_is_per(board_world):
    p = board_world
    day = p.dates[-1]
    b = industries.board(p, day, "a" * 64)
    drv = industries.drivers(p)
    for d in industries.DRIVERS:
        # beta is fitted on drivers(p)[d]; on a day with every input published, today's change is that series' value
        # on the day, so beta × change is in %
        got = b["drivers_today"][d]
        assert got["change"] == pytest.approx(drv[d].iloc[-1], abs=1e-3) and got["stale"] is False
        assert got["observed"] == str(day.date()) and industries.UNITS[d].startswith("% per ")
    assert b["units"]["drivers_today"] == ("each driver's latest published daily change, in the unit its beta uses; "
                                           "`stale` means it is from an earlier day than the board")


def _glance(p, day):
    from mca import display
    q = p.asof(day)
    return display.glance(q, q.returns(), day)


@pytest.mark.parametrize("back", [1, 3])     # 3: FRED had no DGS10 that day, so the strip shows the last one, stale
def test_drivers_today_are_the_glance_strips_moves(board_world, back):
    p = board_world
    day = p.dates[-back]
    rows = {r["id"]: r for r in _glance(p, day)["rows"]}
    for g in (None, _glance(p, day)):        # rebuilt by the strip's code, or read from the pack's own strip
        b = industries.board(p, day, "a" * 64, glance=g)
        t = b["drivers_today"]
        assert t["y10"]["change"] == pytest.approx(rows["DGS10"]["change"] / 10, abs=1e-9)
        assert (t["y10"]["observed"], t["y10"]["stale"]) == (rows["DGS10"]["observed"], rows["DGS10"]["stale"])
        for d, rid in (("oil", "USO"), ("dollar", "UUP"), ("credit", "HYG-IEF")):
            assert (t[d]["change"], t[d]["observed"], t[d]["stale"]) == (
                rows[rid]["change"], rows[rid]["observed"], rows[rid]["stale"])
    if back == 3:
        assert t["y10"]["stale"] is True and t["y10"]["observed"] == str(p.dates[-4].date())
        assert t["y10"]["change"] is not None and not any(m.get("driver") for m in b["missing"])


def test_the_packs_strip_wins_over_a_later_value(board_world):
    """FRED published the day's DGS10 after the pack was built: the board shows the pack's (stale) move, as the strip
    did, not one re-derived from the later panel."""
    p = board_world
    day = p.dates[-1]
    g = _glance(p, day)
    dgs10 = next(r for r in g["rows"] if r["id"] == "DGS10")
    dgs10.update({"change": 7.0, "observed": str(p.dates[-2].date()), "stale": True})
    t = industries.board(p, day, "a" * 64, glance=g)["drivers_today"]
    assert t["y10"] == {"change": 0.7, "observed": str(p.dates[-2].date()), "stale": True}


def test_a_driver_with_nothing_usable_is_null_and_never_reads_as_unchanged(board_world):
    from dataclasses import replace
    p = board_world
    day = p.dates[-1]
    close = p.close.copy()
    close.loc[day, "IEF"] = np.nan
    b = industries.board(replace(p, close=close), day, "a" * 64)
    assert b["drivers_today"]["credit"] == {"change": None, "observed": None, "stale": None}
    assert b["drivers_today"]["oil"]["change"] is not None
    assert {"driver": "credit", "reason": f"no HYG or IEF close for {day.date()} yet"} in b["missing"]
    q = replace(p, macro=p.macro.drop(columns="DGS10"))
    b = industries.board(q, day, "a" * 64)
    assert {"driver": "y10", "reason": f"no DGS10 value for {day.date()} yet"} in b["missing"]
    assert not any("no change" in m.get("reason", "") for m in b["missing"])


def test_closes_and_ratio_levels_stay_aligned_with_their_sessions(board_world):
    from dataclasses import replace
    p = board_world
    day = p.dates[-1]
    close = p.close.copy()
    close.loc[p.dates[-6], "KRE"] = np.nan                   # one session with no close
    close.loc[p.dates[:-30], "JETS"] = np.nan                # a fund with 30 sessions of closes
    q = replace(p, close=close)
    b = industries.board(q, day, "a" * 64)
    assert len(b["sessions_60"]) == industries.CLOSES_N and b["sessions_60"][-1] == str(day.date())
    assert len(b["sessions_250"]) == industries.RATIO_YEAR
    for t in ("KRE", "JETS", "XLE"):
        row = next(r for r in b["funds"] if r["ticker"] == t)
        assert len(row["closes_60"]) == len(b["sessions_60"])
        for d, v in zip(b["sessions_60"], row["closes_60"], strict=True):
            c = close.at[pd.Timestamp(d), t]
            assert (v is None) == (not np.isfinite(c)) and (v is None or v == round(float(c), 4))
    jets = next(r for r in b["funds"] if r["ticker"] == "JETS")
    assert jets["closes_60"][:30] == [None] * 30 and None not in jets["closes_60"][30:]
    kre = next(r for r in b["ratios"] if r["id"] == "KRE/SPY")
    assert len(kre["levels_1y"]) == len(b["sessions_250"]) and kre["levels_1y"][-6] is None
    assert kre["levels_1y"][-1] == kre["level"]


def test_the_score_is_the_glance_strips_yardstick(board_world):
    from mca import display
    p = board_world
    day = p.dates[-1]
    b = industries.board(p, day, "a" * 64)
    c = p.close["SMH"]
    smh = next(r for r in b["funds"] if r["ticker"] == "SMH")
    for k, n in industries.HORIZONS.items():
        assert smh["score"][k] == display._scored((c / c.shift(n) - 1) * 100, day)
        assert smh["score"][k]["z"] is not None and 0 <= smh["score"][k]["percentile"] <= 1
    assert "size of the change" in industries.UNITS["score"] and "overlap" in industries.UNITS["score"]


def test_ratio_text_is_authored_for_every_ratio_and_not_a_number(board_world):
    p = board_world
    b = industries.board(p, p.dates[-1], "a" * 64)
    assert set(industries.RATIO_TEXT) == {f"{a}/{c}" for a, c, _ in industries.RATIOS}
    for r in b["ratios"]:
        assert r["read_as"].startswith("Commonly read as") and r["also_moves_with"]
        assert not any(ch.isdigit() for ch in r["read_as"] + r["also_moves_with"])
    assert b["read_as_note"] == "Common market readings, not something this board measures or tests."
    assert b["r2_negligible_below"] == 0.02 and "not a test" in b["units"]["r2_negligible_below"]
    assert "share of the variation" in b["units"]["r2_negligible_below"]
    assert "do not add up across drivers" in b["units"]["per_typical"]
