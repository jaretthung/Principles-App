"""The stored reasons the page says in its own words, written to one small file for its test to read
(analyst/fixtures/reason-words.json), so a reason changed here starts the Web jobs too.

Built from the code that writes them: the suspicious-move screen run on a made-up market, the nightly guard's own
sentence functions on made-up dates, and the constants. No stored data is read. From analyst/:
python -c "from mca import reason_words; reason_words.write()"
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pandas as pd

from . import dividend, jobs, refetch
from .morning import contract
from .panel import Panel
from .stats import quality

PATH = Path(__file__).parents[2] / "fixtures" / "reason-words.json"
SINCE, NIGHT = "2025-06-03", 2     # made up, like every number in the file
# The kinds a nightly run holds a name for, and the whys an action waits for.
HOLDS = (refetch.NO_AMOUNT, dividend.DATE_DISPUTE, dividend.AMOUNT_DISPUTE, dividend.NOT_FLAT, dividend.EXTREME,
         dividend.R_UNEXPLAINED, dividend.NOT_READ, dividend.ROWS_CHECK, refetch.SPLIT_DIFFERS, refetch.SPLIT_UNSHOWN,
         refetch.LIST_ONLY_KIND)
WAITS = (refetch.WAIT_EX, refetch.WAIT_BEFORE, refetch.WAIT_FETCH)


def _screen() -> list[str]:
    """Every part the screen writes: a move past each class's limit, one the size of a split, and a stale price."""
    days = pd.bdate_range("2025-06-02", periods=2)
    limits = quality.SUSPECT_MOVE
    end = {**{cls: 100 * (1.01 + limit) for cls, limit in limits.items()}, "split": 200.0, "stale": 100.0, "SPY": 100.5}
    close = pd.DataFrame({t: [100.0, x] for t, x in end.items()}, index=days)
    volume = pd.DataFrame(1000.0, index=days, columns=close.columns)
    volume["stale"] = 0.0
    meta = pd.DataFrame({"asset_class": [t if t in limits else "stock" for t in end], "in_universe": True},
                        index=list(end))
    rows = quality.suspect_moves(Panel(close=close, volume=volume, meta=meta), days[-1])
    return list(dict.fromkeys(part for r in rows["reason"] for part in r.split("; ")))


def _sentences() -> list[str]:
    no_reason = jobs.stored_held_back({"data_quality": [{"ticker": "X"}]})["X"]
    return [jobs.NO_CLOSE, jobs.REFETCH_FAILED, no_reason, refetch.PRICE_REASON,
            *(refetch.reason(k, SINCE, NIGHT) for k in HOLDS),
            *(refetch.waiting_reason(w, SINCE, NIGHT) for w in WAITS)]


def _phrase(rx: re.Pattern) -> dict:
    """{"phrase": the fixed words} or, where they vary, {"pattern": the expression}, which JavaScript reads alike."""
    text = re.sub(r"\\(.)", r"\1", rx.pattern)
    return {"phrase": text} if re.escape(text) == rx.pattern else {"pattern": rx.pattern}


def build() -> dict:
    """held_back: each key of quality.REASON_PHRASES in order, the phrase its sentences begin with, whether the screen
    writes it (its parts are the only ones joined, with "; ") and every sentence the code writes for it, whole, on
    made-up dates. other: the key of a sentence with no known phrase. morning: a code-written edition's reasons."""
    screen, alone = _screen(), _sentences()
    rows = []
    for rx, key in quality.REASON_PHRASES:
        on_screen = [s for s in screen if rx.search(s)]
        rows.append({"key": key, **_phrase(rx), "screen": bool(on_screen),
                     "sentences": on_screen or [s for s in alone if rx.search(s)]})
    return {"synthetic": True, "held_back": rows, "other": quality.reason_keys("")[0],
            "morning": [{"reason": k, "text": v} for k, v in contract.REASONS.items()]}


def write(path: str | Path = PATH) -> None:
    Path(path).write_text(json.dumps(build(), indent=1, ensure_ascii=False) + "\n")
