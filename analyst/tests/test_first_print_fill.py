"""P3 (the planner, 2026-12-03): the nightly fill of first prints from the pack's page history, insert-only, with
three log lines; each frozen history recomputed on the first prints its freeze read (created_at <= the version's
created_at, the freeze's own database-clock boundary) with a per-series count check; the read-only freeze check;
and option (i) for a late vintage: a stored first print that lands on a day that is not its event's calendar
release day neither fires nor sizes a surprise condition."""

import copy
import json

import pandas as pd
import pytest

from mca import boards, library, surprises
from mca.library_sample import (
    SAMPLE_ADDED,
    released_today,
    sample_entries,
    sample_first_prints,
    sample_panel,
)
from mca.store import CacheStore, PgStore

T0 = pd.Timestamp("2026-12-02 22:00", tz="UTC")
CPI_CLAIM = "cpi_hot_spx_down"


@pytest.fixture(scope="module")
def world():
    p = sample_panel()
    return p, sample_first_prints(p), sample_entries()


def _rows(fps: dict, at) -> list[dict]:
    """Frames as store.first_print_rows rows, each created at `at`."""
    return [{"series": sid, "release_date": r.released, "period": r.observed, "value": float(r.value),
             "vintage_date": r.released, "created_at": None if at is None else pd.Timestamp(at)}
            for sid, df in fps.items() for r in df.itertuples()]


def _entry(entries, eid=CPI_CLAIM):
    return next(e for e in library.current(entries) if e["id"] == eid)


def _hole(fps, k=6):
    """(fps without core CPI's last `k` releases before `added`, the rows taken out): six move the claim's history."""
    cpi = fps["CPILFESL"]
    gone = cpi[cpi["released"] < pd.Timestamp(SAMPLE_ADDED)].tail(k)
    return dict(fps, CPILFESL=cpi.drop(gone.index).reset_index(drop=True)), {"CPILFESL": gone}


def _frozen(e, entries, p, fps, at, rows=None):
    """A stored version row frozen on `fps` at `at`; with `rows`, the count of first prints the freeze read."""
    row = json.loads(json.dumps(library.version_row(e, entries, p, fps), default=str)) | {"created_at": at}
    if rows is not None:
        row["history"][library.FIRST_PRINTS_READ] = library.first_print_counts(rows, library.first_print_series(e))
    return row


def _checked(h):
    return {k: h.get(k) for k in library.CHECKED}


# ---------------------------------------------------------------- the frozen history reads what its freeze read


def test_a_hole_filled_after_a_freeze_leaves_the_frozen_check_clean_and_a_new_freeze_sees_it(world):
    p, fps, entries = world
    e = _entry(entries)
    holey, gone = _hole(fps)
    before = _rows(holey, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, library._frames(before), T0, before)
    filled = before + _rows(gone, T0 + pd.Timedelta(hours=1))          # the fill, the night after the freeze
    full = library._frames(filled)
    # Precondition: the filled rows move this history, so the filter is what keeps the check clean.
    assert _checked(library.history(e, p, full)) != _checked(row["history"])
    unfiltered = library.history_block(e, row, p, full)
    assert unfiltered["check"].startswith("history list differs from the frozen version")
    b = library.history_block(e, row, p, full, first_print_rows=filled)
    assert b["check"] == library.CHECK_OK and b["n"] == row["history"]["n"] and b["outcomes"] is not None
    # A row created after the freeze is left out of that version; a later freeze (its boundary after the fill)
    # reads it.
    later = _frozen(e, entries, p, full, T0 + pd.Timedelta(days=1), filled)
    assert _checked(later["history"]) == _checked(library.history(e, p, full))
    assert library.history_block(e, later, p, full, first_print_rows=filled)["check"] == library.CHECK_OK
    assert later["history"][library.FIRST_PRINTS_READ]["CPILFESL"] == (
        row["history"][library.FIRST_PRINTS_READ]["CPILFESL"] + 6)
    # The since-added sample reads every stored first print: the fill moves it.
    reg = library.regimes(p)
    since = [library.entry_board(e, entries, p, reg, f)["since_added"] for f in (library._frames(before), full)]
    assert since[0] != since[1]


def test_a_first_print_dated_before_the_freeze_but_not_read_by_it_is_an_explicit_check_message(world):
    """A row from a transaction that began before T and committed after the freeze read: created_at <= T, so the
    filter takes it, but the freeze's count says it was not read."""
    p, fps, entries = world
    e = _entry(entries)
    holey, gone = _hole(fps, 1)
    before = _rows(holey, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, library._frames(before), T0, before)
    n = row["history"][library.FIRST_PRINTS_READ]["CPILFESL"]
    rows = before + _rows(gone, T0 - pd.Timedelta(minutes=1))
    b = library.history_block(e, row, p, library._frames(rows), first_print_rows=rows)
    assert b["check"].startswith(f"{library.FIRST_PRINTS_DIFFER}: CPILFESL {n + 1} vs {n}")
    assert b["check_key"] == library.FIRST_PRINTS_DIFFER_KEY == "first_prints_differ"
    assert b["outcomes"] is None and b["quantiles"] is None
    # A version that records no count (the 12-02 freezes) gets no comparison.
    old = dict(row, history={k: v for k, v in row["history"].items() if k != library.FIRST_PRINTS_READ})
    assert not library.history_block(e, old, p, library._frames(rows), first_print_rows=rows)["check"].startswith(
        library.FIRST_PRINTS_DIFFER)


