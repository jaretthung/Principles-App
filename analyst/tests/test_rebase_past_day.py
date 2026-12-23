"""H0: a run for a past day re-bases every name with a split or dividend dated from the day to the run date.

The provider answers a past day at its present basis: the bulk file's adjusted close for the day, and any
history it serves, carry every split and dividend up to the run date, while the stored closes before the day
carry only those up to their own night. These tests play the provider that way (`_world`): for the name `t`,
every adjusted close dated before the ex-date is `factor` times its close."""

import hashlib
import json
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
from test_jobs import (  # noqa: F401 - fake_sources is a fixture
    _booted,
    _session_bars,
    fake_sources,
)
from test_surprise_facts_guard import _bad, _facts

from mca import jobs
from mca.data import eodhd, fred
from mca.data.http import SourceError
from mca.stats import events, timing
from mca.store import ResaveRefused

EMPTY = {"splits": pd.DataFrame(), "dividends": pd.DataFrame()}


def _world(monkeypatch, panel, t, ex, factor, *, kind="dividends", listed=True, refetch_upto=None, fail=False,
           failing_list_day=None):
    """The provider at the run date: `t` has a `kind` dated `ex`; `calls` records what was asked."""
    real_bulk, real_history = eodhd.bulk_last_day, eodhd.history
    calls = {"actions": [], "history": []}
    ex = pd.Timestamp(ex)

    def basis(b, sym):
        if sym.rsplit(".", 1)[0] == t and len(b):
            b = b.copy()
            b.loc[b.index < ex, "adj_close"] = b.loc[b.index < ex, "close"] * factor
        return b

    def bulk(key, day=None, exchange="US", symbols=None):
        df = real_bulk(key, day, exchange, symbols)
        if t in df.index and pd.Timestamp(day) < ex:
            df.at[t, "adj_close"] = df.at[t, "close"] * factor
        return df

    def history(sym, key, start=None, end=None):
        calls["history"].append((sym, str(start), str(end)))
        if end is None and sym.rsplit(".", 1)[0] == t:   # the re-fetch: every close the provider has
            if fail:
                raise SourceError("HTTP 502")
            return basis(real_history(sym, key, start, refetch_upto or panel.dates[-1]), sym)
        return basis(real_history(sym, key, start, end), sym)

    def actions(key, d, exchange="US"):
        calls["actions"].append(str(d))
        if failing_list_day is not None and str(d) == str(failing_list_day):
            raise SourceError("EODHD: 503")
        if listed and pd.Timestamp(d) == ex:
            if kind == "dividends":   # the amount `factor` implies on the close before ex (the planner's Q6)
                return {**EMPTY, kind: pd.DataFrame({"code": [t], "value": [_amount(panel, t, ex, factor)]})}
            return {**EMPTY, kind: pd.DataFrame({"code": [t]})}
        return EMPTY

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    monkeypatch.setattr(eodhd, "history", history)
    monkeypatch.setattr(eodhd, "corporate_actions", actions)
    monkeypatch.setattr(eodhd, "intraday", lambda sym, key, d, interval="5m": _session_bars(
        panel, d, sym.rsplit(".", 1)[0]) if sym.rsplit(".", 1)[0] in panel.close.columns else pd.DataFrame())
    return calls


def _amount(panel, t, ex, factor):
    """The payout that scales the closes before `ex` by `factor`: the close on the session before x (1 - factor)."""
    c = panel.close[t].loc[:pd.Timestamp(ex) - pd.Timedelta(days=1)].dropna()
    return float(c.iloc[-1]) * (1.0 - factor)


def _true_return(panel, t, day):
    c = panel.close[t].loc[:pd.Timestamp(day)].dropna()
    return float(c.iloc[-1] / c.iloc[-2] - 1)


def _stored_return(store, t, day):
    c = store.load_panel().close[t].loc[:pd.Timestamp(day)].dropna()
    return float(c.iloc[-1] / c.iloc[-2] - 1)


def _rows(store, t):
    return store.price_rows([t], "1900-01-01", "2100-01-01").sort_values("date").reset_index(drop=True)


def _pack_bytes(tmp_path, day):
    return (tmp_path / "cache" / "results" / f"{day}.json").read_bytes()


