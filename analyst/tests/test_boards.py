"""The nightly boards step and the library's one-off tasks (mca/boards.py; migration 1400; step v)."""

import json
from itertools import pairwise

import pandas as pd
import pytest
from test_jobs import _booted, fake_sources  # noqa: F401 - fake_sources is a fixture

from mca import boards, industries, jobs, library, surprises
from mca.brief import pack_hash
from mca.data import eodhd, fred
from mca.data.http import SourceError
from mca.library_sample import with_industries
from mca.store import CacheStore, PgStore
from mca.universe import INDUSTRY_FUNDS


@pytest.fixture(scope="module")
def world(market):
    return with_industries(market[0])


@pytest.fixture()
def panel(world):
    return world


def _saved(tmp_path, monkeypatch, world):
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    return s, store, day


# ---------------------------------------------------------------- the nightly step


@pytest.mark.usefixtures("fake_sources")
def test_a_rerun_of_a_saved_day_the_same_by_value_keeps_its_hash_and_the_boards_use_it(tmp_path, world, monkeypatch):
    """A day saved by an older run whose text held a -0.0 (and whose hash is that text's): the rerun logs that the
    stored hash is kept, and the boards step writes under that hash, the one the day's brief carries (the planner,
    2026-12-03, condition 1). Since plan 2 (the planner, 2026-12-05) a daily close by hand of a day stored complete
    fetches and writes nothing and exits 1; the re-save is `mca analyse`, which saves a pack the same by value."""
    from test_negative_zero import _set, _zero_path

    s, store, day = _saved(tmp_path, monkeypatch, world)
    res = store.root / "results"
    old = store.load_pack(day)
    _set(old, _zero_path(old), -0.0)
    (res / f"{day}.json").write_text(json.dumps(old, indent=1))
    (res / f"{day}.pack_hash").write_text(pack_hash(old) + "\n")
    text = (res / f"{day}.json").read_text()
    refused: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=refused.append) == 1
    assert any(m.startswith(f"{day} is stored complete; nothing fetched, nothing written.") for m in refused)
    assert (res / f"{day}.json").read_text() == text and store.stored_pack_hash(day) == pack_hash(old)
    logs: list[str] = []
    jobs.analyse(s, store, day, None, log_fn=logs.append)
    assert f"{day}: pack unchanged by value; stored hash kept ({pack_hash(old)})" in logs
    # One line per saved day: the glance yardsticks' changes that cover more than one session (the log only).
    counts = [m for m in logs if m.startswith(f"{day}: glance changes covering more than one session, ")]
    assert len(counts) == 1 and all(f"{rid} " in counts[0] for rid in ("DGS2", "DGS10", "2s10s", "VIX"))
    assert store.stored_pack_hash(day) == pack_hash(old)
    out = boards.run(s, store, day, log_fn=lambda *_: None)
    assert out["library_board"] is True and out["industry_board"] is True
    for table in ("library_board", "industry_board"):
        assert store.stored_board(table, day)["pack_hash"] == pack_hash(old) == store.stored_pack_hash(day)


@pytest.mark.usefixtures("fake_sources")
def test_a_rerun_of_a_saved_day_that_changed_by_value_says_its_hash_was_replaced(tmp_path, world, monkeypatch):
    """A re-save that is not the same by value (a day stored before a unit that adds pack keys) is never silent: one
    line names the old and the new hash (the planner, 2026-12-03). A rerun the same by value, and a first save, do
    not log it. Since plan 2 (the planner, 2026-12-05) that replacement can only happen on a day stored incomplete:
    on a day stored complete the daily close by hand fetches nothing and `mca analyse` refuses, and nothing of the
    day is written."""
    from mca.store import ResaveRefused

    s, store, day = _saved(tmp_path, monkeypatch, world)
    res = store.root / "results"
    old = store.load_pack(day)
    old["display"]["older_key"] = 1                     # as stored by an older run: not the same by value as tonight's
    (res / f"{day}.json").write_text(json.dumps(old, indent=1))
    (res / f"{day}.pack_hash").write_text(pack_hash(old) + "\n")
    text = (res / f"{day}.json").read_text()
    assert store.day_status(day) == "complete"
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 1
    with pytest.raises(ResaveRefused, match=r"display\.older_key: stored, absent now"):
        jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert (res / f"{day}.json").read_text() == text and store.stored_pack_hash(day) == pack_hash(old)
    # The same pack stored incomplete: the run recomputes it, and the replacement is said.
    old["completeness"]["complete"] = False
    (res / f"{day}.json").write_text(json.dumps(old, indent=1))
    (res / f"{day}.pack_hash").write_text(pack_hash(old) + "\n")
    logs: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=logs.append) == 0
    new = store.stored_pack_hash(day)
    assert new != pack_hash(old) and store.day_status(day) == "complete"
    line = f"{day}: pack changed by value; stored hash replaced ({pack_hash(old)} -> {new}); kept brief cleared"
    assert logs.count(line) == 1 and not [m for m in logs if "stored hash kept" in m]
    again: list[str] = []
    jobs.analyse(s, store, day, None, log_fn=again.append)
    assert f"{day}: pack unchanged by value; stored hash kept ({new})" in again
    assert not [m for m in again if "stored hash replaced" in m]
    first: list[str] = []
    s2, store2 = _booted(tmp_path / "fresh", monkeypatch)
    assert jobs.run_daily(s2, store2, day, None, log_fn=first.append) == 0
    assert not [m for m in first if "stored hash replaced" in m or "stored hash kept" in m]


@pytest.mark.usefixtures("fake_sources")
def test_plan_2_the_four_cases(tmp_path, world, monkeypatch, capsys):
    """Plan 2 (the planner, 2026-12-05), one shared predicate (store.day_status) for "complete":
    complete + run by hand: nothing fetched, nothing written, exit 1 (a scheduled run with --skip-if-saved: exit 0);
    complete + analyse, same by value: saved as today, stored bytes and hash kept;
    complete + analyse, different: refused, nothing written, what differs printed, exit 1;
    incomplete + run: recomputed and saved as today."""
    from mca import cli

    s, store, day = _saved(tmp_path, monkeypatch, world)
    res = store.root / "results"

    def files():
        return {p.name: p.read_bytes() for p in res.iterdir()}

    def fetched(*_a, **_k):
        raise AssertionError("fetched on a day stored complete")

    before = files()
    with monkeypatch.context() as m:
        m.setattr(jobs, "update_day", fetched)
        m.setattr(jobs, "fetch_intraday", fetched)
        logs: list[str] = []
        assert jobs.run_daily(s, store, day, None, log_fn=logs.append) == 1
        assert logs[-1].startswith(f"{day} is stored complete; nothing fetched, nothing written.")
        assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, skip_if_saved=True) == 0
    assert files() == before
    # complete + analyse, same by value
    logs = []
    jobs.analyse(s, store, day, None, log_fn=logs.append)
    assert f"{day}: pack unchanged by value; stored hash kept ({store.stored_pack_hash(day)})" in logs
    assert {k: v for k, v in files().items() if not k.endswith(".txt")} == {
        k: v for k, v in before.items() if not k.endswith(".txt")}
    # complete + analyse, different
    old = store.load_pack(day)
    old["glance"][0]["return"] += 0.001
    (res / f"{day}.json").write_text(json.dumps(old, indent=1))
    (res / f"{day}.pack_hash").write_text(pack_hash(old) + "\n")
    before = files()
    monkeypatch.setattr(cli, "_store", lambda _s: store)
    capsys.readouterr()
    assert cli.cmd_analyse(type("A", (), {"date": str(day), "reports": str(tmp_path / "reports")})(), s) == 1
    out = capsys.readouterr().out
    assert out.startswith(f"::error::{day}: refused: the day is stored complete") and "glance[0].return: " in out
    assert files() == before
    # incomplete + run
    old["completeness"]["complete"] = False
    (res / f"{day}.json").write_text(json.dumps(old, indent=1))
    assert store.day_status(day) == "incomplete"
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete" and store.load_pack(day) != old