def test_the_count_is_not_checked_and_the_page_never_sees_it(world):
    p, fps, entries = world
    e = _entry(entries)
    rows = _rows(fps, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, fps, T0, rows)
    assert library.FIRST_PRINTS_READ not in library.CHECKED
    assert library.CHECKED == ("n", "hits", "hit_rate", "median", "p25", "p75", "first_case", "last_case")
    plain = library.history_block(e, dict(row, history={k: v for k, v in row["history"].items()
                                                         if k != library.FIRST_PRINTS_READ}), p, fps)
    counted = library.history_block(e, row, p, fps, first_print_rows=rows)
    assert counted == plain and library.FIRST_PRINTS_READ not in json.dumps(counted)


def test_a_board_without_created_at_rows_is_as_before(world):
    p, fps, entries = world
    stored = {(e["id"], e["version"]): json.loads(json.dumps(library.version_row(e, entries, p, fps)))
              for e in library.current(entries)}
    a = library.board(entries, p, "s" * 64, fps, stored=stored)
    rows = _rows(fps, None)                                              # cache rows stored before stamping
    stamped = {k: v | {"created_at": T0.isoformat()} for k, v in stored.items()}
    b = library.board(entries, p, "s" * 64, fps, stored=stamped, first_print_rows=rows)
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


# ---------------------------------------------------------------- the nightly fill


def _pack(day="2026-12-03"):
    return {"date": day,
            "surprises": {"items": [{"series": "ICSA", "released": day, "observed": "2026-11-28",
                                     "first_print": 220000.0}]},
            "display": {"surprise_history": {"series": {
                "ICSA": {"releases": [
                    {"released": "2026-11-20", "observed": "2026-11-15", "first_print": 210000.0},
                    {"released": "2026-11-26", "observed": "2026-11-21", "first_print": 216000.5},
                    {"released": "2026-11-28", "observed": "2026-11-22", "first_print": 214000.0},
                    {"released": "2026-11-29", "observed": "2026-11-23", "first_print": None},
                    {"released": day, "observed": "2026-11-28", "first_print": 220000.0}]},
                "CPILFESL": {"releases": [
                    {"released": "2026-11-13", "observed": "2026-10-01", "first_print": 0.123456}]}}}}}


CALENDAR = {"days": {"JOBLESS_CLAIMS": {pd.Timestamp(d) for d in ("2026-11-20", "2026-11-26", "2026-12-03")},
                     "CPI": {pd.Timestamp("2026-11-13")}}}


def _stored(store):
    return {(r["series"], str(pd.Timestamp(r["release_date"]).date())): r for r in store.first_print_rows()}


def test_the_history_fills_holes_insert_only_and_logs_three_lines_every_night(tmp_path):
    store = CacheStore(tmp_path)
    store.save_first_prints([{"series": "ICSA", "release_date": "2026-11-26", "period": "2026-11-21",
                              "value": 215000.0, "vintage_date": "2026-11-26"}])
    log: list[str] = []
    got = boards.append_first_prints(store, _pack(), CALENDAR, log.append, "2026-12-03")
    assert got == {"first_prints": 1, "filled": 3, "differing": 1, "filled_off_calendar": 1}
    assert log == [
        "boards 2026-12-03 first prints filled: 3 (CPILFESL 2026-11-13, ICSA 2026-11-20, ICSA 2026-11-28)",
        ("boards 2026-12-03 first prints differing from stored: 1 (largest gap 1000.5 at ICSA 2026-11-26, "
         "period 2026-11-21)"),
        "boards 2026-12-03 first prints filled on a non-calendar day: 1 (ICSA 2026-11-28)"]
    rows = _stored(store)
    assert rows[("ICSA", "2026-11-26")]["value"] == 215000.0             # the stored row is kept as it was
    assert rows[("CPILFESL", "2026-11-13")]["value"] == 0.1235           # the pack's 4-dp precision
    assert rows[("ICSA", "2026-12-03")]["value"] == 220000.0 and ("ICSA", "2026-11-29") not in rows
    assert all(r["created_at"] is not None for r in rows.values())
    # A second night adds nothing and still prints every line, zeros included.
    log.clear()
    again = boards.append_first_prints(store, _pack(), CALENDAR, log.append, "2026-12-03")
    assert again == {"first_prints": 0, "filled": 0, "differing": 1, "filled_off_calendar": 0}
    assert log[0] == "boards 2026-12-03 first prints filled: 0" and log[2].endswith("non-calendar day: 0")
    assert len(log) == 3


def test_no_difference_is_logged_as_a_zero(tmp_path):
    log: list[str] = []
    boards.append_first_prints(CacheStore(tmp_path), _pack(), CALENDAR, log.append)
    assert log[1] == "first prints differing from stored: 0"


def test_a_fill_with_no_calendar_says_it_was_not_checked(tmp_path):
    log: list[str] = []
    got = boards.append_first_prints(CacheStore(tmp_path), _pack(), {"error": "OperationalError"}, log.append)
    assert got["filled"] == 4 and got["filled_off_calendar"] is None
    assert log[2] == ("first prints filled on a non-calendar day: not checked (the release calendar was not read: "
                      "OperationalError)")


def test_a_failed_read_of_the_table_still_stores_the_days_own_first_prints(tmp_path):
    """The planner (2026-12-05): the fill is a repair; a failed read costs the fill and its checks, never the day's
    own rows."""
    store = CacheStore(tmp_path)

    def boom():
        raise OSError("table gone")

    store.first_print_rows = boom
    log: list[str] = []
    issues: list[str] = []
    got = boards.append_first_prints(store, _pack(), CALENDAR, log.append, "2026-12-03", issues)
    assert got == {"first_prints": 1, "filled": None, "differing": None, "filled_off_calendar": None}
    assert list(store.stored_first_prints()) == ["ICSA"] and len(store.stored_first_prints()["ICSA"]) == 1
    assert log == [
        ("boards 2026-12-03 first prints filled: skipped (the stored first prints could not be read: OSError: "
         "table gone)"),
        "boards 2026-12-03 first prints differing from stored: not checked (the stored first prints could not be read)",
        "boards 2026-12-03 first prints filled on a non-calendar day: not checked (nothing filled)"]
    assert issues == ["first prints read: OSError"]


