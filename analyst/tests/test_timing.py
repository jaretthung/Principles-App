"""When the move happened: Eastern time, half days, and synthetic intraday paths."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from mca import clock
from mca.stats import timing


# ------------------------------------------------------------------ the clock
@pytest.mark.parametrize("utc, wall, offset", [
    ("2026-03-06 14:30", "2026-03-06 09:30", "-05:00"),   # Friday before daylight saving starts (EST)
    ("2026-03-09 13:30", "2026-03-09 09:30", "-04:00"),   # Monday after (EDT)
    ("2026-10-30 13:30", "2026-10-30 09:30", "-04:00"),   # Friday before it ends
    ("2026-11-02 14:30", "2026-11-02 09:30", "-05:00"),   # Monday after
    ("2026-11-27 18:00", "2026-11-27 13:00", "-05:00"),   # half day's close
])
def test_vendor_utc_to_wallclock_and_back_across_daylight_saving(utc, wall, offset):
    epoch = int(pd.Timestamp(utc, tz="UTC").timestamp())
    w = clock.wallclock([epoch]).iloc[0]
    assert w == pd.Timestamp(wall) and w.tzinfo is None
    assert clock.iso(w) == pd.Timestamp(wall).isoformat() + offset
    assert clock.eastern(w) == pd.Timestamp(utc, tz="UTC")


def test_eastern_accepts_a_time_with_a_zone():
    assert clock.iso(pd.Timestamp("2026-03-09 14:00", tz="UTC")) == "2026-03-09T10:00:00-04:00"


def test_a_closed_day_is_never_a_half_day(monkeypatch):
    """I. is_half_day says no on any day the exchange is shut, also a one-off closure on a half-day date."""
    from datetime import date

    for d in ("2026-11-26", "2026-12-25", "2026-07-03", "2021-12-24", "2026-11-28"):  # holidays and a Saturday
        assert clock.is_half_day(d) is False, d
    monkeypatch.setattr(clock, "SPECIAL_CLOSURES", clock.SPECIAL_CLOSURES | {date(2026, 11, 27)})
    assert not clock.is_trading_day("2026-11-27") and clock.is_half_day("2026-11-27") is False


@pytest.mark.parametrize("day, half", [
    ("2026-11-27", True), ("2025-11-28", True), ("2024-11-29", True),   # day after Thanksgiving
    ("2026-12-24", True), ("2024-12-24", True), ("2021-12-24", False),  # 2021: a Friday, closed
    ("2025-07-03", True), ("2024-07-03", True), ("2026-07-03", False),  # 2026: a Friday, closed
    ("2026-07-02", False), ("2026-11-25", False), ("2026-11-26", False),
])
def test_half_days(day, half):
    assert clock.is_half_day(day) is half
    o, c = clock.session(day)
    assert (o.hour, o.minute) == (9, 30)
    assert (c.hour, c.minute) == ((13, 0) if half else (16, 0))


# ------------------------------------------------------------ synthetic bars
def bars(day, fn, prior=100.0, end=None):
    """5-minute bars whose closes follow fn(minutes since 9:30) as a price."""
    o, c = clock.session(day)
    end = end or c
    starts = pd.date_range(o, end - pd.Timedelta(minutes=5), freq="5min")
    closes = np.array([fn((s - o).total_seconds() / 60 + 5) for s in starts])
    opens = np.r_[fn(0), closes[:-1]]
    return pd.DataFrame({"open": opens, "high": np.maximum(opens, closes), "low": np.minimum(opens, closes),
                         "close": closes, "volume": 1000.0}, index=starts)


def session_for(day, fn, prior=100.0, **kw):
    b = bars(day, fn, prior, **kw)
    close = float(b["close"].iloc[-1])
    return {"bars": b, "open": float(fn(0)), "close": close}, close / prior - 1


def card(check="size", ticker="ACME", **detail):
    return {"check": check, "ticker": ticker, "subject": ticker, "lead": {"detail": detail}}


def run(day, fn, check="size", **kw):
    sess, ret = session_for(day, fn, **kw)
    return timing.for_card(card(check), day, {"ACME": sess}, {"ACME": ret}, {"ACME": 0.01})


DAY = "2026-03-09"


def test_morning_gap_is_overnight():
    t = run(DAY, lambda m: 103.0 + 0.5 * m / 390)   # gap +3% at the open, drift to +3.5%
    assert t["status"] == "ok" and t["measure"] == "today's move"
    assert t["reached"] == {"p25": "overnight", "p50": "overnight", "p75": "overnight"}
    assert t["shares"]["overnight"] == pytest.approx(3 / 3.5)
    assert sum(t["shares"].values()) == pytest.approx(1.0)
    assert t["path"]["shape"] == "one_way"
    assert t["zone"] == "America/New_York" and t["session"]["open"] == "2026-03-09T09:30:00-04:00"
    assert t["bars"] == t["bars_expected"] == 78


def test_late_day_move_lands_in_the_last_half_hour():
    t = run(DAY, lambda m: 100.0 if m <= 360 else 100.0 + 2.0 * (m - 360) / 30)
    assert t["shares"]["last_30_minutes"] == pytest.approx(1.0)
    assert t["shares"]["overnight"] == pytest.approx(0.0)
    assert t["reached_phase"]["p50"] == "last_30_minutes"
    assert t["reached"]["p50"] == "2026-03-09T15:45:00-04:00"   # 100 + 2 * 15/30 = 101, half the move
    assert t["path"]["shape"] == "one_way"


def test_round_trip_is_reversed():
    # Up 5% by noon, back to +2% at the close: gave back one and a half times the final move.
    t = run(DAY, lambda m: 100 + 5 * min(m, 150) / 150 - 3 * max(0, m - 150) / 240)
    assert t["status"] == "ok" and t["path"]["shape"] == "reversed"
    assert t["path"]["giveback"] == pytest.approx(1.5)
    assert t["path"]["high_at"] == "2026-03-09T12:00:00-04:00"
    assert t["reached"]["p75"] == "2026-03-09T10:15:00-04:00"   # 1.5% of a 5%-in-150-minute climb
    assert t["shares"]["afternoon"] < 0     # the afternoon went against the day's move


def test_went_the_wrong_way_first():
    t = run(DAY, lambda m: 100 - 2 * min(m, 60) / 60 + 4 * max(0, m - 60) / 330)
    assert t["path"]["against"] == pytest.approx(1.0) and t["path"]["shape"] == "reversed"
    assert t["path"]["low_at"] == "2026-03-09T10:30:00-04:00"


def test_half_day_session_ends_at_one():
    day = "2026-11-27"
    t = run(day, lambda m: 100 + 1.0 * m / 210)
    assert t["status"] == "ok" and t["session"]["half_day"] is True
    assert t["session"]["close"] == "2026-11-27T13:00:00-05:00"
    assert t["bars_expected"] == 42 and t["bars"] == 42
    assert t["shares"]["last_30_minutes"] == pytest.approx(30 / 210)
    assert t["shares"]["afternoon"] == pytest.approx(30 / 210)   # noon to 12:30
    assert t["curve"]["times"][0] == "09:30" and t["curve"]["times"][-1] == "13:00"


def test_bars_after_the_close_and_before_the_open_are_ignored():
    sess, ret = session_for(DAY, lambda m: 100 + m / 390)
    extra = sess["bars"].iloc[:2].copy()
    extra.index = [pd.Timestamp(DAY) + pd.Timedelta(hours=7), pd.Timestamp(DAY) + pd.Timedelta(hours=17)]
    extra["close"] = 150.0
    sess["bars"] = pd.concat([sess["bars"], extra]).sort_index()
    t = timing.for_card(card(), DAY, {"ACME": sess}, {"ACME": ret}, {"ACME": 0.01})
    assert t["status"] == "ok" and t["path"]["giveback"] == pytest.approx(0.0)


def test_the_prior_close_comes_from_the_adjusted_return():
    # Ex-dividend: raw prior close 101, a 1.00 dividend, so the adjusted return is measured from 100.
    sess, _ = session_for(DAY, lambda m: 100 + 2 * m / 390)
    t = timing.for_card(card(), DAY, {"ACME": sess}, {"ACME": 0.02}, {"ACME": 0.01})
    assert t["move"] == pytest.approx(0.02) and t["shares"]["overnight"] == pytest.approx(0.0)


# --------------------------------------------------------- missing or thin bars
@pytest.mark.parametrize("damage, reason", [
    (lambda b: b.iloc[:0], "no 5-minute bars stored"),
    (lambda b: b.iloc[::2], "regular-session bars"),
    (lambda b: b.drop(b.index[30:38]), "no bars for 40 minutes after 12:00"),
    (lambda b: b.iloc[6:], "first bar starts at 10:00"),
    (lambda b: b.iloc[:-6], "bars end at 15:30"),
])
def test_missing_or_thin_bars_are_unavailable(damage, reason):
    sess, ret = session_for(DAY, lambda m: 100 + 2 * m / 390)
    sess["bars"] = damage(sess["bars"])
    t = timing.for_card(card(), DAY, {"ACME": sess}, {"ACME": ret}, {"ACME": 0.01})
    assert t["status"] == "unavailable" and reason in t["reason"], t["reason"]
    assert "shares" not in t and "reached" not in t


def test_bars_from_another_day_are_rejected():
    sess, ret = session_for(DAY, lambda m: 100 + 2 * m / 390)
    sess["close"] = 150.0
    t = timing.for_card(card(), DAY, {"ACME": sess}, {"ACME": ret}, {"ACME": 0.01})
    assert t["status"] == "unavailable" and "daily close" in t["reason"]


def test_no_session_for_the_ticker():
    t = timing.for_card(card(), DAY, {}, {"ACME": 0.02}, {"ACME": 0.01})
    assert t == {"applicable": True, "status": "unavailable", "reason": "ACME: no 5-minute bars stored",
                 "zone": "America/New_York", "session": t["session"]}


def test_small_move_is_not_timed():
    sess, ret = session_for(DAY, lambda m: 100 + 0.1 * m / 390)
    t = timing.for_card(card(), DAY, {"ACME": sess}, {"ACME": ret}, {"ACME": 0.02})
    assert t["status"] == "small_move" and "shares" not in t


# ------------------------------------------------------------------- by check
def test_volume_pairs_and_market_checks_are_not_timed():
    assert timing.for_card(card("volume"), DAY, {}, {}, {}) == {
        "applicable": False, "reason": timing.NOT_TIMED["volume"]}
    assert timing.for_card({"check": "broken_pair", "subject": "SPY|TLT"}, DAY, {}, {}, {})["applicable"] is False
    t = timing.for_card({"check": "fear_gauge", "subject": "market:vix"}, DAY, {}, {}, {})
    assert t == {"applicable": False, "reason": timing.MARKET_WIDE}


def test_own_way_times_the_move_beyond_the_driver():
    # The driver rises 1% in the first hour; the stock follows with beta 2 and then
    # adds a 3% jump of its own at 14:00. The flagged gap is all after 14:00.
    drv = lambda m: 100 + min(m, 60) / 60
    stk = lambda m: 100 + 2 * min(m, 60) / 60 + (3 if m > 270 else 0)
    ds, dr = session_for(DAY, drv)
    ss, sr = session_for(DAY, stk)
    c = card("own_way", driver="XLK", beta=2.0)
    t = timing.for_card(c, DAY, {"ACME": ss, "XLK": ds}, {"ACME": sr, "XLK": dr}, {"ACME": 0.01})
    assert t["status"] == "ok" and t["measure"] == "today's move beyond what XLK predicts"
    assert t["move"] == pytest.approx(sr - 2 * dr)
    assert t["reached"]["p25"] == "2026-03-09T14:05:00-04:00"
    assert t["shares"]["afternoon"] == pytest.approx(1.0)
    # The raw move, by contrast, was mostly done in the first hour.
    raw = timing.for_card(card(), DAY, {"ACME": ss}, {"ACME": sr}, {"ACME": 0.01})
    assert raw["reached_phase"]["p25"] in ("first_30_minutes", "rest_of_morning")


def test_own_way_without_driver_bars_is_unavailable():
    ss, sr = session_for(DAY, lambda m: 100 + 3 * m / 390)
    t = timing.for_card(card("own_way", driver="XLK", beta=1.0), DAY, {"ACME": ss}, {"ACME": sr}, {"ACME": 0.01})
    assert t["status"] == "unavailable" and t["reason"].startswith("driver XLK")


def test_streak_times_todays_leg():
    sess, ret = session_for(DAY, lambda m: 100 + 2 * m / 390)
    c = {"check": "streak", "ticker": "ACME", "subject": "ACME:200d", "lead": {"detail": {}}}
    t = timing.for_card(c, DAY, {"ACME": sess}, {"ACME": ret}, {"ACME": 0.01})
    assert t["status"] == "ok" and "latest day" in t["measure"]


def test_tickers_needed_adds_own_way_drivers():
    cards = [card("own_way", "AAA", driver="XLK"), card("volume", "BBB"), {"check": "broken_pair", "subject": "A|B"}]
    assert timing.tickers_needed(cards) == ["AAA", "XLK", "BBB"]


def test_time_probe_command(monkeypatch, capsys, tmp_path):
    from mca import cli
    from mca.data import eodhd

    sess, ret = session_for(DAY, lambda m: 103.0 + 0.5 * m / 390)
    days = pd.bdate_range(end=DAY, periods=70)
    close = pd.Series(100.0, index=days)
    close.iloc[-1] = sess["close"]
    daily = pd.DataFrame({"open": close, "high": close, "low": close, "close": close, "adj_close": close,
                          "volume": 1.0})
    daily.loc[pd.Timestamp(DAY), "open"] = 103.0
    monkeypatch.setattr(eodhd, "history", lambda *a, **k: daily)
    monkeypatch.setattr(eodhd, "intraday", lambda *a, **k: sess["bars"])
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path / "cache"))  # an empty cache the runner may create
    assert cli.main(["intraday", "--time", f"ACME@{DAY}"]) == 0
    out = capsys.readouterr().out
    assert "half done overnight" in out and '"shape": "one_way"' in out


def test_a_choppy_day_ending_near_flat_is_a_small_move():
    # Up 3% by noon, then back to +0.4%: the net move is a seventh of the range.
    t = run(DAY, lambda m: 100 + 3 * min(m, 150) / 150 - 2.6 * max(0, m - 150) / 240)
    assert t["status"] == "small_move" and "range" in t["reason"]
    assert t["path"]["shape"] == "reversed" and "shares" not in t and "reached" not in t


def test_a_one_way_fall_is_not_choppy():
    t = run(DAY, lambda m: 100 - 3 * m / 390)
    assert t["status"] == "ok" and t["path"]["shape"] == "one_way"