@pytest.mark.usefixtures("fake_sources")
def test_both_boards_are_written_once_for_the_days_pack_and_the_pack_is_untouched(tmp_path, world, monkeypatch):
    s, store, day = _saved(tmp_path, monkeypatch, world)
    before = json.dumps(store.load_pack(day), sort_keys=True)
    h = store.stored_pack_hash(day)
    out = boards.run(s, store, day, log_fn=lambda *_: None)
    assert out["library_board"] is True and out["industry_board"] is True
    lib, ind = store.stored_board("library_board", day), store.stored_board("industry_board", day)
    assert lib["pack_hash"] == h == lib["board"]["pack_hash"] and lib["version"] == library.VERSION
    assert ind["board"]["asof"] == str(day) and ind["version"] == industries.VERSION
    assert {f["ticker"] for f in ind["board"]["funds"]} >= {i.ticker for i in INDUSTRY_FUNDS}
    assert all(f["basis_stale"] is None for f in ind["board"]["funds"])
    # Today's driver moves are the stored pack's glance strip rows, not a re-read.
    rows = {r["id"]: r for r in store.load_pack(day)["display"]["glance"]["rows"]}
    t = ind["board"]["drivers_today"]
    for d, rid, k in (("y10", "DGS10", 0.1), ("oil", "USO", 1), ("dollar", "UUP", 1), ("credit", "HYG-IEF", 1)):
        ch = rows[rid].get("change")
        assert t[d]["change"] == (None if ch is None else pytest.approx(ch * k, abs=1e-4))
        assert t[d]["observed"] == (rows[rid].get("observed") if ch is not None else None)
    # The pack's first prints are appended, as the pack read them.
    items = [i for i in store.load_pack(day)["surprises"]["items"] if i.get("first_print") is not None]
    fps = store.stored_first_prints()
    assert out["first_prints"] == len(items) > 0
    for it in items:
        row = fps[it["series"]].set_index("released").loc[pd.Timestamp(it["released"])]
        assert row["value"] == it["first_print"] and row["observed"] == pd.Timestamp(it["observed"])
    # A re-run keeps the first snapshot and adds nothing.
    again = boards.run(s, store, day, log_fn=lambda *_: None)
    assert again["library_board"] is False and again["industry_board"] is False and again["first_prints"] == 0
    assert json.dumps(store.load_pack(day), sort_keys=True) == before and store.stored_pack_hash(day) == h
    assert pack_hash(store.load_pack(day)) == h


@pytest.mark.usefixtures("fake_sources")
def test_the_industry_board_flags_a_fund_whose_refetch_failed(tmp_path, world, monkeypatch):
    s, store, day = _saved(tmp_path, monkeypatch, world)
    store.save_fund_refetch("XRT", day, False, "history not re-fetched after a split or dividend (down)")
    boards.run(s, store, day, log_fn=lambda *_: None)
    funds = {f["ticker"]: f for f in store.stored_board("industry_board", day)["board"]["funds"]}
    assert funds["XRT"]["basis_stale"] == {"since": str(day),
                                           "reason": "history not re-fetched after a split or dividend (down)"}
    assert funds["KRE"]["basis_stale"] is None


@pytest.mark.usefixtures("fake_sources")
def test_the_boards_step_names_each_fund_not_ok_each_night(tmp_path, world, monkeypatch):
    """The planner (12-23, (b)): one line each night, print only, naming each industry fund whose re-fetch record
    is not ok, with its first failed night, its reason and whether it is past the retry cap; "none" with none."""
    from mca import refetch

    s, store, day = _saved(tmp_path, monkeypatch, world)
    logged = []
    boards.run(s, store, day, log_fn=logged.append)
    assert f"boards {day} industry funds not ok: none" in logged
    old = day - pd.Timedelta(days=refetch.RETRY_SESSIONS).to_pytimedelta()
    store.save_fund_refetch("XRT", day, False, "history not re-fetched after a split or dividend (down)")
    store.save_fund_refetch("KRE", old, False, refetch.DIFFERS_NO_LIST)
    logged.clear()
    boards.run(s, store, day, log_fn=logged.append)          # the boards are written once; the line is each night's
    n = refetch.nights(old, day)
    assert n == refetch.RETRY_SESSIONS + 1                    # every day a trading day here
    assert (f"boards {day} industry funds not ok: 2: KRE since {old}, night {n}, beyond the "
            f"{refetch.RETRY_SESSIONS}-session retry cap: for a repair by hand: {refetch.DIFFERS_NO_LIST} | "
            f"XRT since {day}, night 1: history not re-fetched after a split or dividend (down)") in logged, [
                x for x in logged if "not ok" in x]


@pytest.mark.usefixtures("fake_sources")
def test_one_board_failing_does_not_stop_the_other(tmp_path, world, monkeypatch):
    s, store, day = _saved(tmp_path, monkeypatch, world)
    monkeypatch.setattr(industries, "board", lambda *a, **k: 1 / 0)
    issues, logged = [], []
    out = boards.run(s, store, day, logged.append, issues)
    assert out["library_board"] is True and out["industry_board"] is None
    assert store.stored_board("industry_board", day) is None and issues == ["industry board: ZeroDivisionError"]
    assert any("industry board failed" in m for m in logged)