def test_history_first_prints_reads_the_page_history_at_four_places():
    rows = boards.history_first_prints(_pack())
    assert [(r["series"], r["release_date"], r["value"]) for r in rows] == [
        ("CPILFESL", "2026-11-13", 0.1235), ("ICSA", "2026-11-20", 210000.0), ("ICSA", "2026-11-26", 216000.5),
        ("ICSA", "2026-11-28", 214000.0), ("ICSA", "2026-12-03", 220000.0)]
    assert all(r["vintage_date"] == r["release_date"] for r in rows)
    assert boards.history_first_prints({}) == []


# ---------------------------------------------------------------- library-versions --write


def _freezable(monkeypatch, entries):
    monkeypatch.setattr(library, "load", lambda *a, **k: entries)
    monkeypatch.setattr(library, "freeze_refusal", lambda *a, **k: None)


def test_a_freeze_stores_its_boundary_and_what_it_read(tmp_path, world, monkeypatch):
    p, fps, entries = world
    _freezable(monkeypatch, entries)
    store = CacheStore(tmp_path)
    store.save_first_prints([{"series": s, "release_date": r.released, "period": r.observed, "value": float(r.value),
                              "vintage_date": r.released} for s, df in fps.items() for r in df.itertuples()])
    boards.library_versions(store, write=True, log_fn=lambda *_: None, panel=p)
    stored = store.stored_library_versions()
    at = {v["created_at"] for v in stored.values()}
    assert len(stored) == len(library.current(entries)) and len(at) == 1      # one boundary for the whole run
    t = pd.Timestamp(at.pop())
    assert all(r["created_at"] <= t for r in store.first_print_rows())
    row = stored[(CPI_CLAIM, 1)]
    assert row["history"][library.FIRST_PRINTS_READ] == {"CPILFESL": len(fps["CPILFESL"])}
    tracker = next(v for v in stored.values() if v["kind"] != "forward")
    assert tracker["history"] is None
    no_prints = next(v for (i, _), v in stored.items() if v["kind"] == "forward"
                     and not library.first_print_series(_entry(entries, i)))
    assert library.FIRST_PRINTS_READ not in no_prints["history"]


def test_the_dry_run_lists_each_claim_against_its_stored_version(tmp_path, world, monkeypatch):
    """The planner (2026-12-05, P2v): the dry run prints, per forward claim, the version library.toml declares, its
    n, hits and hit_rate recomputed on tonight's code, and whether it is the same as the stored version, differs from
    it, or is not stored yet. It writes nothing; the nightly step (forward=False) prints none of it."""
    p, fps, entries = world
    _freezable(monkeypatch, entries)
    store = CacheStore(tmp_path)
    store.save_first_prints([{"series": s, "release_date": r.released, "period": r.observed, "value": float(r.value),
                              "vintage_date": r.released} for s, df in fps.items() for r in df.itertuples()])
    boards.library_versions(store, write=True, log_fn=lambda *_: None, panel=p)
    stored = store.stored_library_versions()
    fwd = [e for e in library.current(entries) if e["kind"] == "forward"]

    def dry(stored_now, nightly=False):
        log: list[str] = []
        boards.library_versions(store, log_fn=log.append, panel=p, stored=stored_now, forward=not nightly)
        return log

    log = dry(stored)
    assert log[0] == "library-versions: per claim, recomputed on tonight's code (dry run: nothing written):"
    lines = {x.split(":")[0].strip(): x for x in log if x.startswith("  ") and " v" in x.split(":")[0]}
    for e in fwd:
        h = stored[(e["id"], 1)]["history"]
        assert lines[f"{e['id']} v1"] == (f"  {e['id']} v1: n {h['n']}, hits {h['hits']}, hit_rate {h['hit_rate']}; "
                                          f"same as stored v1")
    # A stored version whose history no longer reproduces tonight.
    e = _entry(entries)
    h = stored[(e["id"], 1)]["history"]
    off = copy.deepcopy(stored)
    off[(e["id"], 1)]["history"]["hits"] += 1
    assert f"  {e['id']} v1: n {h['n']}, hits {h['hits']}, hit_rate {h['hit_rate']}; differs from stored v1 (stored: " \
           f"n {h['n']}, hits {h['hits'] + 1}; tonight: n {h['n']}, hits {h['hits']}; differs: hits {h['hits'] + 1} -> " \
           f"{h['hits']})" in dry(off)
    # Every CHECKED figure counts: a median off alone is a difference, and it is the one named.
    med = copy.deepcopy(stored)
    med[(e["id"], 1)]["history"]["median"] = 9.0
    assert f"; differs: median 9.0 -> {h['median']})" in "\n".join(dry(med))
    # A method-only v2 not stored yet: would be frozen, compared with the latest stored version.
    monkeypatch.setattr(library, "load", lambda *a, **k: [*entries, dict(e, version=2)])
    assert f"  {e['id']} v2: n {h['n']}, hits {h['hits']}, hit_rate {h['hit_rate']}; not stored yet: would be " \
           f"frozen; same as stored v1" in dry(stored)
    # Nothing written by any dry run; the nightly step lists none of it.
    assert store.stored_library_versions() == stored
    assert not any("per claim" in x for x in dry(stored, nightly=True))