@pytest.mark.usefixtures("fake_sources")
def test_a_dividend_after_the_day_is_re_based_and_the_days_return_is_true(tmp_path, panel,
                                                                           monkeypatch):
    """(a) SPY goes ex-dividend after the day, before the run date: re-based by corporate action, the day's stored
    return is the true one, it is neither timed nor given a 30-minute reaction, and the rows the re-fetch stores
    after the day leave the day's pack unchanged (run_day's panel.asof)."""
    day, ex, t = panel.dates[-4].date(), panel.dates[-2].date(), "SPY"
    packs = {}
    plain = {f: getattr(eodhd, f) for f in ("bulk_last_day", "history", "corporate_actions", "intraday")}
    for name, upto in (("through_run_date", None), ("through_day", pd.Timestamp(day))):
        for f, fn in plain.items():   # each run boots on the plain provider, not on the last run's world
            monkeypatch.setattr(eodhd, f, fn)
        root = tmp_path / name
        s, store = _booted(root, monkeypatch)
        calls = _world(monkeypatch, panel, t, ex, 0.98, refetch_upto=upto)
        logged = []
        assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
        assert store.day_status(day) == "complete"
        assert f"  re-based 1 by corporate action: {t}; 0 more by adjusted close" in logged
        # A dividend moves adjusted closes only: no raw close is restated, and the total says so (the planner).
        assert [m for m in logged if "restated" in m] == [
            "  restated closes tonight: 0 stored closes across 1 re-fetched name"]
        assert _stored_return(store, t, day) == pytest.approx(_true_return(panel, t, day), abs=1e-12)
        # The lists for every day from the day to the run date, the day included (the clock is patched to
        # call every calendar day a trading day).
        span = pd.date_range(day, panel.dates[-1].date(), freq="D")
        assert calls["actions"] == [str(d.date()) for d in span]
        packs[name] = _pack_bytes(root, day)
        later = store.load_panel().close[t].loc[pd.Timestamp(day) + pd.Timedelta(days=1):].dropna()
        assert (len(later) > 0) == (upto is None)   # the re-fetch stored rows after the day
        # The 30-minute reaction the run blanks (no_30m) is measured on the reacting session's own basis (the root
        # fix, 2026-12-05): the raw bar over the raw base, not over a base re-based by the dividend.
        p = store.load_panel(intraday_day=day).asof(day)
        cpi = next(e for e in p.events.to_dict("records") if e["event_key"] == "CPI")
        (r30,) = [r["r_30m"] for r in events.reactions_for(p, cpi) if r["ticker"] == t]
        (r30_old,) = [r["r_30m"] for r in events.reactions_for(replace(p, session_basis={}), cpi) if r["ticker"] == t]
        assert r30 == pytest.approx(0.014938098487687235, rel=1e-9)
        assert r30_old == pytest.approx(0.03565112090580347, rel=1e-9)   # the formula before the fix
        assert r30 == pytest.approx(_true_return(panel, t, day), rel=1e-9)   # flat bars at the close: the true return
    assert packs["through_run_date"] == packs["through_day"]
    pack = json.loads(packs["through_run_date"])
    rx = [r for r in pack["reactions"] if r["ticker"] == t]
    assert rx and all(r["r_30m"] is None and r["r_30m_reason_key"] == events.R30_REBASED
                      and r["r_30m_reason"].startswith(f"{t}: no 30-minute reaction on a run for a past day")
                      for r in rx)
    others = [r for r in pack["reactions"] if r["ticker"] != t]
    assert others and not any("r_30m_reason_key" in r or "r_30m_reason" in r for r in others)
    assert any(r["r_30m"] is not None for r in others)
    for c in pack["cards"]:
        tm = c.get("timing") or {}
        drv = ((c.get("lead") or {}).get("detail") or {}).get("driver")
        if tm.get("reason_key") == timing.REBASED:
            assert c.get("ticker") == t or drv == t
            assert tm["status"] == "unavailable"
        elif tm.get("applicable") and (c.get("ticker") == t or (c.get("check") == "own_way" and drv == t)):
            raise AssertionError(f"{c.get('id')} was timed across two bases")


@pytest.mark.usefixtures("fake_sources")
def test_a_past_days_re_fetch_records_a_corrected_raw_close_in_the_pack_and_writes_as_before(tmp_path, panel,
                                                                                            monkeypatch):
    """U-B2a, the whole night: a run for a past day re-fetches SPY for a payout after the day, and the provider has
    revised one older raw close by a cent. The compare runs on the rows as stored before the history is written,
    so the day's pack records the correction, within the bound; the history is then written in full as before
    (U-B2b bounds that write)."""
    day, ex, t = panel.dates[-4].date(), panel.dates[-2].date(), "SPY"
    fixed = panel.dates[-12]
    s, store = _booted(tmp_path, monkeypatch)
    _world(monkeypatch, panel, t, ex, 0.98)
    inner = eodhd.history

    def history(sym, key, start=None, end=None):
        h = inner(sym, key, start, end)
        if end is None and sym.rsplit(".", 1)[0] == t and fixed in h.index:
            h = h.copy()
            f = h.at[fixed, "adj_close"] / h.at[fixed, "close"]
            h.at[fixed, "close"] = h.at[fixed, "close"] + 0.01
            h.at[fixed, "adj_close"] = h.at[fixed, "close"] * f
        return h

    monkeypatch.setattr(eodhd, "history", history)
    was = float(_rows(store, t).set_index("date").loc[fixed, "close"])
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    basis = json.loads(_pack_bytes(tmp_path, day))["completeness"]["basis"]
    (c,) = basis["price_corrections"][t]
    assert c["date"] == str(fixed.date()) and c["within"] is True and c["stored"] == pytest.approx(was)
    assert c["provider"] == pytest.approx(was + 0.01)
    assert basis["price_counts"] == {"names_compared": 1, "names_within": 1, "rows_within": 1, "names_over": 0,
                                     "rows_over": 0}
    assert ("  price corrections in re-fetched histories: 1 within the bound on 1 of 1 name compared (100%); "
            "0 over it on 0 (0%)") in logged
    assert float(_rows(store, t).set_index("date").loc[fixed, "close"]) == pytest.approx(was + 0.01)


@pytest.mark.parametrize("fail", [False, True])
@pytest.mark.usefixtures("fake_sources")
def test_a_split_after_the_day_is_re_based_or_held_back_with_its_rows_unchanged(tmp_path, panel,
                                                                                 monkeypatch, fail):
    """(b) A two-for-one split after the day. Re-fetched: the stored history is on the new basis and the day's
    return is true. The re-fetch fails: the name is held back, none of its rows is written (its stored rows
    are byte-unchanged), and the day is incomplete."""
    s, store = _booted(tmp_path, monkeypatch)
    day, ex = panel.dates[-4].date(), panel.dates[-3].date()
    t = min(panel.meta[panel.meta["asset_class"] == "stock"].index)
    before = _rows(store, t)
    _world(monkeypatch, panel, t, ex, 0.5, kind="splits", fail=fail)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert f"  re-based 1 by corporate action: {t}; 0 more by adjusted close" in logged
    pack = store.load_pack(day)
    if not fail:
        assert store.day_status(day) == "complete"
        old = panel.close[t].loc[:pd.Timestamp(day) - pd.Timedelta(days=1)].dropna()
        assert np.allclose(store.load_panel().close[t].reindex(old.index), old * 0.5)
        assert _stored_return(store, t, day) == pytest.approx(_true_return(panel, t, day), abs=1e-12)
        assert t not in pack["held_back"]
    else:
        assert store.day_status(day) == "incomplete"
        pd.testing.assert_frame_equal(_rows(store, t), before)
        assert any(m.startswith(f"  {t}: re-fetch after a split or dividend failed") and "none of its rows written"
                   in m for m in logged)
        assert "not re-fetched" in pack["held_back"][t]
        assert f"{t} held back: history not re-fetched after a split or dividend" in pack["completeness"]["reasons"]