@pytest.mark.usefixtures("fake_sources")
def test_the_nightly_step_logs_the_three_first_print_lines_and_reads_the_calendar(tmp_path, world, monkeypatch):
    """P3 (the planner, 2026-12-03): every night prints how many first prints were filled, how many differ from a
    stored row (0 included) and how many filled ones are dated on a non-calendar day."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    logged: list = []
    out = boards.run(s, store, day, logged.append, [])
    lines = [x for x in logged if x.startswith(f"boards {day} first prints ")]
    assert [x.split(":")[0] for x in lines] == [f"boards {day} first prints filled",
                                                f"boards {day} first prints differing from stored",
                                                f"boards {day} first prints filled on a non-calendar day"]
    assert {"filled", "differing", "filled_off_calendar"} <= out.keys() and out["library_board"] is True


@pytest.mark.usefixtures("fake_sources")
def test_a_calendar_that_cannot_be_read_still_leaves_the_boards(tmp_path, world, monkeypatch):
    s, store, day = _saved(tmp_path, monkeypatch, world)

    def boom(*a, **k):
        raise OSError("calendar gone")

    monkeypatch.setattr(store, "release_days", boom)
    issues: list = []
    out = boards.run(s, store, day, lambda *_: None, issues)
    assert out["library_board"] is True and out["industry_board"] is True
    assert "release calendar: OSError" in issues


def _with_pack(store, change):
    """The store, with the day's pack read back changed by `change` (a copy; the stored pack is untouched)."""
    load = store.load_pack

    def changed(d):
        pack = json.loads(json.dumps(load(d)))
        change(pack)
        return pack

    store.load_pack = changed


def _release(pack, **kw):
    pack["events_today"] = [*(pack.get("events_today") or []),
                            {"event_key": "CPI", "name": "CPI", "time_et": "08:30", **kw}]