def test_a_freeze_refuses_while_a_daily_close_may_be_appending_first_prints(tmp_path, world, monkeypatch):
    p, _fps, entries = world
    _freezable(monkeypatch, entries)
    store = CacheStore(tmp_path)
    monkeypatch.setattr(store, "nightly_unfinished", lambda *a, **k: "2026-12-04 was saved at 23:20 and has no "
                                                                      "library board yet")
    with pytest.raises(boards.FreezeRefused, match="2026-12-04 was saved") as err:
        boards.library_versions(store, write=True, log_fn=lambda *_: None, panel=p)
    assert boards.FREEZE_RULE in str(err.value) and store.stored_library_versions() == {}
    # A dry run is never refused.
    assert boards.library_versions(store, write=False, log_fn=lambda *_: None, panel=p)


def test_the_cli_says_a_refused_freeze_and_exits_1(tmp_path, monkeypatch, capsys):
    from mca import cli

    def refuse(*a, **k):
        raise boards.FreezeRefused("library-versions --write refused: x")

    monkeypatch.setattr(boards, "library_versions", refuse)
    monkeypatch.setattr(cli, "_store", lambda s: CacheStore(tmp_path))
    assert cli.cmd_library_versions(type("A", (), {"write": True})(), None) == 1
    assert capsys.readouterr().out == "::error::library-versions --write refused: x\n"


# ---------------------------------------------------------------- the freeze check (read-only)


def _check_store(tmp_path, monkeypatch, world, fps_rows, version_rows):
    entries = world[2]
    monkeypatch.setattr(library, "load", lambda *a, **k: entries)
    store = CacheStore(tmp_path)
    store._put("first_prints.json", [{**{k: str(pd.Timestamp(r[k]).date()) for k in ("release_date", "period",
                                                                                       "vintage_date")},
                                      "series": r["series"], "value": r["value"],
                                      "created_at": None if r["created_at"] is None else r["created_at"].isoformat()}
                                     for r in fps_rows])
    store._put("versions.json", version_rows)
    return store


def _run_check(store, p):
    log: list[str] = []
    return boards.freeze_check(store, log.append, panel=p), log