# Same-night run of this scenario on the same code without H0: the pack's bytes and the provider calls,
# pinned. A commit that changes the pack moves the pin to what the code without H0 gives.
# Moved by the reason cleanup (2026-12-05): conditions.missing[0].reason "fetch failed: TimeoutError" -> "fetch failed
# tonight", the only change (the pack was 7f25a57d...c23dc9ed).
# Moved by P2b (2026-12-05: first prints rounded to 4 dp where derived and where read; the pack was 74c5f04b...109f491c).
# This scenario's fake CPI prints are all 0.2, so every surprise is float noise of the 3-print mean (about 1e-16):
# display.surprise_history sizes (noise ratios, e.g. 4.0 and -2.67) all become -1.0, surprises.items[0].direction
# "at the stand-in" -> "below the stand-in" and event_explainers expectations.size 0.0 -> -1.0. model_view for /4 is
# unchanged; for /5 (explainers) only that size moves. The noise itself predates P2b (score and sizes size an
# unrounded surprise): a ruling for the planner, not fixed here.
# Moved by P2b' (2026-12-05, the planner: the defect fix; the pack was 3bf16c9e...d39d6c7f2): the surprise and its typical
# are kept to 4 dp, so each repeat is surprise 0.0, size 0.0, "at the stand-in" (surprises.items[0].direction "below the
# stand-in" -> "at the stand-in", event_explainers expectations.size -1.0 -> 0.0, every display.surprise_history size
# -1.0 -> 0.0), and each item gains size_reason_key (null: sized). Against P2a's pack only the history sizes move (the
# residue ratios 4.0, -2.67, ... -> 0.0); model_view for /4 and /5 is identical to P2a's.
SAME_NIGHT_PACK_SHA256 = "73a1182d550c9e5e2d7e645e6873608d3ca3675151bb36a21b42e15050739dd4"
SAME_NIGHT_CALLS_SHA256 = "6817265b0b40392789dd12dd8d09f88a1100eb795bbed4444fd4a9a32adff233"


@pytest.mark.usefixtures("fake_sources")
def test_a_same_night_run_is_unchanged(tmp_path, panel, monkeypatch):
    """(c) The day is the run date: one list call, for the day; the same calls and the same pack bytes as before
    H0 (both pinned on the same code without H0), and no re-based line."""
    s, store = _booted(tmp_path, monkeypatch)
    day, t = panel.dates[-4].date(), "SPY"
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    # SPY ex-dividend on the day itself: the existing path. The provider has nothing after the day yet.
    calls = _world(monkeypatch, panel, t, day, 0.98, refetch_upto=pd.Timestamp(day))
    own = []     # the name's own lists: read only before a refusal a listed payout could explain (U-B1b), never here
    monkeypatch.setattr(eodhd, "dividends", lambda *a, **k: own.append(a) or pytest.fail("own dividends read"))
    monkeypatch.setattr(eodhd, "splits", lambda *a, **k: own.append(a) or pytest.fail("own splits read"))
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert calls["actions"] == [str(day)] and own == []
    assert not any("re-based" in m for m in logged)
    got = _pack_bytes(tmp_path, day)
    assert b'"reason_key"' not in got and b"r_30m_reason" not in got    # H0's keys (not size_reason_key, P2b')
    # P2b' (the planner, 2026-12-05): the repeated prints are "at the stand-in" with size 0.0, never residue sized.
    pack = json.loads(got)
    assert [(i["series"], i["surprise"], i["direction"], i["size"]) for i in pack["surprises"]["items"]] == [
        ("CPIAUCSL", 0.0, "at the stand-in", 0.0), ("CPILFESL", 0.0, "at the stand-in", 0.0)]
    assert [(w, why) for w, f, parent in _facts(pack) if (why := _bad(f, parent))] == []
    assert hashlib.sha256(got).hexdigest() == SAME_NIGHT_PACK_SHA256
    seen = json.dumps(calls, sort_keys=True).encode()
    assert hashlib.sha256(seen).hexdigest() == SAME_NIGHT_CALLS_SHA256


@pytest.mark.usefixtures("fake_sources")
def test_an_adjusted_close_unlike_the_close_re_bases_a_name_no_list_names(tmp_path, panel, monkeypatch):
    """(d) The lists name nothing, but the day's row has an adjusted close unlike its close: re-based by
    adjusted close, counted in M, and the day's return is true."""
    s, store = _booted(tmp_path, monkeypatch)
    day, ex = panel.dates[-4].date(), panel.dates[-2].date()
    t = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[1]
    _world(monkeypatch, panel, t, ex, 0.97, listed=False)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert f"  re-based 0 by corporate action; 1 more by adjusted close: {t}" in logged
    assert _stored_return(store, t, day) == pytest.approx(_true_return(panel, t, day), abs=1e-12)


