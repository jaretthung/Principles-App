"""EPS against Finnhub's estimate, from stored calendar rows (no model). Shared by the event explainers and the
past cases, so both say beat, missed or in line by the same rule."""

from __future__ import annotations

import math

EPS_INLINE = 0.005       # EPS within half a cent of the estimate: in line (equal to the cent)
THRESHOLD = "in line within half a cent"
SOURCE = ("Finnhub earnings calendar", "https://finnhub.io/docs/api/earnings-calendar")
ESTIMATE_NOTE = "Finnhub's EPS estimate"
# Finnhub's earnings-calendar docs (https://finnhub.io/docs/api/earnings-calendar, read 2026-12-01): "EPS and Revenue
# in this endpoint are non-GAAP, which means they are adjusted ... Estimates are sourced from both sell-side and
# buy-side analysts."
EPS_NOTE = ("Adjusted (non-GAAP) EPS, as Finnhub reports it; Finnhub's estimate is on the same basis, from sell-side "
            "and buy-side analysts.")
LABELS = {"beat": "beat Finnhub's estimate", "missed": "missed Finnhub's estimate",
          "inline": "matched Finnhub's estimate", None: None}

# How to label a stored row, by its `source`. Beat or miss comes only from a row's own actual and estimate: an
# actual is never compared with another provider's estimate (providers differ on adjusted against GAAP EPS).
SOURCES = {
    "finnhub": {"label": SOURCE[0], "url": SOURCE[1], "estimate_note": ESTIMATE_NOTE, "eps_note": EPS_NOTE,
                "labels": LABELS},
    "alphavantage": {"label": "Alpha Vantage earnings history", "url": "https://www.alphavantage.co/documentation/#earnings",
                     "estimate_note": "Alpha Vantage's EPS estimate",
                     "eps_note": "EPS as Alpha Vantage reports it; it does not say whether it is adjusted or GAAP.",
                     "labels": {"beat": "beat Alpha Vantage's estimate", "missed": "missed Alpha Vantage's estimate",
                                "inline": "matched Alpha Vantage's estimate", None: None}},
}


def source_info(source) -> dict:
    """How to label a stored earnings row. A row with no source is Finnhub's (the only earnings source before the
    backfill); an unknown source is named as stored, with no claim about its basis."""
    if source is None or (isinstance(source, float) and math.isnan(source)) or source == "":
        return SOURCES["finnhub"]
    s = str(source)
    return SOURCES.get(s, {"label": s, "url": None, "estimate_note": f"the EPS estimate from {s}", "eps_note": None,
                           "labels": {"beat": f"beat the estimate from {s}", "missed": f"missed the estimate from {s}",
                                      "inline": f"matched the estimate from {s}", None: None}})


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
