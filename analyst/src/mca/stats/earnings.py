"""EPS against Finnhub's estimate, from stored calendar rows (no model). Shared by the event explainers and the
past cases, so both say beat, missed or in line by the same rule."""

from __future__ import annotations

import math

EPS_INLINE = 0.005       # EPS within half a cent of the estimate: in line (equal to the cent)
THRESHOLD = "in line within half a cent"
SOURCE = ("Finnhub earnings calendar", "https://finnhub.io/docs/api/earnings-calendar")
ESTIMATE_NOTE = "Finnhub's EPS estimate"
EPS_NOTE = ("EPS as Finnhub reports it. Finnhub does not say whether it is adjusted or GAAP; companies usually "
            "headline adjusted EPS, and estimates are usually on the same basis.")
LABELS = {"beat": "beat Finnhub's estimate", "missed": "missed Finnhub's estimate",
          "inline": "matched Finnhub's estimate", None: None}


def num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def direction(actual, estimate) -> tuple[int | None, str | None]:
    """(+1, "beat"), (-1, "missed"), (0, "inline"), or (None, None) when either number is missing."""
    act, est = num(actual), num(estimate)
    if act is None or est is None:
        return None, None
    d = act - est
    r = 0 if abs(d) < EPS_INLINE else (1 if d > 0 else -1)
    return r, {1: "beat", -1: "missed", 0: "inline"}[r]