@pytest.mark.usefixtures("fake_sources")
def test_a_failed_list_for_any_day_refuses_the_run_before_any_write(tmp_path, panel, monkeypatch):
    """(e) The reviewer and the planner (2026-12-05): one list that fails, for any day from the day to the run
    date, fails the run with one line naming that day, and nothing is written."""
    s, store = _booted(tmp_path, monkeypatch)
    day, ex = panel.dates[-4].date(), panel.dates[-2].date()
    snap = {p.relative_to(tmp_path): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    _world(monkeypatch, panel, "SPY", ex, 0.98, failing_list_day=ex)
    # Plan 4(e): the refusal comes before the lagging-row lines, which a past day logs as if every list was read.
    monkeypatch.setattr(jobs, "log_lagging", lambda *a, **k: (_ for _ in ()).throw(AssertionError("reached")))
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 1
    assert logged[-1].startswith(f"::error::{day}: the split and dividend list for {ex} could not be fetched")
    assert "nothing was written" in logged[-1]
    assert {p.relative_to(tmp_path): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()} == snap
    assert store.day_status(day) is None


def test_a_re_based_name_is_not_timed_and_others_are_as_before(panel):
    """(f) timing.for_card: the re-based name, and an own_way card whose driver is re-based, are unavailable with
    reason_key not_timed_rebased; any other card is timed exactly as without `untimed`."""
    day = panel.dates[-4]
    sessions = {t: {"bars": _session_bars(panel, day, t), "open": float(panel.close[t].loc[day]),
                    "close": float(panel.close[t].loc[day])} for t in ("SPY", "QQQ")}
    returns = {t: _true_return(panel, t, day) for t in ("SPY", "QQQ")}
    typical = {t: 0.001 for t in ("SPY", "QQQ")}
    untimed = {"SPY": jobs.REBASED_BY_ACTION}
    size = {"check": "size", "ticker": "SPY"}
    got = timing.for_card(size, day, sessions, returns, typical, untimed=untimed)
    assert got["status"] == "unavailable" and got["reason_key"] == timing.REBASED
    assert got["reason"] == f"SPY: {timing.REBASED_TEXT}"
    own = {"check": "own_way", "ticker": "QQQ", "lead": {"detail": {"driver": "SPY", "beta": 1.0}}}
    got = timing.for_card(own, day, sessions, returns, typical, untimed=untimed)
    assert got["reason_key"] == timing.REBASED and got["reason"] == f"driver SPY: {timing.REBASED_TEXT}"
    other = {"check": "size", "ticker": "QQQ"}
    assert timing.for_card(other, day, sessions, returns, typical, untimed=untimed) == timing.for_card(
        other, day, sessions, returns, typical)
    assert "reason_key" not in timing.for_card(other, day, sessions, returns, typical, untimed=untimed)


def test_the_30_minute_reaction_reason_is_on_the_re_based_rows_only():
    rx = pd.DataFrame([{"ticker": "SPY", "r_30m": 0.01, "r_close": 0.02},
                       {"ticker": "TLT", "r_30m": -0.01, "r_close": 0.0}])
    assert events.no_30m(rx, {}) is rx
    assert events.no_30m(rx, {"HYG": "x"}) is rx
    out = [events.record(r) for r in events.no_30m(rx, {"SPY": "x"}).to_dict("records")]
    assert np.isnan(out[0]["r_30m"]) and out[0]["r_close"] == 0.02
    assert out[0]["r_30m_reason_key"] == events.R30_REBASED and out[0]["r_30m_reason"].startswith("SPY: ")
    assert out[1] == {"ticker": "TLT", "r_30m": -0.01, "r_close": 0.0}


@pytest.mark.usefixtures("fake_sources")
def test_a_lagging_bulk_row_is_not_written_on_a_run_for_a_past_day(tmp_path, panel, monkeypatch):
    """(g) The bulk file serves a name's older row: on a run for a past day it is never written over the row
    stored on that row's own night, and the log names it."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    prev = panel.dates[-5]
    t = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[2]
    _world(monkeypatch, panel, "SPY", panel.dates[-2].date(), 1.0, listed=False)
    plain_bulk = eodhd.bulk_last_day

    def bulk(key, day=None, exchange="US", symbols=None):
        df = plain_bulk(key, day, exchange, symbols)
        df.at[t, "date"] = prev
        df.at[t, "adj_close"] = df.at[t, "close"] * 0.9   # at today's basis: unlike the stored row
        return df

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    before = _rows(store, t)
    before = before[pd.to_datetime(before["date"]) == prev].reset_index(drop=True)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert any(m.startswith(f"  1 bulk-file rows dated before {day} not written (each is its own day's row") and t in m
               for m in logged)
    after = _rows(store, t)
    pd.testing.assert_frame_equal(after[pd.to_datetime(after["date"]) == prev].reset_index(drop=True), before)


@pytest.mark.usefixtures("fake_sources")
def test_the_log_line_prints_none_re_based(tmp_path, panel, monkeypatch):
    """(h) A run for a past day with no split, no dividend and no adjusted close unlike its close."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    _world(monkeypatch, panel, "SPY", panel.dates[-2].date(), 1.0, listed=False)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    assert "  re-based 0 by corporate action; 0 more by adjusted close" in logged


def _serve(monkeypatch, panel):
    monkeypatch.setattr(eodhd, "intraday", lambda sym, key, d, interval="5m": _session_bars(
        panel, d, sym.rsplit(".", 1)[0]) if sym.rsplit(".", 1)[0] in panel.close.columns else pd.DataFrame())


@pytest.mark.usefixtures("fake_sources")
def test_a_same_night_30_minute_reaction_is_the_formula_before_the_root_fix_to_the_bit(tmp_path, panel, monkeypatch):
    """The r_30m root fix (2026-12-05) on every run day of the fake world, saved the night it happened: the stored
    close / adj_close of each reacting session is exactly 1.0, and every 30-minute reaction, in the pack and
    recomputed, has the bits of the formula without the basis (a pre-market and an in-session release each day)."""
    s, store = _booted(tmp_path, monkeypatch)
    days = [d.date() for d in panel.dates[-4:]]
    monkeypatch.setattr(fred, "release_dates", lambda key, start, end: pd.DataFrame(
        [{"event_key": f"{k}{i}", "name": f"release {k}{i}", "date": pd.Timestamp(d), "time_et": t, "source": "fred"}
         for i, d in enumerate(days) for k, t in (("PRE", "08:30"), ("MID", "10:00"))]))
    _serve(monkeypatch, panel)
    compared = 0
    for d in days:
        monkeypatch.setattr(jobs, "today_et", lambda d=d: d)
        assert jobs.run_daily(s, store, d, None, log_fn=lambda *_: None) == 0
        p = store.load_panel(intraday_day=d).asof(d)
        factors = {by[pd.Timestamp(d)] for by in p.session_basis.values() if pd.Timestamp(d) in by}
        assert factors == {1.0}
        stored = {(r["event_key"], r["ticker"]): r["r_30m"] for r in store.load_pack(d)["reactions"]}
        for ev in p.events[pd.to_datetime(p.events["date"]).dt.date == d].to_dict("records"):
            new = events.reactions_for(p, ev)
            old = events.reactions_for(replace(p, session_basis={}), ev)
            assert [r["r_30m"] for r in new] == [r["r_30m"] for r in old] and new
            for r in new:
                if np.isfinite(r["r_30m"]):
                    assert np.float64(r["r_30m"]).tobytes() == np.float64(stored[(ev["event_key"], r["ticker"])]).tobytes()
                    compared += 1
    assert compared >= 2 * len(days)


@pytest.mark.usefixtures("fake_sources")
def test_analyse_and_recompute_keep_the_names_the_saving_run_re_based(tmp_path, panel, monkeypatch):
    """A2 and A3: a day saved by a run for a past day, analysed again (a re-save) or recomputed in memory, keeps the
    re-based names the pack records (r_30m_rebased, not_timed_rebased): the same pack, its hash kept."""
    s, store = _booted(tmp_path, monkeypatch)
    day, ex, t = panel.dates[-4].date(), panel.dates[-2].date(), "SPY"
    _world(monkeypatch, panel, t, ex, 0.98)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    saved, h = _pack_bytes(tmp_path, day), store.stored_pack_hash(day)
    pack = json.loads(saved)
    assert jobs.recorded_rebased(pack) == {t: jobs.RECORDED_REBASED}
    assert any(r.get("r_30m_reason_key") == events.R30_REBASED for r in pack["reactions"])
    res = jobs.recompute(s, store, day)
    assert res.rebased == {t: jobs.RECORDED_REBASED}
    got = json.loads(json.dumps(res.data_pack(), default=str))
    assert [r for r in got["reactions"] if r["ticker"] == t] == [r for r in pack["reactions"] if r["ticker"] == t]
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert _pack_bytes(tmp_path, day) == saved and store.stored_pack_hash(day) == h
    # Nothing else is inferred: the stored rows' basis alone re-bases no name on a re-analysis.
    assert jobs.recorded_rebased({"reactions": [{"ticker": "TLT", "r_30m": 0.01}], "cards": []}) == {}


def test_the_recorded_driver_is_the_one_the_timing_reason_names():
    rb = {"reason_key": timing.REBASED, "status": "unavailable"}
    cards = [{"ticker": "NVDA", "check": "own_way", "lead": {"detail": {"driver": "SOXX"}},
              "timing": {**rb, "reason": "driver SOXX: not timed on a run for a past day"}},
             {"ticker": "AAPL", "check": "own_way", "lead": {"detail": {"driver": "QQQ"}},
              "timing": {**rb, "reason": "AAPL: not timed on a run for a past day"}},
             {"ticker": "MSFT", "timing": {"status": "ok", "reason_key": None}}]
    assert jobs.recorded_rebased({"cards": cards}) == {"AAPL": jobs.RECORDED_REBASED, "SOXX": jobs.RECORDED_REBASED}


def _close_floats(a, b, path=""):
    """`a` and `b` have the same keys and values, numbers equal within 1e-12 relative (the last bits of a statistic
    on re-based adjusted closes may differ)."""
    if isinstance(a, dict):
        assert isinstance(b, dict) and a.keys() == b.keys(), path
        for k in a:
            _close_floats(a[k], b[k], f"{path}/{k}")
    elif isinstance(a, list):
        assert isinstance(b, list) and len(a) == len(b), path
        for i, (x, y) in enumerate(zip(a, b)):
            _close_floats(x, y, f"{path}[{i}]")
    elif isinstance(a, float) and isinstance(b, (int, float)) and not isinstance(b, bool):
        assert b == pytest.approx(a, rel=1e-12, abs=1e-15), path
    else:
        assert a == b, path


@pytest.mark.usefixtures("fake_sources")
def test_a_same_night_day_re_analysed_after_a_later_dividend_keeps_its_30_minute_reactions(tmp_path, panel,
                                                                                           monkeypatch):
    """A1 (the planner, 2026-12-05): a day saved the night it happened, then HYG goes ex-dividend and its history is
    re-based; analyse the day again. Every 30-minute reaction is the one saved (before the root fix HYG's moved by
    the dividend), and the pack is the stored one by value. Its bytes and hash may move in the last bits of
    statistics on re-based adjusted closes (a glance z, the r_30m base): that was so before this unit. Since plan 2
    (the planner, 2026-12-05) a day stored complete is never re-saved for such a difference: `analyse` refuses and
    writes nothing, so the reactions are checked on the recomputed pack in memory."""
    s, store = _booted(tmp_path, monkeypatch)
    day, t = panel.dates[-4].date(), "HYG"
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    _serve(monkeypatch, panel)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    saved = json.loads(_pack_bytes(tmp_path, day))
    rx = {(r["event_key"], r["ticker"]): r for r in saved["reactions"]}
    assert rx[("CPI", t)]["r_30m"] is not None
    rows = store.price_rows([t], "1900-01-01", "2100-01-01")    # the re-fetch after a later dividend
    m = pd.to_datetime(rows["date"]) < panel.dates[-2]
    rows.loc[m, "adj_close"] = rows.loc[m, "close"] * 0.995
    store.upsert_prices(rows)
    with pytest.raises(ResaveRefused, match="refused: the day is stored complete") as err:
        jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    # The planner (2026-12-05): a harmless refusal says what kind of difference it is.
    assert err.value.last_digit
    assert f"). last-digit differences only on 2 fields after a later price adjustment on {t}. What differs: " in str(
        err.value)
    assert json.loads(_pack_bytes(tmp_path, day)) == saved
    again = json.loads(json.dumps(jobs.recompute(s, store, day).data_pack(), default=str))
    _close_floats(saved, again)
    for r in again["reactions"]:
        assert r["r_30m"] == pytest.approx(rx[(r["event_key"], r["ticker"])]["r_30m"], rel=1e-12)
    # The formula before the root fix, on the re-based store: HYG's 30-minute reaction moves by the dividend.
    p = store.load_panel(intraday_day=day).asof(day)
    cpi = next(e for e in p.events.to_dict("records") if e["event_key"] == "CPI")
    (old,) = [r["r_30m"] for r in events.reactions_for(replace(p, session_basis={}), cpi) if r["ticker"] == t]
    assert abs(old - rx[("CPI", t)]["r_30m"]) > 0.004


def test_a_session_basis_needs_both_prices_positive(caplog):
    """The reviewer and the planner (2026-12-05): a stored close or adjusted close of 0, below 0 or missing gives no
    factor (absent: 1.0, the behaviour before the root fix), so neither the retime's after-action test nor a 30-minute
    reaction's base divides by it or by 0. A price at or below 0 is named in the run log; nothing is stored."""
    from mca.store import session_basis

    d = pd.Timestamp("2025-06-25")
    prices = pd.DataFrame({"date": [d] * 6, "ticker": ["OK", "C0", "A0", "NEG", "NAN", "DIV"],
                           "close": [10.0, 0.0, 10.0, -1.0, np.nan, 10.0],
                           "adj_close": [10.0, 10.0, 0.0, 10.0, 10.0, 9.95]})
    with caplog.at_level("WARNING", logger="mca.store"):
        assert session_basis(prices, d) == {"OK": {d: 1.0}, "DIV": {d: 10.0 / 9.95}}
    named = [r.getMessage() for r in caplog.records if r.name == "mca.store"]
    assert len(named) == 3 and all("2025-06-25" in m and "taken as 1.0" in m for m in named)
    assert {m.split()[2] for m in named} == {"C0", "A0", "NEG"}           # a missing price is not a warning


@pytest.mark.usefixtures("fake_sources")
def test_a_stored_close_of_zero_leaves_the_30_minute_base_as_before_the_root_fix(tmp_path, panel, monkeypatch):
    """The planner (2026-12-05): HYG's stored close for the reacting session is 0 (adjusted close above 0): no factor,
    so its 30-minute reaction is the formula without the basis, never a base of 0."""
    s, store = _booted(tmp_path, monkeypatch)
    day, t = panel.dates[-4].date(), "HYG"
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    _serve(monkeypatch, panel)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    rows = store.price_rows([t], "1900-01-01", "2100-01-01")
    rows.loc[pd.to_datetime(rows["date"]) == pd.Timestamp(day), "close"] = 0.0
    store.upsert_prices(rows)
    p = store.load_panel(intraday_day=day).asof(day)
    assert t not in p.session_basis
    cpi = next(e for e in p.events.to_dict("records") if e["event_key"] == "CPI")
    new = {r["ticker"]: r["r_30m"] for r in events.reactions_for(p, cpi)}
    old = {r["ticker"]: r["r_30m"] for r in events.reactions_for(replace(p, session_basis={}), cpi)}
    assert np.isfinite(new[t]) and new[t] == old[t]


def _same_night(tmp_path, panel, monkeypatch, *, factor, recovered, listed, old, no_row=False, drop=False):
    """Plan 4(e): a same-night run whose bulk file carries only the day before for one stock (its last close, its
    adjusted close at `factor` x its close). `old` writes that lagging row over the stored one first, as the code
    before plan 4(e) did inside update_day. `no_row`: the bulk file has no row for the stock at all. `drop`: the
    stock's raw close tonight shows the listed payout's drop, and the provider's history before tonight is adjusted
    for it. Returns the night's pack bytes and stored hash, the stock's stored rows after the run."""
    day, prev = panel.dates[-4].date(), panel.dates[-5]
    t = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[2]
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    s, store = _booted(tmp_path, monkeypatch)
    plain_bulk, plain_history = eodhd.bulk_last_day, eodhd.history

    def bulk(key, day=None, exchange="US", symbols=None):
        df = plain_bulk(key, day, exchange, symbols)
        if no_row:
            return df.drop(index=t)
        df.loc[t] = plain_bulk(key, prev.date(), exchange, symbols).loc[t]   # the file carries t's last close
        df.at[t, "date"] = prev
        df.at[t, "adj_close"] = df.at[t, "close"] * factor
        return df

    amount = _amount(panel, t, day, factor)

    def history(sym, *a, **k):
        if not recovered and sym.startswith(t + ".") and a[1:2] == (day,):
            raise SourceError("down")
        h = plain_history(sym, *a, **k)
        if drop and sym.startswith(t + ".") and len(h):
            h = h.copy()
            tonight = h.index == pd.Timestamp(day)
            h.loc[tonight, ["open", "high", "low", "close", "adj_close"]] -= amount
            h.loc[h.index < pd.Timestamp(day), "adj_close"] *= factor
        return h

    actions = {"splits": pd.DataFrame(),
               "dividends": pd.DataFrame({"code": [t], "value": [amount]}) if listed
               else pd.DataFrame()}
    with monkeypatch.context() as m:
        m.setattr(eodhd, "bulk_last_day", bulk)
        m.setattr(eodhd, "history", history)
        m.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": actions)
        before = _rows(store, t)
        if old:
            r = bulk("x", day).loc[t]
            store.upsert_prices(pd.DataFrame([{"ticker": t, "date": prev, **{c: r[c] for c in (
                "open", "high", "low", "close", "adj_close", "volume")}, "source": "eodhd"}]))
        log = []
        assert jobs.run_daily(s, store, day, None, log_fn=log.append) == 0
    return (_pack_bytes(tmp_path, day), store.stored_pack_hash(day)), before, _rows(store, t), log, t, prev


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("factor,recovered,listed", [
    (1.0, True, False),    # the lagging row is the stored row: nothing to change
    (1.0, False, False),
    (0.9, False, False),   # still held back: the day before's row feeds nothing tonight
])
def test_a_lagging_bulk_row_never_changes_the_nights_pack(tmp_path, panel, monkeypatch, factor, recovered, listed):
    """Plan 4(e): skipping the lagging bulk row on a same-night run leaves the night's pack byte-equal to the pack
    the run made when it wrote that row over the stored one, in every case where the row carries no unlisted
    change of basis (the next test is that case)."""
    new, _b, _a, log, t, prev = _same_night(tmp_path / "new", panel, monkeypatch, factor=factor, recovered=recovered,
                                            listed=listed, old=False)
    # The skipped row is never silent (the planner, 2026-12-05): one line when it differs from the stored row, and the
    # night's count, 0 included.
    said = [m for m in log if "the source sent a different price" in m or m.startswith("  lagging bulk rows that")]
    if factor == 1.0:
        assert said == ["  lagging bulk rows that differ from the stored row: 0"]
    else:
        why = ("a split or dividend is listed, so its history is re-fetched" if listed
               else "with no split or dividend listed")
        line = (f"  {t} {prev.date()}: the source sent a different price for a day already stored; kept the stored "
                f"row; adjusted basis {'differs; ' if listed else 'differs '}{why}")
        assert said == [line, "  lagging bulk rows that differ from the stored row: 1"]
    old, *_ = _same_night(tmp_path / "old", panel, monkeypatch, factor=factor, recovered=recovered, listed=listed,
                          old=True)
    assert new[0] == old[0] and new[1] == old[1] is not None


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("drop", [False, True])
def test_a_listed_payout_with_a_lagging_bulk_row_comes_out_as_a_night_with_no_bulk_row(tmp_path, panel, monkeypatch,
                                                                                      drop):
    """Plan 4(e) with a payout listed (the planner, 12-23). The test above had a fourth case, (0.9, recovered,
    listed), asserting this night's pack equal to the one the code before plan 4(e) made by writing the lagging row
    over the stored one: equal because the full re-fetch rewrote the history either way. Since U-B1b no history is
    written for a payout, so that written row's step stays in the stored factor, next to the ex-date, and the guard
    refuses it ("factor not flat near ex"): that arm is no longer the reference. The reference now is the night
    whose bulk file has no row for the name at all. Without the drop in the raw closes both nights hold the name
    (the raw closes do not show the payout); with it both apply it, the same."""
    kw = dict(factor=0.9, recovered=True, listed=True, old=False, drop=drop)
    lag, _b, rows_lag, log, t, prev = _same_night(tmp_path / "lag", panel, monkeypatch, **kw)
    none, _b, rows_none, log_none, *_ = _same_night(tmp_path / "none", panel, monkeypatch, no_row=True, **kw)
    assert any("the source sent a different price" in m for m in log)
    assert not any("the source sent a different price" in m for m in log_none)
    assert lag[0] == none[0] and lag[1] == none[1] is not None
    pd.testing.assert_frame_equal(rows_lag, rows_none)
    pack = json.loads(lag[0])
    day = panel.dates[-4].date()
    if not drop:
        assert pack["held_back"][t].startswith("payout not applied: extreme"), log
        return
    assert t not in pack["held_back"], log
    for lines in (log, log_none):
        assert any(m.startswith(f"  {t}: payout ex {day} applied to ") for m in lines), lines
    before = rows_lag[rows_lag["date"] < pd.Timestamp(day)]
    assert np.allclose(pd.to_numeric(before["adj_close"]), pd.to_numeric(before["close"]) * 0.9, rtol=2e-6)


@pytest.mark.usefixtures("fake_sources")
def test_a_lagging_bulk_row_is_not_written_on_a_same_night_run(tmp_path, panel, monkeypatch):
    """Plan 4(e): a lagging row whose adjusted close is on another basis, with no split or dividend listed for the
    name, is not written: the stored row for the day before is unchanged, so tonight's return is measured from
    it. (The code before plan 4(e) wrote it, and the day's return took the unlisted basis change as a move.)"""
    _, before, after, log, t, prev = _same_night(tmp_path, panel, monkeypatch, factor=0.9, recovered=True,
                                                 listed=False, old=False)
    day = panel.dates[-4].date()
    pd.testing.assert_frame_equal(after[after["date"] <= prev].reset_index(drop=True),
                                  before[before["date"] <= prev].reset_index(drop=True))
    assert any(m.startswith(f"  1 bulk-file rows dated before {day} not written (each is its own day's row")
               and t in m for m in log)
    assert pd.Timestamp(day) in set(pd.to_datetime(after["date"]))   # today's close, from the per-symbol call
    assert f"  {t} {prev.date()}: the source sent a different price for a day already stored; kept the stored row; " \
           f"adjusted basis differs with no split or dividend listed" in log
    assert "  lagging bulk rows that differ from the stored row: 1" in log


@pytest.mark.usefixtures("fake_sources")
def test_a_lagging_bulk_row_with_another_raw_close_is_kept_out_and_said(tmp_path, panel, monkeypatch):
    """A lagging row whose raw close differs from the stored one (the source restated it): kept out, said once."""
    day, prev = panel.dates[-4].date(), panel.dates[-5]
    t = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[2]
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    s, store = _booted(tmp_path, monkeypatch)
    before = _rows(store, t)
    plain_bulk = eodhd.bulk_last_day

    def bulk(key, day=None, exchange="US", symbols=None):
        df = plain_bulk(key, day, exchange, symbols)
        df.loc[t] = plain_bulk(key, prev.date(), exchange, symbols).loc[t]
        df.at[t, "date"] = prev
        df.at[t, "close"] = df.at[t, "close"] * 1.01
        df.at[t, "adj_close"] = df.at[t, "close"]
        return df

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    log: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=log.append) == 0
    assert f"  {t} {prev.date()}: the source sent a different price for a day already stored; kept the stored row; " \
           f"raw close differs" in log
    after = _rows(store, t)
    pd.testing.assert_frame_equal(after[after["date"] <= prev].reset_index(drop=True),
                                  before[before["date"] <= prev].reset_index(drop=True))


