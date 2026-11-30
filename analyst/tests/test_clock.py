"""The NYSE calendar: full-day closures and trading days."""

from datetime import date

from mca import clock


def test_nyse_holidays_match_the_published_calendar():
    assert sorted(clock.nyse_holidays(2026)) == [date(2026, m, d) for m, d in (
        (1, 1), (1, 19), (2, 16), (4, 3), (5, 25), (6, 19), (7, 3), (9, 7), (11, 26), (12, 25))]
    assert sorted(clock.nyse_holidays(2027)) == [date(2027, m, d) for m, d in (
        (1, 1), (1, 18), (2, 15), (3, 26), (5, 31), (6, 18), (7, 5), (9, 6), (11, 25), (12, 24))]
    assert date(2021, 12, 31) not in clock.nyse_holidays(2021)  # New Year's 2022 fell on a Saturday
    assert date(2025, 1, 9) in clock.nyse_holidays(2025)  # national day of mourning
    assert not any(clock.is_trading_day(date(2001, 9, d)) for d in (11, 12, 13, 14))
    assert clock.is_trading_day("2026-11-27") and not clock.is_trading_day("2026-11-26")
    assert not clock.is_trading_day("2026-11-28")
