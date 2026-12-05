"""Stored text a reader sees is plain words (the planner, 2026-12-05): no exception class name and no traceback
fragment ever reaches a stored reason; the exception goes to the run log. One guard over every reason builder that
writes reader-facing text; a unit that adds such a builder adds its cases here."""
import re

import pandas as pd
import pytest

from mca import library

EXCEPTION_NAME = re.compile(r"\b\w+(Error|Exception)\b")
TRACEBACK = re.compile(r"Traceback \(most recent call last\)|File \"[^\"]+\", line \d+")


def assert_reader_text(text: str) -> None:
    assert isinstance(text, str) and text.strip()
    assert not EXCEPTION_NAME.search(text), text
    assert not TRACEBACK.search(text), text


def test_the_guard_catches_what_it_is_for():
    for bad in ("the release calendar was not read tonight (OperationalError)", "KeyError: 'DGS10'",
                "failed: ValueError", "Traceback (most recent call last):", 'File "x.py", line 3, in f'):
        with pytest.raises(AssertionError):
            assert_reader_text(bad)
    assert_reader_text("first print arrived after the release day")


LAST = pd.Timestamp("2026-12-03")
PREV = pd.Timestamp("2026-12-02")


def _prints(sid: str) -> dict:
    return {sid: pd.DataFrame({"released": [pd.Timestamp("2026-11-03"), LAST], "value": [0.2, 0.4]})}


@pytest.mark.parametrize("sid,calendar", [
    ("CPILFESL", {"error": "OperationalError"}),
    ("CPILFESL", {"days": {}}),
    ("CPILFESL", {"days": {"CPI": {pd.Timestamp("2026-11-13")}}}),
    ("NOT_A_RELEASE", {"days": {"CPI": {LAST}}}),
])
def test_late_print_reasons_are_plain_words(sid, calendar):
    got = library.late_print(sid, _prints(sid), PREV, LAST, calendar)
    assert got is not None
    key, reason = got
    assert key in (library.NO_CALENDAR, library.LATE_PRINT)
    assert_reader_text(reason)
    assert "2026-12-03" not in reason  # dates in a reader's words, as other stored reasons write them