# ---------------------------------------------------------------- U-B2b: a run for a past day, bounded


def _revise(monkeypatch, t, fixed, by):
    """The provider's re-fetch of `t` revises the raw close at `fixed` by the share `by`, at its factor."""
    inner = eodhd.history

    def history(sym, key, start=None, end=None):
        h = inner(sym, key, start, end)
        if end is None and sym.rsplit(".", 1)[0] == t and fixed in h.index:
            h = h.copy()
            f = h.at[fixed, "adj_close"] / h.at[fixed, "close"]
            h.at[fixed, "close"] = round(h.at[fixed, "close"] * (1 + by), 2)
            h.at[fixed, "adj_close"] = h.at[fixed, "close"] * f
        return h

    monkeypatch.setattr(eodhd, "history", history)


@pytest.mark.parametrize("at", [-12, -5])
@pytest.mark.usefixtures("fake_sources")
def test_a_past_days_close_over_the_bound_is_kept_on_the_historys_factor(tmp_path, panel, monkeypatch, at):
    """U-B2b (the planner's 1, 17:39Z): on a run for a past day a close over the bound is never written. Its stored
    row is kept, open, high, low, close and volume, with adj_close = the stored close x the history's factor, so
    the re-base still lands and no factor step is read on that date. At D-1 the name is held for the day; older,
    it is printed for a person and the name is not held."""
    from mca import refetch

    day, ex, t = panel.dates[-4].date(), panel.dates[-2].date(), "SPY"
    fixed = panel.dates[at]
    s, store = _booted(tmp_path, monkeypatch)
    _world(monkeypatch, panel, t, ex, 0.98)
    _revise(monkeypatch, t, fixed, 0.05)
    was = _rows(store, t).set_index("date").loc[fixed]
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    row = _rows(store, t).set_index("date").loc[fixed]
    for c in ("open", "high", "low", "close", "volume"):
        assert float(row[c]) == pytest.approx(float(was[c])), c
    assert float(row["adj_close"]) == pytest.approx(float(was["close"]) * 0.98, rel=1e-9)
    pack = json.loads(_pack_bytes(tmp_path, day))
    basis = pack["completeness"]["basis"]
    (c,) = basis["price_corrections"][t]
    assert c["date"] == str(fixed.date()) and c["within"] is False
    assert "differs" not in basis and _stored_return(store, t, day) == pytest.approx(_true_return(panel, t, day))
    held = pack.get("held_back", {})
    if at == -5:            # D-1
        assert held.get(t) == refetch.PRICE_REASON, logged
        assert [x["date"] for x in basis["price_held"][t]] == [str(fixed.date())]
        assert any(x.endswith("on the history's factor; held tonight") for x in logged)
    else:
        assert t not in held and "price_held" not in basis
        assert any(x.endswith("on the history's factor, for a person to settle (no command settles it yet)")
                   for x in logged), logged


