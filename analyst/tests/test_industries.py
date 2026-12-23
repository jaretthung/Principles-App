"""The industry funds and the industries board (mca/industries.py; schema/library_and_sectors.md B and the
reviewer's A): stored for the board only, never in the pack, its hash, its request body or its completeness."""

import json
import math

import numpy as np
import pandas as pd
import pytest
from test_jobs import (  # noqa: F401 - fake_sources is a fixture
    _booted,
    _missing_from_bulk,
    fake_sources,
)

from mca import industries, jobs, refetch, synthetic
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
    # Same-night runs (a run for a past day: test_rebase_past_day.py).
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    # The list gives the amount (the planner's Q6); one too small to change a stored close (within rounding), as
    # the test is about the retry, not the payout.
    listed = {"splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["XRT"], "value": [1e-6]})}
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": listed)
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
    # The next night retries it (no new corporate action; the planner's Q8: the retry reads the failed night's list
    # again, which still names the payout) and, once it works, the flag is gone.
    nxt = world.dates[-3].date()
    monkeypatch.setattr(jobs, "today_et", lambda: nxt)
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": listed if str(d) == str(day) else {})
    calls = []
    monkeypatch.setattr(eodhd, "history", lambda sym, key, start=None, end=None: (
        calls.append((sym, str(start))), real(sym, key, start, end))[1])
    assert jobs.run_daily(s, store, nxt, None, log_fn=lambda *_: None) == 0
    assert ("XRT.US", "1990-01-01") in calls
    assert store.stale_funds(nxt) == {} and set(store.stale_funds(day)) == {"XRT"}


def _stale_xrt(tmp_path, world, monkeypatch, since_back, reason=jobs.FUND_REFETCH_FAILED, listed=None, step=None):
    """XRT stale from `since_back` calendar days before a same-night run (every day a trading day here), its record
    written as given (the code before U-B1b wrote FUND_REFETCH_FAILED). `listed`: {day: the dividends list}.
    `step`: (from, to, factor): the served history's adjusted closes dated from..to times factor."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    since = day - pd.Timedelta(days=since_back).to_pytimedelta()
    store.save_fund_refetch("XRT", since, False, reason)
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    listed = listed or {}
    asked = []

    def actions(key, d, exchange="US"):
        asked.append(d)
        return {"splits": pd.DataFrame(), "dividends": listed.get(d, pd.DataFrame())}

    monkeypatch.setattr(eodhd, "corporate_actions", actions)
    real, calls = eodhd.history, []

    def history(sym, key, start=None, end=None):
        calls.append(sym)
        h = real(sym, key, start, end)
        if step and sym.startswith("XRT.") and end is None:
            h = h.copy()
            on = (h.index >= pd.Timestamp(step[0])) & (h.index <= pd.Timestamp(step[1]))
            h.loc[on, "adj_close"] *= step[2]
        return h

    monkeypatch.setattr(eodhd, "history", history)
    before = store.price_rows(["XRT"], "1900-01-01", str(day - pd.Timedelta(days=1).to_pytimedelta()))
    return s, store, day, since, asked, calls, before


def _xrt_rows_kept(store, day, before):
    after = store.price_rows(["XRT"], "1900-01-01", str(day - pd.Timedelta(days=1).to_pytimedelta()))
    pd.testing.assert_frame_equal(after.sort_values("date").reset_index(drop=True),
                                  before.sort_values("date").reset_index(drop=True))


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("reason", [jobs.FUND_REFETCH_FAILED, "history not re-fetched (down)"])
def test_a_fund_stale_since_before_the_guard_landed_is_retried_on_the_guarded_path(tmp_path, world, monkeypatch,
                                                                                  reason):
    """The planner (12-23, (a)): a not-ok record the code before U-B1b wrote, in its words, is retried on the guarded
    path with the action its failed night listed, and ends once that action is settled."""
    day, since = world.dates[-4].date(), world.dates[-7].date()
    since_back = (day - since).days
    payout = {since: pd.DataFrame({"code": ["XRT"], "value": [1e-6]})}      # within rounding: about the retry
    s, store, day, since, asked, calls, before = _stale_xrt(tmp_path, world, monkeypatch, since_back, reason,
                                                            listed=payout)
    settled = []
    real_settle = refetch.settle
    monkeypatch.setattr(refetch, "settle", lambda s_, st, t, *a, **k: (settled.append(t), real_settle(s_, st, t, *a,
                                                                                                      **k))[1])
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert "XRT" in settled and "XRT.US" in calls, logged
    assert {since, since + pd.Timedelta(days=1).to_pytimedelta()} <= set(asked)
    assert store.stale_funds(day) == {} and store.stale_funds(since)["XRT"]["reason"] == reason
    _xrt_rows_kept(store, day, before)


@pytest.mark.usefixtures("fake_sources")
def test_a_stale_fund_no_list_explains_is_ok_again_when_its_history_agrees_over_the_span(tmp_path, world,
                                                                                       monkeypatch):
    """The planner's D4: re-read within the cap, no list naming an action, the factors agree: ok again, a log line,
    nothing written."""
    since_back = (world.dates[-4].date() - world.dates[-7].date()).days
    s, store, day, since, asked, calls, before = _stale_xrt(tmp_path, world, monkeypatch, since_back)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert (f"  XRT (industry fund, board only): stale since {since}; no list names an action for it since, and the "
            "history agrees with the stored rows over the span; nothing written, ok again") in logged
    assert store.stale_funds(day) == {}
    _xrt_rows_kept(store, day, before)


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("where,ok", [("in the span", False), ("a hole in the span", True),
                                      ("before the span", True)])
def test_a_stale_fund_whose_history_differs_with_no_listed_action_stays_not_ok(tmp_path, world, monkeypatch, where,
                                                                               ok):
    """The planner's D4: a step of the history's factor over the stored one in the span, at a date no list names,
    keeps the fund not ok with the reason refetch.DIFFERS_NO_LIST; a hole is excepted, as in the cross-check, and a
    step before the fund's first failed night is outside the span."""
    day = world.dates[-4].date()
    d = {"in the span": (world.dates[-30], world.dates[-6], 0.99),
         "a hole in the span": (world.dates[-6], world.dates[-6], 0.99),
         "before the span": (world.dates[-300], world.dates[-30], 0.99)}[where]
    since_back = (day - world.dates[-7].date()).days
    s, store, day, since, asked, calls, before = _stale_xrt(tmp_path, world, monkeypatch, since_back, step=d)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    _xrt_rows_kept(store, day, before)
    if ok:
        assert store.stale_funds(day) == {}, logged
        return
    assert store.stale_funds(day) == {"XRT": {"since": str(since), "reason": refetch.DIFFERS_NO_LIST}}
    assert any(x.startswith(f"  XRT (industry fund, board only): stale since {since}; no list names an action for "
                            "it since, but the history differs from the stored rows: ") for x in logged), logged



@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("night", ["listed again", "its lists unread", "its history call fails", "listing withdrawn"])
def test_a_fund_held_for_a_split_not_shown_is_judged_again_each_night_within_the_cap(tmp_path, world, monkeypatch,
                                                                                     night):
    """U-B1b's follow-up (the planner's 11:31Z, 3): a board-only fund whose split the closes did not show (a false
    two-for-one listed on its first failed night, its raw closes not halved) takes no new machinery. Each night
    within the cap its nights' lists are read again and the split settled again through the same test: still listed,
    held again, nothing written. A list that cannot be read never counts as the listing gone, and a failed history
    call keeps the record: not ok either way, nothing written. Withdrawn (no list names it now): the fund goes to
    the no-listed-action check, ok again only as its history agrees with the stored rows, nothing written."""
    day = world.dates[-4].date()
    first = world.dates[-6].date()
    since_back = (day - first).days
    why = "listed split 2: raw return +0.0% (z +0.0), after the write +100.0% (z +99.0); the closes contradict it"
    s, store, day, since, asked, calls, before = _stale_xrt(
        tmp_path, world, monkeypatch, since_back, reason=refetch.reason(refetch.SPLIT_UNSHOWN, first, 1, why))
    split = {"splits": pd.DataFrame({"code": ["XRT"], "split": ["2.000000/1.000000"]}), "dividends": pd.DataFrame()}
    none = {"splits": pd.DataFrame(), "dividends": pd.DataFrame()}

    def actions(key, d, exchange="US"):
        if night == "its lists unread" and d < day:
            raise SourceError("corporate actions: 503")
        return split if (str(d) == str(first) and night != "listing withdrawn") else none

    monkeypatch.setattr(eodhd, "corporate_actions", actions)
    if night == "its history call fails":
        real = eodhd.history

        def history(sym, key, start=None, end=None):
            if sym.startswith("XRT.") and end is None:
                raise SourceError("history: 503")
            return real(sym, key, start, end)

        monkeypatch.setattr(eodhd, "history", history)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    _xrt_rows_kept(store, day, before)
    stale = store.stale_funds(day)
    if night == "listing withdrawn":
        assert stale == {}, logged
        return
    assert set(stale) == {"XRT"} and stale["XRT"]["since"] == str(since), logged
    if night == "listed again":
        assert stale["XRT"]["reason"].startswith(f"{refetch.PAYOUT_PREFIX}: split not shown in the closes (listed "
                                                 "split 2: raw return "), stale
        assert any(f"XRT: the split ex {first} not applied: " in x and "the closes contradict it" in x
                   for x in logged), logged
    elif night == "its lists unread":
        assert "  XRT (industry fund, board only): not retried tonight; its lists were not read" in logged
    else:
        assert any(x.startswith("  XRT (industry fund, board only): re-fetch after a split or dividend failed")
                   for x in logged), logged

def _own_lists(monkeypatch, divs=(), splits=()):
    """XRT's own dividend and split lists, as eodhd.dividends and eodhd.splits serve them."""
    asked = []
    monkeypatch.setattr(eodhd, "dividends", lambda sym, key, start=None: (asked.append(("div", sym)), pd.DataFrame(
        {"value": [v for _, v in divs]}, index=[str(d) for d, _ in divs]))[1])
    monkeypatch.setattr(eodhd, "splits", lambda sym, key, start=None: (asked.append(("splits", sym)), pd.DataFrame(
        {"split": [x for _, x in splits]}, index=[str(d) for d, _ in splits]))[1])
    return asked


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("back,retried", [(refetch.RETRY_SESSIONS - 1, True), (refetch.RETRY_SESSIONS, False)])
def test_a_fund_stale_beyond_the_retry_cap_is_not_retried_and_nothing_is_written(tmp_path, world, monkeypatch, back,
                                                                                 retried):
    """The planner's D4 as corrected (12-23): RETRY_SESSIONS sessions or fewer since the first failed night
    (tonight counted) is retried; beyond, no list read for its nights, nothing written, ever, and one check a night:
    one history call and its own two lists. Here its lists name a payout neither the stored rows nor the history
    carries (a provider late with it), so the two agree and it is still not ok, its record as it was."""
    s, store, day, since, asked, calls, before = _stale_xrt(tmp_path, world, monkeypatch, back)
    ex = world.dates[-5].date()
    own = _own_lists(monkeypatch, divs=[(ex, 0.40)])
    assert refetch.nights(since, day) == back + 1
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    _xrt_rows_kept(store, day, before)
    if retried:
        assert store.stale_funds(day) == {} and since in asked
        return
    assert calls.count("XRT.US") == 1 and since not in asked and own == [("div", "XRT.US"), ("splits", "XRT.US")]
    head = (f"  XRT (industry fund, board only): stale since {since}, night {back + 1}, beyond the "
            f"{refetch.RETRY_SESSIONS}-session retry cap; not retried, nothing written")
    assert (f"{head}; dividend 0.4 ex {ex}: not in the stored factor (no step there); still not ok: for a repair "
            "by hand") in logged, logged
    assert store.stale_funds(day) == {"XRT": {"since": str(since), "reason": jobs.FUND_REFETCH_FAILED}}


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("fixed", [True, False])
def test_a_fund_beyond_the_retry_cap_repaired_by_hand_is_ok_the_next_night(tmp_path, world, monkeypatch, fixed):
    """The planner's D4 as corrected: after mca dividend --write puts the payout into the stored factor, and the
    provider's history carries it too, the next night's check records the fund ok, with nothing written. Not
    repaired (the history adjusted, the stored rows not), the two differ and it stays not ok."""
    ex = world.dates[-5].date()
    s, store, day, since, asked, calls, before = _stale_xrt(
        tmp_path, world, monkeypatch, refetch.RETRY_SESSIONS, step=("1900-01-01", world.dates[-6], 0.99))
    c = float(world.close["XRT"].loc[:world.dates[-6]].iloc[-1])
    _own_lists(monkeypatch, divs=[(ex, 0.01 * c)])
    if fixed:   # the by-hand write: the stored factor scaled by 1 - v / c before the ex-date
        rows = store.price_rows(["XRT"], "1900-01-01", "2100-01-01")
        early = pd.to_datetime(rows["date"]) < pd.Timestamp(ex)
        rows.loc[early, "adj_close"] = pd.to_numeric(rows.loc[early, "adj_close"]) * 0.99
        store.upsert_prices(rows)
        before = store.price_rows(["XRT"], "1900-01-01", str(day - pd.Timedelta(days=1).to_pytimedelta()))
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    _xrt_rows_kept(store, day, before)
    head = (f"  XRT (industry fund, board only): stale since {since}, night {refetch.RETRY_SESSIONS + 1}, beyond "
            f"the {refetch.RETRY_SESSIONS}-session retry cap; not retried, nothing written")
    if fixed:
        assert (f"{head}; the history agrees with the stored rows over the span and the stored factor carries every "
                "action its lists name since; ok again") in logged, logged
        assert store.stale_funds(day) == {}
        return
    assert any(x.startswith(f"{head}; the history differs from the stored rows: ") and
               x.endswith("still not ok: for a repair by hand") for x in logged), logged
    assert set(store.stale_funds(day)) == {"XRT"}


@pytest.mark.usefixtures("fake_sources")
def test_a_funds_split_is_applied_once_when_its_night_runs_twice(tmp_path, world, monkeypatch):
    """The reviewer's 1 (12-23), full nights: XRT splits two for one; the first entry is saved incomplete (FRED
    down) and the second recomputes the day. A fund is never in the pack, so no record of the first entry's split
    is kept: the stored factor decides, and the split's factor is 0.5 after both entries, not 0.25. In the provider's
    shape: XRT's raw prices halve from the ex-date on, in the bulk file and the history (U-B1b's follow-up, 12-23:
    a split is applied only when the closes show it). That the bulk file on the split night carries the post-split
    close is assumed, not observed; the per-symbol history's shape is (run 51236442796)."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    real_bulk, real_hist = eodhd.bulk_last_day, eodhd.history
    px = ("open", "high", "low", "close", "adj_close")

    def bulk(key, d=None, exchange="US", symbols=None):
        df = real_bulk(key, d, exchange, symbols).copy()
        on = (df.index == "XRT") & (pd.to_datetime(df["date"]) >= pd.Timestamp(day)).to_numpy()
        for c in px:
            if c in df.columns:
                df.loc[on, c] = pd.to_numeric(df.loc[on, c]) / 2
        return df

    def history(sym, key, start=None, end=None):
        h = real_hist(sym, key, start, end)
        if sym.startswith("XRT.") and len(h):
            h = h.copy()
            on = h.index >= pd.Timestamp(day)
            for c in px:
                if c in h.columns:
                    h.loc[on, c] = pd.to_numeric(h.loc[on, c]) / 2
        return h

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    monkeypatch.setattr(eodhd, "history", history)
    split = {"splits": pd.DataFrame({"code": ["XRT"], "split": ["2.000000/1.000000"]}), "dividends": pd.DataFrame()}
    none = {"splits": pd.DataFrame(), "dividends": pd.DataFrame()}
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": split if str(d) == str(day) else none)
    real, down = fred.series, [True]

    def series(sid, key, start=None):
        if down[0]:
            raise SourceError("FRED: 503")
        return real(sid, key, start)

    monkeypatch.setattr(fred, "series", series)

    def step():
        r = store.price_rows(["XRT"], "1900-01-01", str(day)).sort_values("date")
        f = (pd.to_numeric(r["adj_close"]) / pd.to_numeric(r["close"])).to_numpy(dtype=float)
        return f[-2] / f[-1]

    assert step() == pytest.approx(1.0)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert store.day_status(day) != "complete" and step() == pytest.approx(0.5), logged
    down[0] = False
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert store.day_status(day) == "complete"
    assert step() == pytest.approx(0.5), logged
    assert f"  XRT: the split ex {day} is already in the stored factor (1 / 2); nothing written" in logged
    assert store.stale_funds(day) == {}


@pytest.mark.usefixtures("fake_sources")
def test_on_a_run_for_a_past_day_a_failed_fund_refetch_writes_none_of_its_rows(tmp_path, world, monkeypatch):
    """H0: a fund named by a later list whose re-fetch fails keeps its stored rows unchanged (no row for the day),
    is not an issue, and is flagged basis_stale from the day."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["XRT"] if d > day else []})})
    real = eodhd.history

    def history(sym, key, start=None, end=None):
        if sym.startswith("XRT.") and end is None:
            raise SourceError("down")
        return real(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    before = store.price_rows(["XRT"], "1900-01-01", "2100-01-01").sort_values("date").reset_index(drop=True)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert store.day_status(day) == "complete"
    assert "  re-based 1 by corporate action: XRT; 0 more by adjusted close" in logged
    after = store.price_rows(["XRT"], "1900-01-01", "2100-01-01").sort_values("date").reset_index(drop=True)
    pd.testing.assert_frame_equal(after, before)
    assert set(store.stale_funds(day)) == {"XRT"}


@pytest.mark.usefixtures("fake_sources")
def test_on_a_run_for_a_past_day_a_fund_refetch_is_recorded_only_after_its_rows_are_stored(tmp_path, world,
                                                                                         monkeypatch):
    """H0 (the reviewer's nit): a fund flagged basis_stale whose re-fetch works stays flagged if the one write of
    the run's closes then fails, so the next run tries it again."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    store.save_fund_refetch("XRT", world.dates[-5].date(), False, "history not re-fetched (down)")
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["XRT"] if d > day else []})})

    def upsert(df):
        raise OSError("disk full")

    monkeypatch.setattr(store, "upsert_prices", upsert)
    with pytest.raises(OSError):
        jobs.run_daily(s, store, day, None, log_fn=lambda *_: None)
    assert "XRT" in store.stale_funds(day)


@pytest.mark.usefixtures("fake_sources")
def test_on_a_run_for_a_past_day_a_refetch_lacking_the_day_keeps_the_days_row(tmp_path, world, monkeypatch):
    """H0: the re-fetch replaces the run's rows only for the dates it has; the day's own row, fetched at the same
    basis, is still written when the history served lacks it."""
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": ["SPY"] if d > day else []})})
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0   # the fake re-fetch stops before the day
    assert store.day_status(day) == "complete"
    assert pd.Timestamp(day) in store.load_panel().close["SPY"].dropna().index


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
    log: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=log.append) == 0
    assert store.day_status(day) == "complete"
    # The stored reason is fixed words for a reader; the error is in the run log (the planner, 2026-12-05).
    assert store.stale_funds(day)["XRT"]["reason"] == jobs.FUND_REFETCH_FAILED
    assert any("XRT" in x and "ValueError: malformed" in x for x in log)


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


V2_FUND = {"score", "closes_60", "closes_60_gaps"}                  # closes_60_gaps since /4
V2_SENS = {"se", "typical_move", "per_typical", "beta_within_2se"}   # beta_within_2se since /3
V2_RATIO = {"levels_1y", "read_as", "also_moves_with"}
V2_BOARD = {"drivers_today", "sessions_60", "sessions_250", "read_as_note", "r2_negligible_below",
            "driver_moves", "typical_text", "closes_60_text", "score_text"}   # the last four since /4


def test_every_industries_1_number_is_unchanged():
    from pathlib import Path
    golden = json.loads((Path(__file__).parent / "golden" / "industries_v1_board.json").read_text())
    b = json.loads(json.dumps(_v1_board(), allow_nan=False))
    assert b["version"] == "industries/4" and golden["version"] == "industries/1"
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


def test_se_is_hc1_and_typical_move_uses_the_fitted_days(board_world):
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
    # industries/4 (the planner's (a)): per_typical is for the board's typical move, over the window's driver days
    assert s["per_typical"] == round(float(coef[1]) * float(np.median(np.abs(x.dropna()))), 3)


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
    assert "beta_within_2se" in b["units"] and b["version"] == "industries/4"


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
                                           "`stale` means it is from an earlier day than the board; `spans`, "
                                           "`spans_reason` and `spans_caveat` as the day's glance row has them (no "
                                           "`spans` on a day stored before it: not recorded)")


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
    assert t["y10"] == {"change": 0.7, "observed": str(p.dates[-2].date()), "stale": True,
                        **{k: dgs10[k] for k in industries.SPANS_KEYS if k in dgs10}}
    # A strip stored before spans: the entry has no spans (not recorded), never 1.
    for k in industries.SPANS_KEYS:
        dgs10.pop(k, None)
    t = industries.board(p, day, "a" * 64, glance=g)
    assert t["drivers_today"]["y10"] == {"change": 0.7, "observed": str(p.dates[-2].date()), "stale": True}
    assert not set(industries.SPANS_KEYS) & set(t["driver_moves"]["y10"])


def test_a_driver_with_nothing_usable_is_null_and_never_reads_as_unchanged(board_world):
    from dataclasses import replace
    p = board_world
    day = p.dates[-1]
    close = p.close.copy()
    close.loc[day, "IEF"] = np.nan
    b = industries.board(replace(p, close=close), day, "a" * 64)
    assert b["drivers_today"]["credit"] == {"change": None, "observed": None, "stale": None, "spans": None}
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


# ---------------------------------------------------------------- industries/4: the driver view (the planner, 2026-12-03)


def test_driver_moves_are_in_the_readers_unit_and_match_the_strip(board_world):
    """driver_moves: each driver's change and typical move in the glance strip's unit (bp for the 10-year yield, %
    for the funds, percentage points for credit), so the page prints stored numbers and never converts. The change
    is drivers_today's, the typical the median absolute daily change over the window's sessions with a value."""
    from mca import display

    p = board_world
    i = len(p.dates) - 1
    b = industries.board(p, p.dates[-1], "a" * 64)
    drv = industries.drivers(p)
    names = {rid: (kind, name) for rid, kind, name in display.GLANCE}
    for d, (rid, factor) in industries.DRIVER_GLANCE.items():
        m, t = b["driver_moves"][d], b["drivers_today"][d]
        kind, name = names[rid]
        assert (m["label"], m["unit"]) == (name, display.UNITS[kind][1])
        # The strip row's id, stored (optional within /4: absent on older /4 boards, which then show no link).
        assert m["strip_id"] == rid and rid in names
        base = {"label", "unit", "change", "observed", "stale", "typical"}
        assert base | {"strip_id", "spans"} <= set(m) <= base | industries.V4_OPTIONAL_DRIVER_MOVE
        assert all(m[k] == t[k] for k in industries.SPANS_KEYS if k in t) and set(m) - base - {"strip_id"} == (
            set(t) & set(industries.SPANS_KEYS))
        dp = industries.DRIVER_DP[m["unit"]]
        assert m["change"] == round(t["change"] / factor, dp) and (m["observed"], m["stale"]) == (t["observed"],
                                                                                                    t["stale"])
        for w, (size, min_n) in industries.WINDOWS.items():
            x = drv[d].iloc[i - size + 1:i + 1].dropna()
            assert m["typical"][w] == {"value": round(float(np.median(np.abs(x))) / factor, dp), "n": len(x),
                                       "min_n": min_n, "too_few": False}
    # board_world has no DGS10 value 3 sessions back: two daily changes lost, so 58 of the 60 sessions
    assert b["driver_moves"]["y10"]["unit"] == "bp" and b["driver_moves"]["y10"]["typical"]["w60"]["n"] == 58
    assert {m["unit"] for m in b["driver_moves"].values()} == {"bp", "%", "percentage points"}


def test_a_window_with_too_few_driver_days_has_no_typical_move():
    """The head line's typical is null exactly when its window has fewer driver values than the cells need, so a null
    typical means every cell of that window and driver is too_few; never a typical from a short sample."""
    idx = pd.bdate_range("2024-01-01", periods=300)
    drv = pd.DataFrame({d: np.random.default_rng(1).normal(size=300) for d in industries.DRIVERS}, index=idx)
    drv.iloc[-250:-100, 0] = np.nan                          # y10: 100 values in the last 250 sessions
    got = industries.window_typicals(drv, 299)
    assert got["w250"]["y10"] == (None, 100) and got["w60"]["y10"][0] is not None
    assert all(got[w][d][0] is not None for w in got for d in industries.DRIVERS if d != "y10")
    # The head line's shape, as a cell's too_few: "100 sessions, 150 needed"
    assert industries._typical_head(got["w250"]["y10"], 0.1, 1, 150) == {"value": None, "n": 100, "min_n": 150,
                                                                         "too_few": True}


def test_a_missing_or_stale_driver_is_said_once_in_its_own_terms(board_world):
    """The head line's three states: today's change, an earlier day's (stale, with the day it is for), or none (null,
    with board.missing {driver, reason}); the typical moves stand in each, as the fits read the panel."""
    from dataclasses import replace

    from mca import display

    p = board_world
    day = p.dates[-1]
    early = replace(p, close=p.close.assign(UUP=p.close["UUP"].where(p.close.index != day)),
                    macro=p.macro.assign(DGS10=p.macro["DGS10"].where(p.macro.index != day))).asof(day)
    b = industries.board(p, day, "a" * 64, glance=display.glance(early, early.returns(), day))
    m = b["driver_moves"]
    assert m["y10"]["stale"] is True and m["y10"]["observed"] < str(day.date()) and m["y10"]["change"] is not None
    assert (m["dollar"]["change"], m["dollar"]["observed"], m["dollar"]["stale"]) == (None, None, None)
    assert [x for x in b["missing"] if "driver" in x] == [{"driver": "dollar",
                                                           "reason": f"no UUP close for {day.date()} yet"}]
    assert m["oil"]["stale"] is False and all(not v["too_few"] for d in m.values() for v in d["typical"].values())


def test_per_typical_is_null_only_where_beta_is(board_world):
    b = industries.board(board_world, board_world.dates[-1], "a" * 64)
    cells = [s for r in b["funds"] for w in r["sens"].values() for s in w.values()]
    assert any(s["beta"] is None for s in cells) and any(s["beta"] is not None for s in cells)
    assert all((s["per_typical"] is None) == (s["beta"] is None) for s in cells)


def test_every_fund_figure_is_for_the_head_lines_typical_move(board_world):
    """industries/4, the planner's (a): per_typical is beta × the board's typical move for its window and driver
    (not the fund's own fitted days), from the unrounded values, so the head line's "for a rise of N" is true of
    every row; a fund with a gap in its closes included. Rows are grouped by its sign, so a detectable cell
    (beta_within_2se false) is never 0 and has beta's sign; a grey cell may round to 0, never to -0."""
    from dataclasses import replace

    close = board_world.close.copy()
    close.loc[board_world.dates[-10], "XLE"] = np.nan          # XLE's own fitted days are 58 of the 60
    p = replace(board_world, close=close)
    i = len(p.dates) - 1
    b = industries.board(p, p.dates[-1], "a" * 64)
    drv, typ = industries.drivers(p), industries.window_typicals(industries.drivers(p), i)
    daily = p.returns() * 100
    detectable = 0
    for r in b["funds"]:
        for w, (size, min_n) in industries.WINDOWS.items():
            for d, s in r["sens"][w].items():
                if s["beta"] is None:
                    continue
                y, x = daily[r["ticker"]].iloc[i - size + 1:i + 1], drv[d].iloc[i - size + 1:i + 1]
                ok = (y.notna() & x.notna()).to_numpy()
                beta = float(np.polyfit(x.to_numpy()[ok], y.to_numpy()[ok], 1)[0])
                assert s["per_typical"] == pytest.approx(round(beta * typ[w][d][0], 3), abs=1e-9), (r["ticker"], w, d)
                assert math.copysign(1, s["per_typical"]) == 1 or s["per_typical"] != 0
                if s["beta_within_2se"] is False:
                    detectable += 1
                    assert s["per_typical"] != 0 and np.sign(s["per_typical"]) == np.sign(beta), (r["ticker"], w, d)
    xle = next(r for r in b["funds"] if r["ticker"] == "XLE")["sens"]["w60"]["oil"]
    assert xle["n"] == 58 and xle["typical_move"] != round(typ["w60"]["oil"][0], 3)     # its own days differ
    assert detectable > 20


def test_every_null_close_in_the_line_says_why():
    """closes_60_gaps: the runs of sessions in closes_60 with no close, each with its reason, so a null point is
    never unexplained (the planner, 2026-12-03)."""
    from dataclasses import replace

    p = board_panel()
    p = board_panel(listed={"HACK": str(p.dates[-30].date())})
    close = p.close.copy()
    close.loc[p.dates[-10]:p.dates[-9], "XLE"] = np.nan
    b = industries.board(replace(p, close=close), p.dates[-1], "a" * 64)
    rows = {r["ticker"]: r for r in b["funds"]}
    assert rows["XLE"]["closes_60_gaps"] == [{"from": str(p.dates[-10].date()), "to": str(p.dates[-9].date()),
                                              "reason": industries.GAP_NONE}]
    assert rows["HACK"]["closes_60_gaps"] == [{"from": b["sessions_60"][0], "to": str(p.dates[-31].date()),
                                               "reason": industries.GAP_BEFORE_FIRST}]
    for r in b["funds"]:
        nulls = {s for s, v in zip(b["sessions_60"], r["closes_60"]) if v is None}
        runs = {s for g in r["closes_60_gaps"] for s in b["sessions_60"] if g["from"] <= s <= g["to"]}
        assert nulls == runs, r["ticker"]


def test_the_driver_view_sentences_say_co_movement_not_cause():
    """No cause words in the reader sentences; a key name in backticks (`since`) is a field, not a word."""
    import re

    from test_code_written_text import CAUSAL

    for text in (industries.TYPICAL_TEXT, industries.CLOSES_60_TEXT, industries.SCORE_TEXT):
        words = re.sub(r"`[^`]+`", "", text)
        assert not CAUSAL.search(words), CAUSAL.search(words)
    assert "median" in industries.TYPICAL_TEXT and "rose" in industries.TYPICAL_TEXT


def test_the_percentile_legend_says_what_is_stored_without_z(board_world):
    """score_text (the planner, 2026-12-03): the stored percentile in words, printable verbatim; no z, no key names.
    Its numbers are the scoring's own (robust.score's 2520 prior changes, ties counted half), checked on a cell."""
    import inspect
    import re

    from mca.stats import robust

    t = industries.SCORE_TEXT
    assert not re.search(r"\bz\b|_|`", t) and "2,520" in t and "tie counted as half" in t
    assert inspect.signature(robust.score).parameters["pct_lookback"].default == 2520
    b = industries.board(board_world, board_world.dates[-1], "a" * 64)
    assert b["score_text"] == t and "score_text" not in b["units"]
    x = next(r for r in b["funds"] if r["score"]["d1"]["percentile"] is not None)["score"]["d1"]
    assert 0 <= x["percentile"] <= 1 and x["n_history"] <= 2520


def test_the_units_text_does_not_pair_typical_move_with_per_typical():
    """industries/4 (the reviewer's nit, the planner, 2026-12-03): per_typical is for the board's typical move, so the
    units text names driver_moves and says beta times typical_move is not it; typical_move's says it is not the size
    per_typical is for. Stored /2 and /3 rows keep their text (UNITS_V3, which the /3 fixture is written with)."""
    u = industries.UNITS
    assert "driver_moves" in u["per_typical"] and "not beta times typical_move" in u["per_typical"]
    assert "not the size per_typical is for" in u["typical_move"]
    assert "do not add up across drivers" in u["per_typical"]
    assert set(industries.UNITS_V3) == {"typical_move", "per_typical"}
    assert all(industries.UNITS_V3[k] != u[k] for k in industries.UNITS_V3)