def test_the_freeze_check_says_reproduces_when_the_filter_gives_the_frozen_figures(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    rows = _rows(fps, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, fps, T0.isoformat(), rows)
    code, log = _run_check(_check_store(tmp_path, monkeypatch, world, rows, [row]), p)
    assert code == 0 and log[-2] == f"{CPI_CLAIM} v1: {boards.REPRODUCES}"
    assert log[-1] == "first-prints-freeze-check: 1 frozen histories checked, 0 to decide (exit 0); nothing written"


def test_a_hole_filled_after_the_freeze_changes_inputs_only(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    holey, gone = _hole(fps)
    before = _rows(holey, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, library._frames(before), T0.isoformat(), before)
    rows = before + _rows(gone, T0 + pd.Timedelta(hours=2))
    code, log = _run_check(_check_store(tmp_path, monkeypatch, world, rows, [row]), p)
    assert code == 0
    assert sum(line.startswith("    left out by the filter: CPILFESL") for line in log) == 6
    # The rows left out are the ones that complete the data, so a re-freeze would read them.
    assert log[-2] == f"{CPI_CLAIM} v1: {boards.FILTER_CHANGES}; {boards.REFREEZE}"


def test_a_hole_a_saved_pack_would_fill_is_a_refreeze_candidate(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    holey, gone = _hole(fps)
    rows = _rows(holey, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, library._frames(rows), T0.isoformat(), rows)
    store = _check_store(tmp_path, monkeypatch, world, rows, [row])
    releases = [{"released": str(r.released.date()), "observed": str(r.observed.date()), "first_print": r.value}
                for r in gone["CPILFESL"].itertuples()]
    (tmp_path / "results").mkdir(exist_ok=True)
    (tmp_path / "results" / "2026-12-03.json").write_text(json.dumps(
        {"display": {"surprise_history": {"series": {"CPILFESL": {"releases": releases}}}}}))
    code, log = _run_check(store, p)
    assert code == 0 and log[-2] == f"{CPI_CLAIM} v1: {boards.REFREEZE}"
    assert _stored(store).keys() == {(r["series"], str(pd.Timestamp(r["release_date"]).date())) for r in rows}


def test_rows_created_in_the_hour_before_an_unbounded_freeze_are_named_and_exit_1(tmp_path, world, monkeypatch):
    """A 2026-12-02 version: created_at is its insert time and it records no count."""
    p, fps, entries = world
    e = _entry(entries)
    holey, gone = _hole(fps, 1)
    rows = _rows(holey, T0 - pd.Timedelta(days=1)) + _rows(gone, T0 - pd.Timedelta(minutes=10))
    row = _frozen(e, entries, p, library._frames(rows), T0.isoformat())
    code, log = _run_check(_check_store(tmp_path, monkeypatch, world, rows, [row]), p)
    assert code == 1
    assert [line for line in log if line.startswith("    created in the hour before the freeze:")] == [
        (f"    created in the hour before the freeze: CPILFESL {gone['CPILFESL']['released'].iloc[0].date()} created "
         f"{(T0 - pd.Timedelta(minutes=10)).isoformat()}")]
    assert log[-2] == f"{CPI_CLAIM} v1: 1 first print(s) created in the hour before the freeze: decide"


def test_a_freeze_the_filter_does_not_reproduce_exits_1(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    rows = _rows(fps, T0 - pd.Timedelta(days=1))
    row = _frozen(e, entries, p, fps, T0.isoformat(), rows)
    row["history"]["n"] += 1                                             # a frozen figure nothing reproduces
    code, log = _run_check(_check_store(tmp_path, monkeypatch, world, rows, [row]), p)
    assert code == 1
    assert log[-2] == (f"{CPI_CLAIM} v1: does not reproduce the freeze, with or without the filter; {boards.REFREEZE}")


# ---------------------------------------------------------------- the rounding check (P2a, read-only)


def _run_rounding(store, p):
    log: list[str] = []
    return boards.rounding_check(store, log.append, panel=p), log


def _with_size(fps: dict, sid: str, ratio: float):
    """(fps with `sid`'s last release set so that its surprise over the typical surprise is `ratio`, that day): the
    stand-in and the typical surprise over the YEARS before it, as surprises.sizes reads them (unrounded)."""
    fp = fps[sid].sort_values("released").reset_index(drop=True)
    day = pd.Timestamp(fp["released"].iloc[-1])
    v = fp["value"].to_numpy(dtype=float)
    n = 1 if surprises.SERIES_STAT[sid] == "level" else surprises.TREND_N
    lo = int((fp["released"] <= day - pd.DateOffset(years=surprises.YEARS)).sum())
    past = [v[j] - v[j - n:j].mean() for j in range(lo + n, len(v) - 1)]
    typical = float(pd.Series(past).abs().median())
    fp.loc[fp.index[-1], "value"] = v[-1 - n:-1].mean() + ratio * typical
    return dict(fps, **{sid: fp}), day


def _summary(log) -> str:
    assert log[-1].startswith("first-prints-freeze-check --rounding: ")
    return log[-1]


def test_the_rounding_check_says_rounding_changes_nothing_and_writes_nothing(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    rows = _rows(fps, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, fps, T0.isoformat(), rows)])
    before = sorted((f.name, f.read_bytes()) for f in tmp_path.rglob("*") if f.is_file())
    code, log = _run_rounding(store, p)
    assert code == 0
    assert f"  reproduces the freeze: {boards.PRINTS} yes; {boards.PRINTS_SURPRISE} yes" in log
    for leg in (boards.PRINTS, boards.PRINTS_SURPRISE):
        assert f"{CPI_CLAIM} v1: {leg}: {boards.ROUNDING_SAME}" in log
        assert (f"{leg}: 0 changed (days by kind: residue surprise 0, residue typical 0, real crossing 0), 0 stored "
                "size(s) moved across a bar") in _summary(log)
    assert _summary(log).endswith("(exit 0); nothing written")
    assert "as stored, on every stored first print: no surprise 0.0 with a non-zero size, no typical 0.0" in log
    assert sorted((f.name, f.read_bytes()) for f in tmp_path.rglob("*") if f.is_file()) == before


def test_a_rounding_that_moves_a_frozen_history_is_named_with_its_kind_and_exits_1(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    rows = _rows(fps, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, fps, T0.isoformat(), rows)])
    monkeypatch.setattr(surprises, "PRINT_DP", 0)          # a rounding coarse enough to move every size
    code, log = _run_rounding(store, p)
    assert code == 1
    assert f"  reproduces the freeze: {boards.PRINTS} no; {boards.PRINTS_SURPRISE} no" in log
    for leg in (boards.PRINTS, boards.PRINTS_SURPRISE):
        (said,) = [x for x in log if x.startswith(f"{CPI_CLAIM} v1: {leg}: rounding changes: ")]
        assert "n " in said and "case dates: " in said and "the conditions hold on " in said
        assert f" ({boards.REAL}: CPILFESL surprise " in said   # real prints moved by a coarse rounding: real, operands said
        assert f"{leg}: 1 changed (days by kind: residue surprise 0, residue typical 0, real crossing " in _summary(log)


def test_a_stored_size_near_a_bar_is_listed_with_its_series_and_release_day(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    near, day = _with_size(fps, "CPILFESL", 1.004)
    rows = _rows(near, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, near, T0.isoformat(), rows)])
    code, log = _run_rounding(store, p)
    (said,) = [x for x in log if x.startswith(f"  near the bar: CPILFESL released {day.date().isoformat()}: ")]
    assert said.endswith("condition >= 1") and "size 1 as stored" in said
    assert f"1 {boards.PRINTS}, 1 {boards.PRINTS_SURPRISE}; " in said
    assert code == 0 and "; 1 stored size(s) within 0.01 of a bar (exit 0)" in _summary(log)


def test_a_stored_size_rounding_moves_across_a_bar_exits_1(tmp_path, world, monkeypatch):
    p, fps, entries = world
    e = _entry(entries)
    for k in range(400):                     # a size on the 2-dp edge of the bar that rounding the prints moves across
        crossed, day = _with_size(fps, "CPILFESL", 0.99495 + k * 1e-6)
        fp = crossed["CPILFESL"]
        stat = surprises.SERIES_STAT["CPILFESL"]
        x = surprises.sizes(fp, stat, round_surprise=False)[day]
        y = surprises.sizes(boards.rounded_frames({"CPILFESL": fp})["CPILFESL"], stat, round_surprise=False)[day]
        if (x >= 1.0) != (y >= 1.0):
            break
    else:
        pytest.fail("no size on the edge found")
    rows = _rows(crossed, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, crossed, T0.isoformat(), rows)])
    code, log = _run_rounding(store, p)
    (said,) = [x for x in log if x.startswith(f"  near the bar: CPILFESL released {day.date().isoformat()}: ")]
    assert f"; moved across it by {boards.PRINTS} ({boards.REAL}: CPILFESL surprise " in said and said.endswith(")")
    assert code == 1
    assert f"{boards.PRINTS}: 0 changed (days by kind: residue surprise 0, residue typical 0, real crossing 0), 1 stored " \
           "size(s) moved across a bar (residue surprise 0, residue typical 0, real crossing 1)" in _summary(log)


