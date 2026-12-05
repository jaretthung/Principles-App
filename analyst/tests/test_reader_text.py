"""Stored text a reader sees is plain words (the planner, 2026-12-05): no exception class name and no traceback
fragment ever reaches a stored reason; the exception goes to the run log. One guard over every reason builder that
writes reader-facing text; a unit that adds such a builder adds its cases here."""
import re

import pandas as pd
import pytest

from mca import boards, conditions, jobs, library, surprises
from mca.config import Settings
from mca.data import eodhd, http
from mca.library_sample import sample_entries, sample_first_prints, sample_panel
from mca.stats import quality
from mca.store import CacheStore

EXCEPTION_NAME = re.compile(r"\b\w+(Error|Exception)\b")
TRACEBACK = re.compile(r"Traceback \(most recent call last\)|File \"[^\"]+\", line \d+")
# Upstream leakage (the planner, 2026-12-05): a status line, a URL, a connection pool, a traceback.
UPSTREAM = ("HTTP", "://", "Pool(", "Traceback")
MAX_LEN = 200   # the variable part of a reason; every builder below is checked whole, so the whole reason

# What a failure brings with it: each of these is injected, and none of its words may reach a stored reason.
BODY = "<html>" + "upstream body " * 20 + "</html>"
LEAKS = [
    KeyError("DGS10"),
    ValueError("could not convert string to float: 'n/a'"),
    http.SourceError("https://eodhd.com/api/x?api_token=*** failed after 4 attempts: HTTPSConnectionPool(host="
                     "'eodhd.com', port=443): Max retries exceeded (Caused by NewConnectionError('<urllib3>'))"),
    http.ClientError(f"https://api.stlouisfed.org/x answered 400: {BODY}", status=400),
]
WORDS = ("DGS10", "n/a", "eodhd.com", "stlouisfed", "upstream body", "443", "urllib3", "400")


def assert_reader_text(text: str) -> None:
    assert isinstance(text, str) and text.strip()
    assert not EXCEPTION_NAME.search(text), text
    assert not TRACEBACK.search(text), text
    assert not any(u in text for u in UPSTREAM), text
    assert len(text) <= MAX_LEN, text


def assert_no_leak(text: str) -> None:
    assert_reader_text(text)
    assert not any(w in text for w in WORDS), text


def _raise(e):
    def f(*_a, **_k):
        raise e
    return f


def test_the_guard_catches_what_it_is_for():
    for bad in ("the release calendar was not read tonight (OperationalError)", "KeyError: 'DGS10'",
                "failed: ValueError", "Traceback (most recent call last):", 'File "x.py", line 3, in f',
                "intraday bars for SPY not fetched (https://eodhd.com/x answered 503)", "HTTPSConnectionPool(",
                "x" * (MAX_LEN + 1)):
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


# ---------------------------------------------------------------- the pack: completeness.reasons and held_back
@pytest.mark.parametrize("e", LEAKS)
def test_an_issue_never_carries_the_exception(e):
    assert_no_leak(jobs._failed("FRED series DGS2", e))


@pytest.mark.parametrize("status,words", [
    (404, "may be discontinued, delisted or renamed"), (410, "may be discontinued, delisted or renamed"),
    (401, "refused access"), (403, "refused access"), (429, "limited requests"), (400, "refused the request"),
    (None, "refused the request"),
])
def test_a_refusal_is_worded_by_its_status(status, words):
    got = jobs._failed("FRED series DGS2", http.ClientError(f"https://x answered {status}: {BODY}", status=status))
    assert words in got and got.startswith("FRED series DGS2 not fetched")
    assert_no_leak(got)


SOURCE_LEAKS = [e for e in LEAKS if isinstance(e, http.SourceError)]   # what a fetch raises (anything else stops)
SPEC_LEAKS = [e for e in LEAKS if isinstance(e, library.ERRORS)]       # what a board computation raises


@pytest.mark.parametrize("e", SOURCE_LEAKS)
def test_intraday_bars_that_fail_are_an_issue_in_plain_words(tmp_path, monkeypatch, e):
    monkeypatch.setattr(eodhd, "intraday", _raise(e))
    issues: list[str] = []
    log: list[str] = []
    jobs.fetch_intraday(Settings(eodhd_key="x", cache_dir=tmp_path), CacheStore(tmp_path), pd.Timestamp(
        "2026-12-03").date(), ["SPY"], log.append, issues)
    assert issues == ["intraday bars for SPY not fetched tonight"] or issues[0].startswith(
        "intraday bars for SPY not fetched: the source ")
    for r in issues:
        assert_no_leak(r)
    assert any(str(e)[:20] in x for x in log)            # the detail is in the run log


def test_every_fixed_reader_reason_is_plain_words():
    for r in (jobs.REFETCH_FAILED, jobs.FUND_REFETCH_FAILED, surprises.FETCH_FAILED, conditions.FETCH_FAILED,
              library.READING_NOT_COMPUTED, library.HISTORY_NOT_RECOMPUTED, library.HISTORY_NOT_COMPUTED,
              library.HISTORY_UNCHECKED, library.VERSION_NOT_COMPUTED, boards.NOT_FROZEN,
              library.LATE_PRINT_TEXT):
        assert_reader_text(r)
    assert_reader_text(jobs.NO_CLOSE)


# ---------------------------------------------------------------- the pack: missing rows (not printed raw, kept clean)
@pytest.mark.parametrize("e", LEAKS)
def test_a_surprise_fetch_that_fails_is_listed_in_plain_words(e):
    log: list[str] = []
    out = surprises.build(pd.Timestamp("2026-12-04"), [{"event_key": "JOBS"}], _raise(e), log_fn=log.append)
    assert {m["kind"] for m in out["missing"]} == {"fetch_failed"}
    for m in out["missing"]:
        assert_no_leak(m["reason"])
        assert m["reason"].startswith("fetch failed")     # what packs stored before 2026-12-05 also start with
    assert any("fetch failed" in x and type(e).__name__ in x for x in log)