def _library_board(tmp_path, monkeypatch, world, change=None):
    """One nightly boards step on a freshly saved day, with the day's pack read back changed by `change`; returns
    (out, the stored library board, issues, log lines)."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    if change is not None:
        _with_pack(store, change)
    issues: list = []
    logged: list = []
    out = boards.run(s, store, day, logged.append, issues)
    row = store.stored_board("library_board", day)
    return out, row and row["board"], issues, logged


@pytest.mark.usefixtures("fake_sources")
@pytest.mark.parametrize("change", [
    lambda p: (_release(p, date=p["date"]), p.pop("date")),         # a pack without date
    lambda p: _release(p),                                           # a ticker-less event without date
], ids=["pack-without-date", "release-without-date"])
def test_release_links_that_cannot_be_built_never_cost_the_library_board(tmp_path, world, monkeypatch, change):
    """The planner (2026-12-03): the release links are read in their own part; on any failure the board is still
    written, with release_links null (could not look, unlike [], looked and found none), the exception type in
    release_links_error, and the failure in the issues; everything else on it is as before."""
    *_, healthy, ok_issues, _ = _library_board(tmp_path / "healthy", monkeypatch, world)
    assert ok_issues == [] and healthy["release_links"] == [] and healthy["release_links_error"] is None
    out, b, issues, logged = _library_board(tmp_path / "broken", monkeypatch, world, change)
    assert issues == ["release links: KeyError"]
    assert any("release links: failed: KeyError: 'date'" in m for m in logged)
    assert out["library_board"] is True and b["release_links"] is None and b["release_links_error"] == "KeyError"
    mine = {"release_links", "release_links_error"}
    assert {k: v for k, v in b.items() if k not in mine} == {k: v for k, v in healthy.items() if k not in mine}


def _explained(pack, state):
    pack["event_explainers"] = {"items": [{"event_key": "CPI", "kind": "release", "state": state},
                                          {"event_key": "EARNINGS:XYZ", "kind": "earnings", "state": "reacted"}]}


def test_release_keys_found_none_while_the_pack_explains_a_release_is_an_error():
    """[] means looked and found none (the planner, 2026-12-03): a pack that explains a release or rate decision that
    reacted today, with no release key found, raises NoReleaseKeys; one whose releases react after the close
    ("pending") or explains only company results has none today, honestly."""
    pack = {"events_today": [], "events_prior": []}
    assert boards.release_keys(pack) == []
    _explained(pack, "pending")
    assert boards.release_keys(pack) == []
    _explained(pack, "reacted")
    with pytest.raises(boards.NoReleaseKeys, match="explains CPI"):
        boards.release_keys(pack)


@pytest.mark.usefixtures("fake_sources")
def test_a_board_whose_release_keys_went_missing_says_so(tmp_path, world, monkeypatch):
    *_, healthy, _, _ = _library_board(tmp_path / "healthy", monkeypatch, world)
    def change(p):
        p["events_today"], p["events_prior"] = [], []
        _explained(p, "reacted")

    out, b, issues, _ = _library_board(tmp_path / "missing", monkeypatch, world, change)
    assert issues == ["release links: NoReleaseKeys"]
    assert out["library_board"] is True and b["release_links"] is None and b["release_links_error"] == "NoReleaseKeys"
    mine = {"release_links", "release_links_error"}
    assert {k: v for k, v in b.items() if k not in mine} == {k: v for k, v in healthy.items() if k not in mine}


@pytest.mark.usefixtures("fake_sources")
def test_card_links_that_cannot_be_built_never_cost_the_library_board(tmp_path, world, monkeypatch):
    """card_links can raise the same way, on a pack whose cards are not objects: null, with the type, and flagged;
    the board is still written."""
    out, b, issues, logged = _library_board(tmp_path, monkeypatch, world,
                                            lambda p: p.__setitem__("cards", ["not a card"]))
    assert issues == ["card links: AttributeError"] and any("card links: failed: AttributeError" in m for m in logged)
    assert out["library_board"] is True and b["entries"]
    assert b["card_links"] is None and b["card_links_error"] == "AttributeError"
    assert b["release_links"] == [] and b["release_links_error"] is None


@pytest.mark.usefixtures("fake_sources")
def test_no_board_for_a_day_not_saved_complete(tmp_path, world, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = world.dates[-4].date()
    assert boards.run(s, store, day, log_fn=lambda *_: None)["note"] == "day not saved"
    # A same-night run: on a run for a past day a failed list refuses the run (test_rebase_past_day.py).
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    monkeypatch.setattr(eodhd, "corporate_actions", lambda *a, **k: (_ for _ in ()).throw(SourceError("down")))
    jobs.run_daily(s, store, day, None, log_fn=lambda *_: None)
    assert store.day_status(day) == "incomplete"
    assert boards.run(s, store, day, log_fn=lambda *_: None)["note"] == "day incomplete"
    assert store.stored_board("library_board", day) is None


@pytest.mark.usefixtures("fake_sources")
def test_a_redone_day_gets_a_new_board_and_the_old_one_stays(tmp_path, world, monkeypatch):
    s, store, day = _saved(tmp_path, monkeypatch, world)
    boards.run(s, store, day, log_fn=lambda *_: None)
    old = store.stored_pack_hash(day)
    (store.root / "results" / f"{day}.pack_hash").write_text("sha256:redone")
    assert boards.run(s, store, day, log_fn=lambda *_: None)["industry_board"] is True
    assert store.stored_board("industry_board", day)["pack_hash"] == "sha256:redone"
    assert store.stored_board("industry_board", day, old)["pack_hash"] == old


def test_the_cli_step_never_fails_the_run(tmp_path, monkeypatch, capsys):
    from mca import cli

    monkeypatch.setattr(boards, "run", lambda *a, **k: a[4].append("x: Boom"))
    monkeypatch.setattr(cli, "_store", lambda s: CacheStore(tmp_path))
    assert cli.cmd_boards(type("A", (), {"today": "2026-12-08"})(), None) == 0
    assert "issues: x: Boom" in capsys.readouterr().out


def test_pack_first_prints_reads_the_surprise_items():
    pack = {"surprises": {"items": [
        {"series": "CPILFESL", "observed": "2026-10-01", "released": "2026-11-13", "first_print": 0.31},
        {"series": "PAYEMS", "observed": "2026-10-01", "released": "2026-11-07", "first_print": None}]}}
    assert boards.pack_first_prints(pack) == [{"series": "CPILFESL", "release_date": "2026-11-13",
                                               "period": "2026-10-01", "value": 0.31, "vintage_date": "2026-11-13"}]
    assert boards.pack_first_prints({}) == []


# ---------------------------------------------------------------- one-off tasks


def _alfred(sid, year):
    """A made-up ALFRED: one new monthly observation first published on the 12th of each month, never revised."""
    out = []
    for m in range(1, 13):
        rel = pd.Timestamp(year, m, 12)
        obs = (rel - pd.DateOffset(months=1)).replace(day=1)
        end = (rel + pd.DateOffset(months=1) - pd.Timedelta(days=1)).date()
        for k in range(3):   # the vintage dated `rel` holds the new observation and the two before it
            o = (obs - pd.DateOffset(months=k)).date()
            out.append({"date": str(o), "realtime_start": str(max(rel.date(), pd.Timestamp(year, 1, 1).date())),
                        "realtime_end": str(end), "value": str(100 + o.year * 12 + o.month)})
    return out


def test_first_print_backfill_is_written_once(tmp_path):
    store = CacheStore(tmp_path)
    s = type("S", (), {"fred_key": "x"})()
    logged = []
    n = boards.backfill_first_prints(s, store, write=False, start="2020-01-01", series=["CPILFESL"], fetch=_alfred,
                                     log_fn=logged.append, today=pd.Timestamp("2021-12-31").date())
    assert n == 24 and store.stored_first_prints() == {}
    assert boards.backfill_first_prints(s, store, write=True, start="2020-01-01", series=["CPILFESL"], fetch=_alfred,
                                        log_fn=logged.append, today=pd.Timestamp("2021-12-31").date()) == 24
    fp = store.stored_first_prints()["CPILFESL"]
    assert len(fp) == 24 and fp["released"].iloc[0] == pd.Timestamp("2020-01-12")
    assert fp["observed"].iloc[0] == pd.Timestamp("2019-12-01")
    assert boards.backfill_first_prints(s, store, write=True, start="2020-01-01", series=["CPILFESL"], fetch=_alfred,
                                        log_fn=logged.append, today=pd.Timestamp("2021-12-31").date()) == 0


def test_a_revision_only_vintage_early_in_a_year_does_not_repeat_a_period(tmp_path):
    """The planner (2026-12-02): surprises.first_prints starts each year afresh, so a vintage on 2021-01-05 that
    only revises earlier months would be read as a first print of 2020-11 (already released 2020-12-12). The
    backfill keeps each period once, at its earliest release, and says how many it dropped."""
    def fetch(sid, y):
        out = _alfred(sid, y)
        if y == 2021:
            for k, o in enumerate(["2020-09-01", "2020-10-01", "2020-11-01"]):
                out.append({"date": o, "realtime_start": "2021-01-05", "realtime_end": "2021-01-11",
                            "value": str(100 + 2020 * 12 + 9 + k + 0.5)})
        return out

    raw = surprises.first_prints(fetch("CPILFESL", 2021), "mom", pd.Timestamp("2021-01-01"))
    assert raw["released"].iloc[0] == pd.Timestamp("2021-01-05")    # the defect, upstream of the backfill
    logged = []
    store = CacheStore(tmp_path)
    assert boards.backfill_first_prints(type("S", (), {"fred_key": "x"})(), store, write=True, start="2020-01-01",
                                        series=["CPILFESL"], fetch=fetch, log_fn=logged.append,
                                        today=pd.Timestamp("2021-12-31").date()) == 24
    fp = store.stored_first_prints()["CPILFESL"]
    assert not (fp["released"] == pd.Timestamp("2021-01-05")).any()
    assert fp.set_index("observed").loc[pd.Timestamp("2020-11-01"), "released"] == pd.Timestamp("2020-12-12")
    assert "  CPILFESL: 24 first prints found, 24 new written; dropped as repeats: 1" in logged


def test_the_backfill_requests_no_year_before_a_series_first_release(monkeypatch):
    years = []
    monkeypatch.setattr(library, "FIRST_PRINT_STARTS", {"ICSA": "2009-05-28"})
    boards.backfill_first_prints(type("S", (), {"fred_key": "x"})(), None, start="1996-01-01", series=["ICSA"],
                                 fetch=lambda sid, y: years.append(y) or [], log_fn=lambda *_: None,
                                 today=pd.Timestamp("2010-12-31").date())
    assert years == [2009, 2010]


def test_the_dry_run_prints_a_sample_gaps_and_the_check_days(tmp_path, monkeypatch):
    monkeypatch.setattr(boards, "CHECK_DAYS", {"CPILFESL": ["2020-03-12", "2020-03-13"]})

    def fetch(sid, y):                                        # no release in May 2020
        return [r for r in _alfred(sid, y) if r["realtime_start"] != "2020-05-12"]

    logged = []
    boards.backfill_first_prints(type("S", (), {"fred_key": "x"})(), CacheStore(tmp_path), start="2020-01-01",
                                 series=["CPILFESL"], fetch=fetch, log_fn=logged.append,
                                 today=pd.Timestamp("2020-12-31").date())
    lines = [ln.strip() for ln in logged]
    assert "CPILFESL value = percent change from the prior month, as first published" in lines
    assert [ln.split(" period")[0] for ln in lines if ln.startswith(("first:", "last:"))] == [
        "first: released 2020-01-12", "first: released 2020-02-12", "first: released 2020-03-12",
        "last: released 2020-10-12", "last: released 2020-11-12", "last: released 2020-12-12"]
    assert "gap: 2020-04-12 to 2020-06-12 (61 days, more than 45)" in lines
    assert any(ln.startswith("check: released 2020-03-12 period 2020-02-01 value ") for ln in lines)
    assert "check: no first print released 2020-03-13" in lines
    assert boards.value_meaning("PAYEMS") == "change from the prior month, in thousands, as first published"
    assert boards.value_meaning("ICSA") == "level, in claims, as first published"


@pytest.mark.usefixtures("fake_sources")
def test_when_the_versions_cannot_be_read_every_forward_entry_is_still_listed(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-02): if the nightly read of the stored versions fails, no forward entry drops off the
    page silently; each is listed with that reason, and both boards are still written."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    from mca.library_sample import sample_entries

    entries = sample_entries()
    monkeypatch.setattr(library, "load", lambda path=None: entries)

    def broken():
        raise RuntimeError("table unreadable")

    store.stored_library_versions = broken
    issues: list = []
    out = boards.run(s, store, day, log_fn=lambda *_: None, issues=issues)
    assert issues == ["library versions: RuntimeError"] and out["library_board"] is True
    miss = {m["id"]: m["reason"] for m in store.stored_board("library_board", day)["board"]["missing"]}
    assert {i for i, r in miss.items() if r == boards.NOT_READ} == {e["id"] for e in entries if e["kind"] == "forward"}


@pytest.mark.usefixtures("fake_sources")
def test_one_entry_that_fails_in_the_versions_step_is_listed_alone(tmp_path, world, monkeypatch):
    """The planner and the reviewer (2026-12-02): only a failed read of the stored versions marks every forward entry
    NOT_READ. One entry whose version row cannot be computed (here a new tracker version) is listed with its own
    reason and flagged in the run's issues; the frozen forward entries keep their scorecards, and a forward entry not
    stored yet is not frozen."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    entries = _deep_enough(monkeypatch, world, store)
    assert len(boards.library_versions(store, write=True, log_fn=lambda *_: None)) == 25
    tracker = next(e for e in entries if e["kind"] == "tracker")
    fwd = next(e for e in entries if e["kind"] == "forward")
    monkeypatch.setattr(library, "load", lambda path=None: [*entries, dict(tracker, version=2), dict(fwd, version=2)])
    row = library.version_row

    def broken(e, *a, **k):
        if e["kind"] != "forward":
            raise ValueError("bad display spec")
        return row(e, *a, **k)

    monkeypatch.setattr(library, "version_row", broken)
    issues: list = []
    out = boards.run(s, store, day, log_fn=lambda *_: None, issues=issues)
    assert issues == [f"library version {tracker['id']}: ValueError"]       # flagged, and the step goes on
    assert out["library_board"] is True and out["industry_board"] is True
    board = store.stored_board("library_board", day)["board"]
    assert {m["id"]: m["reason"] for m in board["missing"]} == {
        tracker["id"]: library.VERSION_NOT_COMPUTED, fwd["id"]: boards.NOT_FROZEN}
    assert {m["id"]: m.get("reason_key") for m in board["missing"]} == {
        tracker["id"]: "version_not_computed", fwd["id"]: None}          # the error is in the run log only
    scored = [r for r in board["entries"] if r["kind"] == "forward" and r["error"] is None and r["id"] != fwd["id"]]
    assert len(scored) == 21 and board["multiple_testing_note"].startswith("21 principles are tested here")
    # library/2: each frozen claim's stored history is on the board and reproduces tonight; the new version has none.
    assert all(r["history"]["sample"] == "history" and r["history"]["check"] == "ok" for r in scored)
    assert next(r for r in board["entries"] if r["id"] == fwd["id"])["history"] is None
    assert isinstance(board["card_links"], list) and isinstance(board["release_links"], list)