def test_a_crossing_far_from_the_bar_is_counted(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-05): with a small typical, rounding can move a size by more than NEAR_BAR on each side,
    so a crossing is tested on every day for every bar, not only for sizes near it."""
    p, fps, entries = world
    e = _entry(entries)
    rows = _rows(fps, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, fps, T0.isoformat(), rows)])
    day = pd.Timestamp(fps["CPILFESL"]["released"].iloc[-1])
    real = surprises.size_table

    def size_table(fp, stat, years=surprises.YEARS, round_surprise=None):   # P2b' moves one size from 0.9 to 1.1
        out = real(fp, stat, years, round_surprise).copy()
        if stat == surprises.SERIES_STAT["CPILFESL"] and day in out.index:
            rounded = bool(round_surprise if round_surprise is not None else surprises.ROUND_SURPRISE)
            out.loc[day, "size"] = 1.1 if rounded else 0.9
        return out

    monkeypatch.setattr(surprises, "size_table", size_table)
    code, log = _run_rounding(store, p)
    (said,) = [x for x in log if x.startswith(f"  near the bar: CPILFESL released {day.date().isoformat()}: ")]
    assert said.startswith(f"  near the bar: CPILFESL released {day.date().isoformat()}: size 0.9 as stored, 0.9 "
                           f"{boards.PRINTS}, 1.1 {boards.PRINTS_SURPRISE}; condition >= 1; moved across it by "
                           f"{boards.PRINTS_SURPRISE} ({boards.REAL}: CPILFESL surprise ")
    assert code == 1
    assert (f"{boards.PRINTS_SURPRISE}: 0 changed (days by kind: residue surprise 0, residue typical 0, real crossing "
            "0), 1 stored size(s) moved across a bar (residue surprise 0, residue typical 0, real crossing 1)") in \
        _summary(log)                                    # the day is after the frozen history's last case


def _constant(fps: dict, sid: str, value: float, real_at: int | None = None) -> dict:
    """`sid`'s first prints all `value` (each surprise is float residue of the 3-print mean), and with `real_at`
    one real print (+0.2) at that position, sized against a residue typical."""
    fp = fps[sid].assign(value=value)
    if real_at is not None:
        fp.loc[fp.index[real_at], "value"] = value + 0.2
    return dict(fps, **{sid: fp})


def test_residue_changes_are_named_by_kind(tmp_path, world, monkeypatch):
    """Repeated prints of 0.7: every surprise as stored is residue of the 3-print mean (+1.1e-16), so is its typical,
    and every size is 1.0 (it meets >= 1). One real print among them is sized against a residue typical (about
    1.8e15). P2b' gives the repeats size 0.0 and the real print no size; P2b changes nothing (0.7 is 0.7)."""
    p, fps, entries = world
    monkeypatch.setattr(surprises, "ROUND_SURPRISE", False)         # frozen as stored, whatever the code's setting
    e = _entry(entries)
    at = 60                                   # a release about 2015, inside the frozen history
    flat = _constant(fps, "CPILFESL", 0.7, real_at=at)
    rows = _rows(flat, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, flat, T0.isoformat(), rows)])
    code, log = _run_rounding(store, p)
    assert code == 1
    assert f"{CPI_CLAIM} v1: {boards.PRINTS}: {boards.ROUNDING_SAME}" in log
    (said,) = [x for x in log if x.startswith(f"{CPI_CLAIM} v1: {boards.PRINTS_SURPRISE}: rounding changes: ")]
    assert f"({boards.RESIDUE_SURPRISE}: CPILFESL surprise " in said and boards.REAL not in said   # the first 10 days
    summary = _summary(log)
    assert f"{boards.PRINTS}: 0 changed (days by kind: residue surprise 0, residue typical 0, real crossing 0)" in summary
    assert f"{boards.PRINTS_SURPRISE}: 1 changed (days by kind: residue surprise " in summary
    assert ", residue typical 1, real crossing 0), " in summary
    real_day = flat["CPILFESL"]["released"].iloc[at].date().isoformat()
    (line,) = [x for x in log if x.startswith(f"  near the bar: CPILFESL released {real_day}: ")]
    assert (f"none {boards.PRINTS_SURPRISE}; condition >= 1; moved across it by {boards.PRINTS_SURPRISE} "
            f"({boards.RESIDUE_TYPICAL}: CPILFESL surprise 0.2, typical ") in line
    (zeros,) = [x for x in log if x.startswith("as stored, on every stored first print: ")]
    assert "CPILFESL: " in zeros and " release(s) with surprise 0.0 and a non-zero size, " in zeros
    assert "CPILFESL: 0 release(s)" not in zeros


def test_a_day_is_residue_only_if_every_release_on_it_is():
    """The reviewer and the planner (2026-12-05): one repeat must not hide another series' real crossing on the same
    session. Each kind is said with the operands it was read from."""
    real, rep_, flat = ("CPILFESL", 0.31, 0.12), ("CPIAUCSL", 2.8e-17, 0.15), ("CPIAUCSL", 0.2, 1.1e-16)
    assert boards._kind([rep_, real]) == boards.REAL
    assert boards._said_kind([rep_, real]) == (f"{boards.REAL}: CPIAUCSL surprise 2.8e-17, typical 0.15; CPILFESL "
                                               "surprise 0.31, typical 0.12")
    assert boards._kind([rep_, ("CPILFESL", 0.0, 0.1)]) == boards.RESIDUE_SURPRISE
    assert boards._kind([rep_, flat]) == boards.RESIDUE_TYPICAL       # each residue, of one kind or the other
    assert boards._kind([flat, real]) == boards.REAL
    assert boards._kind([("CPILFESL", float("nan"), float("nan"))]) == boards.REAL     # nothing to read: real
    assert boards._said_kind([]) == f"{boards.REAL}: no operand read"


