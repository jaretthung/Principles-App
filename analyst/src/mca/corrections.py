"""Vendor price errors, corrected when the data is loaded.

Each entry names closing prices that are wrong and rebuilds them from an
independent index: the trusted closes on either side stay put, and the bad
closes between them follow the index's day-to-day path. Nothing outside
the gap moves.

The stored rows keep what the vendor sent, so the record is auditable, and a
later re-download (the daily job re-fetches a fund's whole history on every
dividend) cannot undo the fix.

An entry is matched by the returns it was written for, not by price level,
because adjusted prices shift with every dividend. If the vendor fixes the
bars, the entry stops applying; if they change to anything else, it is
skipped and reported for review.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class Correction:
    ticker: str
    bad_dates: tuple[str, ...]          # consecutive trading days whose closes are wrong
    observed: tuple[float, ...]         # the vendor's returns on each bad day and the day after
    reference: tuple[float, ...]        # the independent index's returns on the same days
    evidence: str


CORRECTIONS = [
    Correction(
        "SPY", ("2026-06-25", "2026-06-26"),
        observed=(0.001446, -0.007231, 0.016475),
        reference=(-0.000099, -0.000472, 0.011750),
        evidence=(
            "EODHD SPY vs FRED SP500, daily return gaps: 06-22 0.06%, 06-23 0.02%, 06-24 0.05%, "
            "06-25 0.15%, 06-26 0.68%, 06-29 0.47% the other way, 06-30 0.01%. Over 06-24 to 06-29 "
            "the gap is 0.06%, so those two closes are sound and 06-25 and 06-26 are not. The S&P 500 "
            "rebuilt from its 503 members gives -0.04% on 06-26, against SPY's -0.72%. A fresh EODHD "
            "fetch on 2026-11-29 returned the same values. Verify run 46294615138, prices run 46295183749."
        ),
    ),
]

MATCH = 0.0005   # how close the stored returns must be to `observed` for the entry to apply
FIXED = 0.002    # SPY tracks the index this closely on a normal day


def apply(close: pd.DataFrame, corrections: list[Correction] = CORRECTIONS) -> tuple[pd.DataFrame, list[str]]:
    """Return the corrected close table and one note per correction (applied, fixed at source, or skipped)."""
    out, notes = close, []
    for c in corrections:
        if c.ticker not in out.columns:
            continue
        s = out[c.ticker].dropna()
        bad = [pd.Timestamp(d) for d in c.bad_dates]
        if any(d not in s.index for d in bad):
            continue
        i = s.index.get_loc(bad[0])
        j = s.index.get_loc(bad[-1]) + 1  # the first good close after the gap
        if i == 0 or j >= len(s) or j - i != len(bad):
            continue
        window = s.iloc[i - 1:j + 1]
        r = window.pct_change().iloc[1:].to_numpy()
        label = f"{c.ticker} {c.bad_dates[0]} to {c.bad_dates[-1]}"
        obs, ref = np.array(c.observed), np.array(c.reference)
        if len(r) != len(obs):
            continue
        if np.all(np.abs(r - obs) < MATCH):
            start, end = window.iloc[0], window.iloc[-1]
            # Spread the small tracking gap over the steps so the far anchor is hit exactly.
            k = (end / start / np.prod(1 + ref)) ** (1 / len(ref))
            path = start * np.cumprod((1 + ref) * k)[:-1]
            if out is close:
                out = close.copy()
            out.loc[bad, c.ticker] = path
            notes.append(f"{label}: closes rebuilt from the index (vendor error; daily returns were "
                         f"{', '.join(f'{x:+.2%}' for x in r)}; see mca/corrections.py)")
        elif np.all(np.abs(r - ref) < FIXED):
            notes.append(f"{label}: the vendor has fixed these bars; the correction can be removed")
        else:
            notes.append(f"{label}: SKIPPED, the stored bars changed (returns "
                         f"{', '.join(f'{x:+.2%}' for x in r)}); review the correction")
    return out, notes