@pytest.mark.usefixtures("fake_sources")
def test_any_other_failure_in_the_versions_step_lists_only_the_unfrozen(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-02): if the versions step fails after the stored versions were read, the frozen entries
    keep their scorecards and each forward entry not stored yet is listed as not frozen; nothing is NOT_READ."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    entries = _deep_enough(monkeypatch, world, store)
    boards.library_versions(store, write=True, log_fn=lambda *_: None)
    fwd = next(e for e in entries if e["kind"] == "forward")
    monkeypatch.setattr(library, "load", lambda path=None: [*entries, dict(fwd, version=2)])

    def fails(*_a, **_k):
        raise RuntimeError("the step broke")

    monkeypatch.setattr(boards, "library_versions", fails)
    issues: list = []
    out = boards.run(s, store, day, log_fn=lambda *_: None, issues=issues)
    assert issues == ["library versions: RuntimeError"] and out["library_board"] is True and out["not_frozen"] == 1
    board = store.stored_board("library_board", day)["board"]
    assert {m["id"]: m["reason"] for m in board["missing"]} == {fwd["id"]: boards.NOT_FROZEN}


@pytest.mark.usefixtures("fake_sources")
def test_a_library_that_cannot_be_loaded_still_leaves_the_industry_board(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-02): a bad library.toml fails the library parts only; the step does not raise and the
    industry board is still written."""
    s, store, day = _saved(tmp_path, monkeypatch, world)

    def bad(path=None):
        raise ValueError("library.toml does not parse")

    monkeypatch.setattr(library, "load", bad)
    issues: list = []
    out = boards.run(s, store, day, log_fn=lambda *_: None, issues=issues)
    assert issues == ["library versions: ValueError", "library entries: ValueError", "library board: ValueError"]
    assert out["industry_board"] is True and out["library_board"] is None and out["not_frozen"] == 0


def test_fred_today_is_central_time_and_the_current_year_is_clamped_to_it(monkeypatch, tmp_path):
    """The planner's firstprints dry run (2026-12-02, 05:50Z): realtime_end 2026-12-31 was refused for being after
    FRED's today (2026-12-01 in Central time), so 2026 had no first prints."""
    from datetime import date

    assert boards.fred_today(pd.Timestamp("2026-12-02T05:50Z")) == date(2026, 12, 1)
    assert boards.fred_today(pd.Timestamp("2026-12-02T06:00Z")) == date(2026, 12, 2)
    assert boards.fred_today(pd.Timestamp("2027-01-01T03:00Z")) == date(2026, 12, 31)
    calls = []
    monkeypatch.setattr(fred, "_get", lambda path, key, **kw: calls.append(kw) or {"observations": []})
    boards.alfred_year("x", "ICSA", 2026, date(2026, 12, 1))
    boards.alfred_year("x", "ICSA", 2025, date(2026, 12, 1))
    assert [c["realtime_end"] for c in calls] == ["2026-12-01", "2025-12-31"]
    assert boards.alfred_year("x", "ICSA", 2027, date(2026, 12, 31)) == [] and len(calls) == 2
    # At 03:00Z on New Year's Day the backfill's last year is still the old one in Central time.
    years = []
    boards.backfill_first_prints(type("S", (), {"fred_key": "x"})(), CacheStore(tmp_path), start="2025-01-01",
                                 series=["ICSA"], fetch=lambda sid, y: years.append(y) or [], log_fn=lambda *_: None,
                                 today=boards.fred_today(pd.Timestamp("2027-01-01T03:00Z")))
    assert years == [2025, 2026]


def test_the_backfill_logs_each_series_coverage_by_year(tmp_path):
    logged = []
    boards.backfill_first_prints(type("S", (), {"fred_key": "x"})(), CacheStore(tmp_path), start="2020-01-01",
                                 series=["CPILFESL"], fetch=_alfred, log_fn=logged.append,
                                 today=pd.Timestamp("2021-12-31").date())
    assert "    CPILFESL: earliest 2020-01-12, latest 2021-12-12; per year 2020:12 2021:12" in logged
    assert boards.coverage("ICSA", []) == "ICSA: none"


def test_surprise_series_are_the_libraries():
    assert boards.surprise_series() == ["CPILFESL", "ICSA", "PAYEMS", "RSAFS"]