def test_two_series_released_on_one_session_are_read_together(world):
    """A claim reading headline and core CPI, released the same day: a repeat of one and a real print of the other
    land on one session, and the day is a real crossing."""
    p, fps, entries = world
    e = copy.deepcopy(_entry(entries))
    e["test_spec"]["conditions"].append({"series": "surprise:CPIAUCSL", "op": ">=", "value": 1.0})
    both = dict(fps, CPIAUCSL=fps["CPILFESL"].assign(value=0.2))      # headline repeats on core's release days
    ops = boards._operands(e, p, both)
    pairs = [v for v in ops.values() if len(v) == 2]
    assert pairs and all({x[0] for x in v} == {"CPILFESL", "CPIAUCSL"} for v in pairs)
    real = [v for v in pairs if not boards._residue({x[0]: x[1] for x in v}["CPILFESL"])]
    assert real and all(boards._kind(v) == boards.REAL for v in real)
    flat = boards._operands(e, p, dict(both, CPILFESL=fps["CPILFESL"].assign(value=0.7)))
    read = [v for v in flat.values() if len(v) == 2 and all(pd.notna(x[1]) for x in v)]   # both have a stand-in
    assert read and all(boards._kind(v) == boards.RESIDUE_SURPRISE for v in read)


def test_days_a_rounding_makes_evaluable_are_said_and_not_counted(tmp_path, world, monkeypatch):
    """Repeated prints of 0.5 (an exact mean): every surprise and typical is exactly 0, so as stored no release has a
    size (TYPICAL_ZERO). P2b' gives each repeat size 0.0, at the stand-in: those days become evaluable. No CHECKED
    figure counts evaluable days and 0.0 never meets >= 1, so it is said on its own line and changes nothing."""
    p, fps, entries = world
    monkeypatch.setattr(surprises, "ROUND_SURPRISE", False)
    e = _entry(entries)
    flat = _constant(fps, "CPILFESL", 0.5)
    rows = _rows(flat, T0 - pd.Timedelta(days=1))
    store = _check_store(tmp_path, monkeypatch, world, rows, [_frozen(e, entries, p, flat, T0.isoformat(), rows)])
    code, log = _run_rounding(store, p)
    assert f"{CPI_CLAIM} v1: {boards.PRINTS}: {boards.ROUNDING_SAME}" in log
    assert f"{CPI_CLAIM} v1: {boards.PRINTS_SURPRISE}: {boards.ROUNDING_SAME}" in log
    (said,) = [x for x in log if x.startswith(f"{CPI_CLAIM} v1: {boards.PRINTS_SURPRISE}: evaluable days ")]
    assert " became evaluable, were null (" in said and "; 0 became null (none)" in said
    assert not [x for x in log if x.startswith(f"{CPI_CLAIM} v1: {boards.PRINTS}: evaluable days ")]
    assert code == 0
    (zeros,) = [x for x in log if x.startswith("as stored, on every stored first print: ")]
    assert "CPILFESL: 0 release(s) with surprise 0.0 and a non-zero size, " in zeros and " with typical 0.0" in zeros


def test_the_rounding_check_reads_each_first_print_exactly_as_stored(world):
    _, fps, _ = world
    rows = _rows(fps, T0)
    got = boards.as_stored_frames(rows)
    assert {k: list(v["value"]) for k, v in got.items()} == {k: [r["value"] for r in rows if r["series"] == k]
                                                             for k in got}
    assert any(abs(x - round(x, 4)) > 1e-9 for x in got["CPILFESL"]["value"])   # unrounded values survive


def test_only_surprise_conditions_read_first_prints():
    """The rounding check measures sizes only, so no condition may read a first print's raw value: the resolver's
    only reader of first prints is surprise_series (a `first_print:SID` name is a stored-series label, never a
    condition). A new raw-value kind must extend the check before it lands."""
    import inspect

    from mca.stats import history_test

    def reads(f) -> bool:
        try:
            return "self.first_prints" in inspect.getsource(f)
        except OSError:                     # generated by dataclass: no source, reads nothing
            return False

    users = sorted(n for n, f in inspect.getmembers(history_test.Resolver, inspect.isfunction) if reads(f))
    assert users == ["surprise_series"]


def test_the_cli_runs_the_rounding_check_only_with_its_flag(tmp_path, monkeypatch):
    from mca import cli

    called = []
    monkeypatch.setattr(cli, "_store", lambda s: None)
    monkeypatch.setattr(boards, "freeze_check", lambda store: called.append("freeze") or 0)
    monkeypatch.setattr(boards, "rounding_check", lambda store: called.append("rounding") or 0)
    cli.cmd_freeze_check(type("A", (), {})(), None)
    cli.cmd_freeze_check(type("A", (), {"rounding": True})(), None)
    assert called == ["freeze", "rounding"]


# ---------------------------------------------------------------- option (i): a late vintage neither fires nor sizes


def _late_world(world):
    p, fps, entries = world
    stored = {(e["id"], e["version"]): json.loads(json.dumps(library.version_row(e, entries, p, fps)))
              for e in library.current(entries)}
    day = p.dates[-1]
    cpi = fps["CPILFESL"]
    hot = released_today(fps, p, "CPILFESL", float(cpi[cpi["released"] < day]["value"].tail(3).mean()) + 2.0)
    return p, hot, entries, stored, day


def _cpi(b):
    row = next(r for r in b["entries"] if r["id"] == CPI_CLAIM)
    return next(t for t in row["today_reading"] if t["series"] == "surprise:CPILFESL")