@pytest.mark.usefixtures("fake_sources")
def test_a_fault_night_for_a_past_day_writes_none_of_the_names_rows_and_the_next_run_settles_its_payout(
        tmp_path, panel, monkeypatch):
    """The planner's E as replaced (18:05Z): on a fault night for a past day none of a re-based name's rows is
    written; its listed payout waits (WAIT_FETCH) and the name is held for that day. The night is made a fault
    with PRICE_FAULT_FEW at 1 (one name compared here, over the bound); the next run, no fault, settles it."""
    from mca import refetch

    day, nxt, ex = panel.dates[-4].date(), panel.dates[-3].date(), panel.dates[-2].date()
    t = min(panel.meta[panel.meta["asset_class"] == "stock"].index)     # not SPY, whose rows are the calendar
    s, store = _booted(tmp_path, monkeypatch)
    _world(monkeypatch, panel, t, ex, 0.98)
    _revise(monkeypatch, t, panel.dates[-12], 0.05)
    before = _rows(store, t)
    monkeypatch.setattr(refetch, "PRICE_FAULT_FEW", 1)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append) == 0
    pd.testing.assert_frame_equal(_rows(store, t)[before.columns], before)          # none of its rows written
    pack = json.loads(_pack_bytes(tmp_path, day))
    assert pack["held_back"][t] == jobs.REFETCH_FAILED, logged
    assert pack["completeness"]["basis"]["price_counts"]["fault"] is True
    assert any(x.startswith("::warning::price corrections: 1 of 1 names compared are over the bound") and
               x.endswith("a run for a past day: every re-based name is held for the fault and none of its rows "
                          "written") for x in logged), logged
    assert f"  {t}: a file fault in the provider's history tonight; none of its rows written, held" in logged
    monkeypatch.setattr(refetch, "PRICE_FAULT_FEW", 3)
    logged = []
    assert jobs.run_daily(s, store, nxt, None, log_fn=logged.append) == 0
    rows = _rows(store, t).set_index("date")
    old = rows.loc[rows.index < pd.Timestamp(ex)]
    assert np.allclose(pd.to_numeric(old["adj_close"]), pd.to_numeric(old["close"]) * 0.98, rtol=1e-6), logged
    assert t not in json.loads(_pack_bytes(tmp_path, nxt)).get("held_back", {})