def _deep_enough(monkeypatch, world, store):
    """The synthetic store as if fully backfilled: its first close is the depth floor and the first prints of the
    library's surprise series are stored from then on."""
    from mca.library_sample import sample_entries, sample_first_prints, sample_panel
    from mca.store import macro_long

    start = str(world.dates[0].date())
    monkeypatch.setattr(library, "DEPTH_FLOOR", start)
    monkeypatch.setattr(library, "FIRST_PRINT_FLOOR", start)
    monkeypatch.setattr(library, "FIRST_DATES", {})
    extra = ["T10Y2Y", "T10Y3M", "T10YIE", "DFII10", "DFEDTAR", "DFEDTARU", "DFEDTARL", "SAHMREALTIME"]
    store.insert_macro_if_absent(macro_long(sample_panel().macro[extra], "fred"))
    fps = sample_first_prints(world)
    store.save_first_prints([{"series": k, "release_date": r["released"], "period": r["observed"],
                              "value": float(r["value"]), "vintage_date": r["released"]}
                             for k, v in fps.items() for r in v.to_dict("records")])
    entries = sample_entries()                      # `added` inside the synthetic history
    monkeypatch.setattr(library, "load", lambda path=None: entries)
    return entries


@pytest.mark.usefixtures("fake_sources")
def test_no_history_is_frozen_before_the_backfill(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-02): a version whose own series do not reach back to their expected start gets no row,
    in a dry run or for real; it is listed with the reason. Trackers and slow entries have no history to freeze."""
    from mca.library_sample import sample_entries

    _, store = _booted(tmp_path, monkeypatch)
    entries = sample_entries()
    monkeypatch.setattr(library, "load", lambda path=None: entries)
    refused: dict = {}
    new = boards.library_versions(store, write=True, log_fn=lambda *_: None, refused=refused)
    assert {r["kind"] for r in new} == {"tracker", "slow"} and len(new) == 3
    assert len(refused) == 22 and all(r.startswith("history not backfilled yet: ") for r in refused.values())
    assert "DFII10 not stored, expected from 2003-01-02" in refused["real_yields_up_gold_down"]
    assert "GLD starts 2010-01-04, expected 2004-11-18" in refused["real_yields_up_gold_down"]
    assert "CPILFESL first prints" in refused["cpi_hot_2y_up"]
    assert {k for k, _ in store.stored_library_versions()} == {r["id"] for r in new}


@pytest.mark.usefixtures("fake_sources")
def test_the_nightly_step_never_writes_a_version_row(tmp_path, world, monkeypatch):
    """The planner and the reviewer (2026-12-02): a freeze is permanent, so it is a deliberate act. Even with every
    entry deep enough, the nightly step writes no library_versions row at all (a store that refuses one still gets
    both boards), and lists each forward entry as not frozen yet; the manual --write freezes them, a second --write
    changes nothing, and the next night lists none."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    entries = _deep_enough(monkeypatch, world, store)
    fwd = [e["id"] for e in entries if e["kind"] == "forward"]
    save, supersede = store.save_library_version, store.supersede_library_version

    def refuse(*_a, **_k):
        raise AssertionError("the nightly step wrote a library_versions row")

    store.save_library_version = store.supersede_library_version = refuse
    issues: list = []
    out = boards.run(s, store, day, log_fn=lambda *_: None, issues=issues)
    assert issues == [] and out["library_board"] is True and out["industry_board"] is True
    assert out["not_frozen"] == len(fwd) == 22 and store.stored_library_versions() == {}
    board = store.stored_board("library_board", day)["board"]
    miss = {m["id"]: m["reason"] for m in board["missing"]}
    assert all(miss[i] == boards.NOT_FROZEN == "history not frozen yet" for i in fwd)
    assert len(board["missing"]) == len(miss)           # each entry once, whatever else is missing for it
    e = next(x for x in entries if x["id"] == "cpi_hot_2y_up")
    assert next(m for m in board["missing"] if m["id"] == e["id"]) == {
        "id": e["id"], "statement": e["statement"], "theme": e["theme"], "target_label": "2-year Treasury yield",
        "reason": "history not frozen yet"}
    # Tracker and slow entries read the stored series, not a version row: their readings are on the board.
    assert all(r["reading"] is not None for r in board["entries"] if r["kind"] != "forward")
    # The manual task writes every row; a second run changes nothing; the nightly step then lists none.
    store.save_library_version, store.supersede_library_version = save, supersede
    assert len(boards.library_versions(store, write=True, log_fn=lambda *_: None)) == 25
    stored = store.stored_library_versions()
    assert boards.library_versions(store, write=True, log_fn=lambda *_: None) == []
    assert store.stored_library_versions() == stored
    refused: dict = {}
    boards.library_versions(store, write=False, log_fn=lambda *_: None, refused=refused, forward=False)
    assert refused == {} and store.stored_library_versions() == stored


@pytest.mark.usefixtures("fake_sources")
def test_an_entry_added_after_the_last_close_still_shows_its_history_checks(tmp_path, world, monkeypatch):
    """The planner (2026-12-02): the dry run prints the depth and recency findings for every forward entry, even one
    refused because its `added` date (here the day after the last stored close) is not a stored close yet, so the
    whole guard can be read beforehand. The reason stays the date."""
    from mca.library_sample import sample_entries

    _, store = _booted(tmp_path, monkeypatch)
    added = str((world.dates[-1] + pd.Timedelta(days=1)).date())
    why = f"added {added} is after the last stored close"

    def dry_run(entries):
        monkeypatch.setattr(library, "load", lambda path=None: [dict(e, added=added) for e in entries])
        refused: dict = {}
        lines: list[str] = []
        new = boards.library_versions(store, write=False, log_fn=lines.append, refused=refused)
        assert len(new) == 3 and len(refused) == 22 and set(refused.values()) == {why}
        checks = {ln.split()[0]: nxt for ln, nxt in pairwise(lines) if ln.endswith(why)}
        assert len(checks) == 22
        assert all(c.startswith("    history checks in the stored data: ") for c in checks.values())
        return checks

    checks = dry_run(sample_entries())
    assert "GLD starts 2010-01-04, expected 2004-11-18" in checks["real_yields_up_gold_down"]
    assert "CPILFESL first prints" in checks["cpi_hot_2y_up"]
    checks = dry_run(_deep_enough(monkeypatch, world, store))
    assert all(c.endswith(": none failing") for c in checks.values()), checks


@pytest.mark.usefixtures("fake_sources")
def test_library_versions_written_once_and_superseded_once_backfilled(tmp_path, world, monkeypatch):
    _, store = _booted(tmp_path, monkeypatch)
    entries = _deep_enough(monkeypatch, world, store)
    refused: dict = {}
    new = boards.library_versions(store, write=False, log_fn=lambda *_: None, refused=refused)
    assert refused == {}, refused
    assert len(new) == 25 and store.stored_library_versions() == {}
    boards.library_versions(store, write=True, log_fn=lambda *_: None)
    assert len(store.stored_library_versions()) == 25
    assert boards.library_versions(store, write=True, log_fn=lambda *_: None) == []
    v2 = dict(entries[0], version=2)
    monkeypatch.setattr(library, "load", lambda path=None: [*entries, v2])
    got = boards.library_versions(store, write=True, log_fn=lambda *_: None)
    assert [(r["id"], r["version"]) for r in got] == [(v2["id"], 2)]
    assert store.stored_library_versions()[(v2["id"], 1)]["superseded_by"] == 2