def test_a_stored_first_print_on_its_calendar_day_reads_as_before(world):
    p, fps, entries, stored, day = _late_world(world)
    plain = library.board(entries, p, "s" * 64, fps, stored=stored)
    assert CPI_CLAIM in plain["triggered"] and _cpi(plain)["value"] > 1      # the precondition: it fires
    b = library.board(entries, p, "s" * 64, fps, stored=stored, calendar={"days": {"CPI": {day}}})
    assert json.dumps(b, sort_keys=True) == json.dumps(plain, sort_keys=True)


def test_a_first_print_that_arrived_after_its_release_day_neither_fires_nor_sizes(world):
    p, fps, entries, stored, day = _late_world(world)
    b = library.board(entries, p, "s" * 64, fps, stored=stored,
                      calendar={"days": {"CPI": {day - pd.Timedelta(days=1)}}})
    t = _cpi(b)
    assert (t["value"], t["reason"], t["reason_key"]) == (None, library.LATE_PRINT_TEXT, library.LATE_PRINT)
    assert (t["source"], t["board_value"], t["sides_differ"]) == ("stored first prints", None, False)
    assert CPI_CLAIM not in b["triggered"]


@pytest.mark.parametrize("calendar,why", [
    ({"error": "OperationalError"}, "could not be read tonight"),
    ({"days": {}}, "holds no"),
])
def test_a_calendar_that_cannot_be_read_never_lets_a_stored_print_fire(world, calendar, why):
    p, fps, entries, stored, day = _late_world(world)
    t = _cpi(library.board(entries, p, "s" * 64, fps, stored=stored, calendar=calendar))
    assert t["value"] is None and t["reason_key"] == library.NO_CALENDAR and why in t["reason"]
    assert t["reason"].endswith(f"so the first print released {day:%B} {day.day}, {day.year} is not used")
    assert "Error" not in t["reason"]
    assert t["reason_key"] != library.LATE_PRINT


def test_a_day_with_no_print_landing_is_unchanged_whatever_the_calendar(world):
    p, fps, entries = world
    stored = {(e["id"], e["version"]): json.loads(json.dumps(library.version_row(e, entries, p, fps)))
              for e in library.current(entries)}
    plain = library.board(entries, p, "s" * 64, fps, stored=stored)
    b = library.board(entries, p, "s" * 64, fps, stored=stored, calendar={"error": "OperationalError"})
    assert json.dumps(b, sort_keys=True) == json.dumps(plain, sort_keys=True)


# ---------------------------------------------------------------- Postgres


def _version(world):
    p, fps, entries = world
    e = next(e for e in library.current(entries) if e["kind"] != "forward")
    return library.version_row(e, entries, p, fps) | {"engine_version": library.VERSION}


FP = {"series": "ICSA", "period": "2026-11-21", "value": 215000.0}


def test_a_freeze_reads_its_boundary_in_one_statement_and_a_later_row_is_never_its_input_on_postgres(pg_url, world):
    s = PgStore(pg_url)
    t, rows = s.first_prints_now()
    assert rows == [] and t.tzinfo is not None                       # an empty table still gives the clock
    s.save_first_prints([FP | {"release_date": "2026-11-26", "vintage_date": "2026-11-26"}])
    t, rows = s.first_prints_now()
    assert [r["series"] for r in rows] == ["ICSA"] and rows[0]["created_at"] <= t
    # A first print stored between the freeze's read and its insert: created after T, so neither the freeze nor
    # the nightly recompute reads it.
    s.save_first_prints([FP | {"release_date": "2026-12-03", "vintage_date": "2026-12-03", "period": "2026-11-28"}])
    v = _version(world)
    assert s.save_library_version(v, created_at=t)
    got = s.stored_library_versions()[(v["id"], int(v["version"]))]["created_at"]
    assert pd.Timestamp(got) == t
    seen = library.first_prints_until(s.first_print_rows(), got)
    assert [str(pd.Timestamp(r["release_date"]).date()) for r in seen] == ["2026-11-26"]
    # Without a boundary the column's default, the insert time, is kept.
    v2 = v | {"version": int(v["version"]) + 1}
    assert s.save_library_version(v2)
    assert pd.Timestamp(s.stored_library_versions()[(v2["id"], int(v2["version"]))]["created_at"]) > t


def test_a_day_saved_without_its_board_refuses_a_freeze_for_a_while_on_postgres(pg_url):
    import psycopg

    s = PgStore(pg_url)
    assert s.nightly_unfinished() is None
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into briefs (date, data_pack, text_plain, pack_hash) values ('2026-12-04', '{}', '', %s)",
                  ("h" * 64,))
    busy = s.nightly_unfinished()
    assert busy.startswith("2026-12-04 was saved at ") and busy.endswith("has no library board yet")
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("update briefs set updated_at = now() - interval '2 hours'")
    assert s.nightly_unfinished() is None                            # a boards step that failed long ago
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("update briefs set updated_at = now()")
        c.execute("insert into library_board (date, pack_hash, version, board) values ('2026-12-04', %s, 'x', '{}')",
                  ("h" * 64,))
    assert s.nightly_unfinished() is None                            # the boards step has run


def test_the_release_calendar_is_read_by_event_on_postgres(pg_url):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        for k, d in (("CPI", "2026-11-13"), ("JOBLESS_CLAIMS", "2026-11-26"), ("FOMC", "2026-12-10")):
            c.execute("insert into calendar_events (event_key, name, date, source) values (%s, %s, %s, 'test')",
                      (k, k, d))
    got = PgStore(pg_url).release_days(["CPI", "JOBLESS_CLAIMS", "JOBS"])
    assert got == {"CPI": {pd.Timestamp("2026-11-13")}, "JOBLESS_CLAIMS": {pd.Timestamp("2026-11-26")}}
