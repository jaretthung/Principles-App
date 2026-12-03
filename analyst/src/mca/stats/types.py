"""Result records shared by the checks, the flag ranking and the report."""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Any

CHECK_LABELS = {
    "size": "Size",
    "volume": "Volume",
    "own_way": "Went its own way",
    "broken_pair": "Broken relationship",
    "under_surface": "Under the surface",
    "fear_gauge": "Fear gauge mismatch",
    "streak": "Streaks and extremes",
    "data_surprise": "Data surprise",
    "news_spike": "News spike",
}


@dataclass
class CheckResult:
    """One test of one thing on one day, flagged or not.

    Unflagged results are kept because the count of tests performed is what
    sets the number of flags expected by chance.
    """

    check: str             # key of CHECK_LABELS
    subject: str           # ticker, "SPY|TLT" for a pair, "market:breadth", "event:CPI", "topic:tariffs"
    value: float           # the raw measurement (a return, a ratio, a residual ...)
    z: float
    percentile: float
    n_history: int
    direction: int         # +1 up / unusually high, -1 down / unusually low, 0 n/a
    alpha: float           # chance of flagging on an ordinary day for this test
    flagged: bool = False
    detail: dict[str, Any] = field(default_factory=dict)
    n_as_extreme: int | None = None  # of the n_history prior values, how many were at least as extreme

    @property
    def tail(self) -> float:
        if not self.n_history or not math.isfinite(self.percentile):
            return 1.0
        return max(1.0 - self.percentile, 1.0 / (self.n_history + 1))

    @property
    def label(self) -> str:
        return CHECK_LABELS[self.check]

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["tail"] = self.tail
        return _clean(d)


def _clean(obj: Any) -> Any:
    """Make a structure JSON-safe: NaN/inf -> None, numpy scalars -> Python, -0.0 -> 0.0.

    Every pack and board write passes through here, so no negative zero is written: JSON would keep "-0.0" in
    the hashed text while Postgres jsonb stores 0.0 (the planner, 2026-12-03). Ints and bools are untouched."""
    if isinstance(obj, dict):
        return {str(k): _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    if hasattr(obj, "item") and not isinstance(obj, (str, bytes)):
        try:
            obj = obj.item()
        except (ValueError, AttributeError):
            pass
    if isinstance(obj, float):
        return obj + 0.0 if math.isfinite(obj) else None   # -0.0 + 0.0 is 0.0; every other float is unchanged
    if hasattr(obj, "isoformat"):
        return obj.isoformat()
    return obj


clean = _clean