@pytest.mark.parametrize("e", LEAKS)
def test_a_conditions_fetch_that_fails_is_listed_in_plain_words(panel, e):
    log: list[str] = []
    p = panel.asof(panel.dates[-1])
    out = conditions.build(p, p.dates[-1], _raise(e), log_fn=log.append)
    failed = [m for m in out["missing"] if m["series"] in conditions.REVISED]
    assert failed and all(m["reason"] == conditions.FETCH_FAILED for m in failed)
    for m in out["missing"]:
        assert_no_leak(m["reason"])
    assert any(type(e).__name__ in x for x in log)


# ---------------------------------------------------------------- the boards: readings, missing, history, versions
@pytest.fixture(scope="module")
def world():
    p = sample_panel()
    return p, sample_first_prints(p), sample_entries()


def _strings(x, key=None):
    """Every (key, string) in a stored board, nested."""
    if isinstance(x, dict):
        for k, v in x.items():
            yield from _strings(v, k)
    elif isinstance(x, list):
        for v in x:
            yield from _strings(v, key)
    elif isinstance(x, str):
        yield key, x


READER_KEYS = ("reason", "error", "check", "history_error")


@pytest.mark.parametrize("e", SPEC_LEAKS)
def test_a_board_whose_readings_fail_says_so_in_plain_words(world, monkeypatch, e):
    p, fps, entries = world
    stored = {(x["id"], x["version"]): library.version_row(x, entries, p, fps) for x in library.current(entries)}
    monkeypatch.setattr(library, "reading", _raise(e))
    monkeypatch.setattr(library, "_forward_board", _raise(e))
    monkeypatch.setattr(library, "_history_cases", _raise(e))
    b = library.board(entries, p, "s" * 64, fps, stored=stored)
    said = [(k, v) for k, v in _strings(b) if k in READER_KEYS]
    assert {v for k, v in said if k == "error"} == {library.READING_NOT_COMPUTED}
    assert {m.get("reason_key") for m in b["missing"]} == {"reading_not_computed"}
    assert any(k == "check" and library.HISTORY_NOT_RECOMPUTED in v for k, v in said)
    for _, v in said:
        assert_no_leak(v)


@pytest.mark.parametrize("e", SPEC_LEAKS)
def test_a_version_whose_history_fails_is_frozen_with_plain_words(world, monkeypatch, e):
    p, fps, entries = world
    monkeypatch.setattr(library, "_history_cases", _raise(e))
    fwd = next(x for x in library.current(entries) if x["kind"] == "forward")
    try:
        row = library.version_row(fwd, entries, p, fps)
    except Exception:  # noqa: BLE001 - a builder that raises writes nothing a reader sees
        return
    assert row["history_error"] in (None, library.HISTORY_NOT_COMPUTED)
    if row["history_error"]:
        assert_no_leak(row["history_error"])


@pytest.mark.parametrize("which", ["freeze_refusal", "version_row"])
@pytest.mark.parametrize("e", LEAKS)
def test_a_refused_freeze_is_said_in_plain_words(world, tmp_path, monkeypatch, which, e):
    p, fps, _ = world
    monkeypatch.setattr(library, which, _raise(e))
    if which == "version_row":
        monkeypatch.setattr(library, "freeze_refusal", lambda *_a, **_k: None)   # past the guard, to the row
    refused: dict = {}
    log: list[str] = []
    boards.library_versions(CacheStore(tmp_path), log_fn=log.append, panel=p, fps=fps, refused=refused, stored={})
    assert refused
    want = library.HISTORY_UNCHECKED if which == "freeze_refusal" else library.VERSION_NOT_COMPUTED
    assert set(refused.values()) <= {want, boards.NOT_FROZEN} and want in refused.values()
    for r in refused.values():
        assert_no_leak(r)
    assert any(type(e).__name__ in x for x in log)


# ---------------------------------------------------------------- data_quality: a key for each part
def test_every_data_quality_reason_has_a_key_for_each_part():
    """The planner (2026-12-05): every reason the code can write into data_quality keys every part; the page groups
    by the keys, and "other" stays unused."""
    sizes = [f"move beyond {v:.0%} for a {cls}" for cls, v in quality.SUSPECT_MOVE.items()]
    for r in sizes:
        assert quality.reason_keys(r) == ["suspect_move_size"]
    assert quality.reason_keys("price ratio matches a common split") == ["suspect_split_ratio"]
    assert quality.reason_keys("stale price with zero volume") == ["suspect_stale_volume"]
    joined = "; ".join([sizes[-1], "price ratio matches a common split", "stale price with zero volume"])
    assert quality.reason_keys(joined) == ["suspect_move_size", "suspect_split_ratio", "suspect_stale_volume"]
    assert quality.reason_keys(jobs.NO_CLOSE) == ["no_close"]                 # holds "; " itself: one part
    assert quality.reason_keys(jobs.REFETCH_FAILED) == ["refetch_failed"]     # likewise
    assert quality.reason_keys("held back by the run that saved the day") == ["held_back_by_saving_run"]
    # a stored day's old text keys too (a re-analysis keeps the stored reasons)
    assert quality.reason_keys("history not re-fetched after a split or dividend (https://x answered 503); "
                               "adjusted closes are on the old basis") == ["refetch_failed"]
    assert quality.reason_keys("something new") == ["other"]