@pytest.mark.usefixtures("fake_sources")
def test_one_entry_whose_depth_cannot_be_checked_is_refused_and_the_others_freeze(tmp_path, world, monkeypatch):
    """The reviewer (2026-12-02): an unknown feature name raises in the depth check; that entry is refused with the
    reason and every other entry still freezes."""
    _, store = _booted(tmp_path, monkeypatch)
    entries = _deep_enough(monkeypatch, world, store)
    bad = dict(entries[0], id="bad_feature",
               test_spec=dict(entries[0]["test_spec"], conditions=[{"series": "feature:nope", "op": ">", "value": 0}]))
    monkeypatch.setattr(library, "load", lambda path=None: [*entries, bad])
    refused: dict = {}
    new = boards.library_versions(store, write=True, log_fn=lambda *_: None, refused=refused)
    assert len(new) == 25 and list(refused) == ["bad_feature"]
    assert refused["bad_feature"] == library.HISTORY_UNCHECKED            # the KeyError is in the run log only


def test_industry_history_backfill(tmp_path, world, monkeypatch):
    store = CacheStore(tmp_path)
    s = type("S", (), {"eodhd_key": "x", "fred_key": "x"})()

    starts = set()

    def history(sym, key, start=None, end=None):
        starts.add(str(start))
        t = sym.split(".")[0]
        c = world.close[t].dropna()
        return pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "adj_close": c, "volume": 1.0})

    monkeypatch.setattr(eodhd, "history", history)
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: pd.Series(
        [1.0, 2.0], index=pd.to_datetime(["2008-01-02", "2008-01-03"]), name=sid))
    got = boards.industry_history(s, store, write=False, log_fn=lambda *_: None)
    assert set(got["prices"]) == {i.ticker for i in INDUSTRY_FUNDS} and store.instruments(industry=True).empty
    assert starts == {"1990-01-01"}                                # from inception (jobs.INDUSTRY_START)
    boards.industry_history(s, store, write=True, log_fn=lambda *_: None)
    meta = store.instruments(industry=True)
    assert set(meta.index) == {i.ticker for i in INDUSTRY_FUNDS} and store.instruments().empty
    assert meta.at["KRE", "stands_for"] == "Regional banks" and meta.at["KRE", "exchange"] == "US"
    assert store.macro_stored(["DFII10", "SAHMREALTIME", "DFEDTAR"]) == {"DFII10", "SAHMREALTIME", "DFEDTAR"}
    again = boards.industry_history(s, store, write=True, log_fn=lambda *_: None)
    assert all(v[2] == 0 for v in again["macro"].values())       # stored values are never changed


def test_macro_history_adds_only_rows_before_the_first_stored_value():
    """The planner (2026-12-02): DFEDTARU and DFEDTARL were stored only from FIRST_SIGHT_DAYS back. macro_history
    sends only FRED rows dated before each series' first stored value (never one on or after it, so a gap or a
    revised value later on is left alone); a dry run sends nothing; the log gives the count and the dates."""
    fred_rows = pd.Series([0.25, 0.25, 0.5, 0.5, 9.9, 4.5], index=pd.to_datetime(
        ["2008-12-16", "2008-12-17", "2015-12-17", "2024-11-29", "2024-12-02", "2026-12-01"]))
    stored = pd.Series([4.75, 4.5], index=pd.to_datetime(["2024-12-02", "2026-12-01"]))
    panel = type("P", (), {"macro_series": lambda self, sid: stored if sid == "DFEDTARU" else pd.Series(dtype=float)})()
    sent: list = []

    class Store:
        def insert_macro_if_absent(self, df):
            sent.append(df)
            return len(df)

    s = type("S", (), {"fred_key": "x"})()
    lines: list[str] = []
    got = boards.macro_history(s, Store(), ["DFEDTARU"], fetch=lambda sid: fred_rows, panel=panel,
                               log_fn=lines.append)
    assert got == {"DFEDTARU": 4} and sent == []
    assert lines == [("  DFEDTARU: FRED 6 values from 2008-12-16 to 2026-12-01; stored from 2024-12-02; 4 earlier rows "
                      "(2008-12-16 to 2024-11-29) to add"), "macro-history: dry run: nothing written"]
    assert boards.macro_history(s, Store(), ["DFEDTARU"], write=True, fetch=lambda sid: fred_rows, panel=panel,
                                log_fn=lambda *_: None) == {"DFEDTARU": 4}
    assert list(pd.to_datetime(sent[0]["date"]).dt.date.astype(str)) == [
        "2008-12-16", "2008-12-17", "2015-12-17", "2024-11-29"]
    assert set(sent[0]["series"]) == {"DFEDTARU"} and set(sent[0]["source"]) == {"fred"}
    with pytest.raises(ValueError, match="not a stored FRED series: DFEDTARX"):
        boards.macro_history(s, Store(), ["DFEDTARX"], fetch=lambda sid: fred_rows, panel=panel)


def test_older_target_range_rows_do_not_change_a_recent_pack(world):
    """The planner (2026-12-02): the pack reads DFEDTARU and DFEDTARL only in the conditions panel (the level on the
    day, its change over 63 and 252 sessions, the 2-year minus the target midpoint), all within the last year. So
    adding their history before the two years stored cannot change a pack for a day two years on."""
    from dataclasses import replace

    from mca.library_sample import sample_panel
    from mca.pipeline import run_day

    full = sample_panel()
    day = full.dates[-1]
    cut = full.dates[-2 * 252]
    short = full.macro.copy()
    short.loc[short.index < cut, ["DFEDTARU", "DFEDTARL"]] = float("nan")
    assert full.macro["DFEDTARU"].loc[:cut].notna().any()            # the full panel has the older rows
    a = run_day(full, day).data_pack()
    b = run_day(replace(full, macro=short), day).data_pack()
    assert pack_hash(a) == pack_hash(b)
    rows = [r for blk in a["conditions"]["blocks"] for r in blk["rows"]]
    assert {r["series"] for r in rows} >= {"DFEDTARU", "DFEDTARL", "DGS2-target_mid"}     # the pack reads them
    # The control: rows removed inside the last 252 sessions do change the pack (its 12-month change).
    near = full.macro.copy()
    near.loc[near.index < full.dates[-100], ["DFEDTARU", "DFEDTARL"]] = float("nan")
    assert pack_hash(run_day(replace(full, macro=near), day).data_pack()) != pack_hash(a)


