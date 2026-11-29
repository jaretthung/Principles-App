import numpy as np
import pandas as pd

from mca import corrections
from mca.corrections import Correction

DATES = pd.to_datetime(["2026-06-22", "2026-06-23", "2026-06-24", "2026-06-25", "2026-06-26",
                        "2026-06-27", "2026-06-29", "2026-06-30"])
# EODHD's adjusted SPY closes as stored (06-27 is a Saturday row, as bitcoin leaves them).
SPY = [742.55, 731.76, 731.42, 732.48, 727.18, np.nan, 739.16, 744.92]
SP500 = {"2026-06-25": -0.000099, "2026-06-26": -0.000472, "2026-06-29": 0.011750}
# A sample entry (the mechanism's test case; these bars turned out to be a real market move).
EXAMPLE = [Correction("SPY", ("2026-06-25", "2026-06-26"), observed=(0.001446, -0.007231, 0.016475),
                      reference=tuple(SP500.values()), evidence="test")]


def _close(spy=SPY):
    return pd.DataFrame({"SPY": spy, "BTC-USD": np.arange(len(DATES), dtype=float) + 1e5}, index=DATES)


def test_spy_gap_rebuilt_from_index():
    close = _close()
    out, notes = corrections.apply(close, EXAMPLE)
    r = out["SPY"].dropna().pct_change()
    for d, ref in SP500.items():
        assert abs(r[pd.Timestamp(d)] - ref) < 0.0003, d  # follows the index, off only by the tracking gap
    # Nothing outside the gap moves, and the input is left alone.
    for d in ["2026-06-22", "2026-06-23", "2026-06-24", "2026-06-29", "2026-06-30"]:
        assert out.at[pd.Timestamp(d), "SPY"] == close.at[pd.Timestamp(d), "SPY"]
    assert close.at[pd.Timestamp("2026-06-26"), "SPY"] == 727.18
    assert out["BTC-USD"].equals(close["BTC-USD"])
    assert len(notes) == 1 and "rebuilt" in notes[0]


def test_matches_on_returns_not_levels():
    # A later dividend rescales the whole adjusted history; the entry still applies.
    out, notes = corrections.apply(_close([x * 0.98 for x in SPY]), EXAMPLE)
    assert "rebuilt" in notes[0]
    assert abs(out["SPY"].dropna().pct_change()[pd.Timestamp("2026-06-26")] - SP500["2026-06-26"]) < 0.0003


def test_vendor_fix_and_changed_bars_are_reported_not_applied():
    fixed, _ = corrections.apply(_close(), EXAMPLE)
    out, notes = corrections.apply(fixed, EXAMPLE)
    assert "vendor has fixed" in notes[0] and out.equals(fixed)

    changed = list(SPY)
    changed[4] = 720.0
    out, notes = corrections.apply(_close(changed), EXAMPLE)
    assert "SKIPPED" in notes[0] and out.at[pd.Timestamp("2026-06-26"), "SPY"] == 720.0


def test_missing_ticker_or_dates_is_silent():
    c = Correction("QQQ", ("2026-06-26",), (0.0, 0.0), (0.0, 0.0), "test")
    out, notes = corrections.apply(_close(), [c])
    assert notes == [] and out.equals(_close())


def test_no_live_corrections_leave_prices_alone():
    out, notes = corrections.apply(_close())
    assert notes == [] and out.equals(_close())