def test_probe_industries_reads_one_bulk_file(monkeypatch):
    calls = []
    day = pd.Timestamp("2026-12-08")

    def bulk(key, d):
        calls.append(d)
        return pd.DataFrame({"date": [day, day - pd.Timedelta(days=1)], "close": [61.2, 10.0],
                             "volume": [1e6, 2e5]}, index=["KRE", "JETS"])

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    out = boards.probe_industries(type("S", (), {"eodhd_key": "x"})(), "2026-12-08", log_fn=lambda *_: None)
    assert len(calls) == 1 and len(out) == 16
    by = {r["ticker"]: r for r in out}
    assert by["KRE"]["row_dated_day"] and by["KRE"]["close"] == 61.2
    assert not by["JETS"]["row_dated_day"] and not by["HACK"]["row_dated_day"]


# ---------------------------------------------------------------- Postgres


def test_pg_store_round_trips_the_library_tables(pg_url):
    import psycopg

    s = PgStore(pg_url)
    assert s.has_library_tables()
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into briefs (date, data_pack, text_plain, pack_hash) values ('2026-12-08', '{}', '', 'h1')")
    row = {"date": "2026-12-08", "pack_hash": "h1", "version": "industries/1", "board": {"asof": "2026-12-08"}}
    assert s.save_board("industry_board", row) is True and s.save_board("industry_board", row) is False
    got = s.stored_board("industry_board", "2026-12-08")
    assert got["board"] == {"asof": "2026-12-08"} and got["computed_at"] is not None
    assert s.stored_board("library_board", "2026-12-08") is None
    fp = [{"series": "ICSA", "release_date": "2026-12-04", "period": "2026-11-29", "value": 221000.0,
           "vintage_date": "2026-12-04"}]
    assert s.save_first_prints(fp) == 1 and s.save_first_prints(fp) == 0
    assert s.stored_first_prints()["ICSA"]["value"].tolist() == [221000.0]
    e = library.load()
    tracker = next(x for x in e if x["kind"] == "tracker")
    vr = library.version_row(tracker, e, None) | {"engine_version": library.VERSION}
    assert s.save_library_version(vr) is True and s.save_library_version(vr) is False
    assert s.save_library_version(vr | {"version": 2}) is True
    assert s.supersede_library_version(tracker["id"], 1, 2) is True
    assert s.supersede_library_version(tracker["id"], 1, 2) is False
    assert s.stored_library_versions()[(tracker["id"], 1)]["superseded_by"] == 2
    s.close()


@pytest.mark.usefixtures("fake_sources")
def test_a_late_schedule_entry_on_a_day_saved_complete_leaves_its_pack_and_boards_untouched(tmp_path, world,
                                                                                             monkeypatch):
    """P3 (b), the reviewer, 2026-12-16: a later schedule entry for D, already saved complete with its boards, runs
    daily.yml's steps (run --skip-if-saved, retime --sessions 2 --today D, boards --today D). D's pack, pack_hash,
    both boards and the first prints are byte-equal afterwards, and nothing is fetched for D's closes."""
    s, store, day = _saved(tmp_path, monkeypatch, world)
    out = boards.run(s, store, day, log_fn=lambda *_: None)
    assert out["library_board"] is True and out["industry_board"] is True
    root, lib, d = store.root, store.root / "library", day.isoformat()

    def files():
        return sorted({*(root / "results").glob(f"{d}.*"), *lib.glob(f"*_board.{d}.json"), lib / "first_prints.json"})

    kept = files()
    assert {p.name for p in kept} >= {f"{d}.json", f"{d}.pack_hash", f"library_board.{d}.json",
                                      f"industry_board.{d}.json", "first_prints.json"}
    before = {p: p.read_bytes() for p in kept}
    h = store.stored_pack_hash(day)

    def refetched(*a, **k):
        raise AssertionError("a day saved complete was fetched again")

    monkeypatch.setattr(eodhd, "bulk_last_day", refetched)
    logs: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=logs.append, skip_if_saved=True, final=True) == 0
    assert logs == [f"{day}: already saved complete by an earlier run; nothing to do."]
    jobs.retime(s, store, day, sessions=2, log_fn=lambda *_: None)
    again = boards.run(s, store, day, log_fn=lambda *_: None)
    assert again["library_board"] is False and again["industry_board"] is False and again["first_prints"] == 0
    assert {p: p.read_bytes() for p in kept} == before
    assert store.stored_pack_hash(day) == h == pack_hash(store.load_pack(day))
    assert files() == kept


@pytest.mark.usefixtures("fake_sources")
def test_mca_rebase_write_leaves_every_saved_pack_board_and_first_print_untouched(tmp_path, world, monkeypatch):
    """mca rebase --write (the planner and the reviewer, 2026-12-16): a name's stored adjusted closes before an
    action move to the provider's present basis, and nothing else does: D's pack, pack_hash, both boards and the
    first prints are byte-equal afterwards and no file is added."""
    from types import SimpleNamespace

    from mca import rebase

    s, store, day = _saved(tmp_path, monkeypatch, world)
    boards.run(s, store, day, log_fn=lambda *_: None)
    root, lib, d = store.root, store.root / "library", day.isoformat()

    def files():
        return sorted({*(root / "results").glob("*"), *lib.glob("*")})

    kept = files()
    assert {p.name for p in kept} >= {f"{d}.json", f"{d}.pack_hash", f"library_board.{d}.json",
                                      f"industry_board.{d}.json", "first_prints.json"}
    before = {p: p.read_bytes() for p in kept}
    h = store.stored_pack_hash(day)
    meta = store.instruments()
    t = next(x for x in meta.index if jobs.exchange(x) == "US" and bool(meta.at[x, "in_universe"]))
    rows = store.price_rows([t], "1990-01-01", d).assign(date=lambda f: pd.to_datetime(f["date"])).sort_values("date")
    ref = rows["date"].iloc[-10].date()
    factor = (rows["date"].dt.date <= ref).map({True: 0.99, False: 1.0}).to_numpy()
    fresh = rows.set_index("date")[["open", "high", "low", "close", "adj_close", "volume"]].astype(float)
    fresh["adj_close"] = fresh["adj_close"] * factor
    monkeypatch.setattr(eodhd, "history", lambda *a, **k: fresh)
    monkeypatch.setattr(eodhd, "dividends", lambda *a, **k: pd.DataFrame(columns=["value"]))
    monkeypatch.setattr(eodhd, "splits", lambda *a, **k: pd.DataFrame(columns=["split"]))
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda key, day: pd.DataFrame(
        {"date": pd.Timestamp(ref), "close": fresh.at[pd.Timestamp(ref), "close"],
         "adj_close": fresh.at[pd.Timestamp(ref), "adj_close"]}, index=[t]))
    lines: list[str] = []
    assert rebase.run(SimpleNamespace(eodhd_key="k"), store, [t], ref, write=True, out=lines.append) == 0
    assert any(x.startswith("written: ") and x.endswith(" of 1 name in prices_daily; nothing else") for x in lines)
    after = store.price_rows([t], ref.isoformat(), ref.isoformat())
    assert float(after["adj_close"].iloc[0]) == pytest.approx(float(fresh.at[pd.Timestamp(ref), "adj_close"]))
    assert {p: p.read_bytes() for p in kept} == before
    assert store.stored_pack_hash(day) == h == pack_hash(store.load_pack(day))
    assert files() == kept
