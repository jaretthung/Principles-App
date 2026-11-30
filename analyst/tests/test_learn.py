"""mca learn (learn.py): the owner's market views and principles scored by the daily job, on a local Postgres
with every migration applied (0500 included). Never the live database."""

import json
import uuid
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca import clock, learn
from mca.stats import history_test
from mca.stats.analogs import trigger_dates

NY = "America/New_York"


@pytest.fixture(scope="module")
def nyse(panel):
    """The synthetic panel on NYSE sessions only (it is generated on business days), through 2025-06-30."""
    keep = np.array([clock.is_trading_day(d) for d in panel.dates])
    return replace(panel, close=panel.close[keep], volume=panel.volume[keep] if not panel.volume.empty else panel.volume,
                   macro=panel.macro.reindex(panel.dates[keep]) if not panel.macro.empty else panel.macro)


@pytest.fixture
def db(pg_url):
    import psycopg

    conn = psycopg.connect(pg_url, autocommit=False)
    yield conn
    conn.close()


def _owner(conn, uid=None):
    uid = uid or str(uuid.uuid4())
    conn.execute("insert into app_owner (user_id) values (%s)", (uid,))
    conn.commit()
    return uid


def _view(conn, uid, created, instrument, direction, horizon, benchmark=None):
    vid = conn.execute("insert into market_views (user_id, created_at, instrument, benchmark, direction, horizon, "
                       "reason) values (%s, %s, %s, %s, %s, %s, 'test') returning id",
                       (uid, pd.Timestamp(created, tz=NY), instrument, benchmark, direction, horizon)).fetchone()[0]
    conn.commit()
    return vid


def _ret(p, t, a, b):
    return (p.close[t][pd.Timestamp(b)] / p.close[t][pd.Timestamp(a)] - 1) * 100


def test_nothing_is_scored_without_the_migration_or_an_owner(db, nyse):
    before = db.execute("select count(*) from market_views").fetchone()[0]
    _view(db, str(uuid.uuid4()), "2025-06-02 10:00", "SPY", "up", 5)
    out = learn.run(db, nyse, [])
    assert out == {"action": "none", "note": learn.owner(db)[1]} and "app_owner is empty" in out["note"]
    assert db.execute("select count(*) from market_views where start_date is not null").fetchone()[0] == before
    db.rollback()
    db.execute("drop table market_views, app_owner cascade")
    db.commit()
    assert "not applied" in learn.run(db, nyse, [])["note"]


def test_views_are_dated_then_scored_once_from_close_to_close(db, nyse):
    p = nyse.asof("2025-06-30")
    me = _owner(db)
    up = _view(db, me, "2025-06-02 10:00", "SPY", "up", 5)                    # before the close: starts 06-02
    rel = _view(db, me, "2025-06-10 16:00", "SOXX", "under", 1, "SPY")         # at the close: starts 06-11
    nope = _view(db, me, "2025-06-10 12:00", "NOPE", "down", 1)                 # not a stored instrument
    later = _view(db, me, "2025-06-20 12:00", "SPY", "down", 20)               # closes after the panel ends
    theirs = _view(db, str(uuid.uuid4()), "2025-06-02 10:00", "SPY", "up", 5)

    dry = learn.run(db, p, [], now="2025-06-30T23:00:00Z", write=False)
    assert dry["action"] == "dry_run" and dry["views"]["dated"] == 4
    assert db.execute("select count(*) from market_views where start_date is not null").fetchone()[0] == 0

    out = learn.run(db, p, [], now="2025-06-30T23:00:00Z")
    assert out["views"] == {"dated": 4, "scored": 2, "void": 1, "waiting": 0}
    rows = {r[0]: r[1:] for r in db.execute(
        "select id, start_date::text, closes_at::text, move, hit, outcome from market_views").fetchall()}
    assert rows[up][:2] == ("2025-06-02", "2025-06-09")
    assert rows[up][2] == pytest.approx(_ret(p, "SPY", "2025-06-02", "2025-06-09"))
    assert rows[up][3] == (rows[up][2] > 0)
    assert rows[rel][:2] == ("2025-06-11", "2025-06-12")
    m = _ret(p, "SOXX", "2025-06-11", "2025-06-12") - _ret(p, "SPY", "2025-06-11", "2025-06-12")
    assert rows[rel][2] == pytest.approx(m) and rows[rel][3] == (m < 0)
    assert rows[rel][4]["benchmark"]["ticker"] == "SPY"
    assert rows[nope][2:4] == (None, None) and "no price history for NOPE" in rows[nope][4]["void"]
    assert rows[later][1] == str(clock.sessions_after("2025-06-20", 20)) and rows[later][2] is None
    assert rows[theirs][:2] == (None, None)                                      # not the owner's: untouched
    # A second run has nothing left to do (the triggers would refuse a rewrite).
    assert learn.run(db, p, [], now="2025-07-01T23:00:00Z")["views"] == {"dated": 0, "scored": 0, "void": 0,
                                                                          "waiting": 0}


def test_a_missing_close_waits_then_voids(db, nyse):
    me = _owner(db)
    vid = _view(db, me, "2025-06-02 10:00", "QQQ", "up", 1)                    # closes 06-03
    close = nyse.close.copy()
    close.loc[pd.Timestamp("2025-06-03"), "QQQ"] = np.nan
    gap = replace(nyse, close=close)
    assert learn.run(db, gap.asof("2025-06-06"), [])["views"]["waiting"] == 1
    assert learn.run(db, gap.asof("2025-06-10"), [])["views"]["void"] == 1     # 5 sessions after 06-03
    move, outcome = db.execute("select move, outcome from market_views where id = %s", (vid,)).fetchone()
    assert move is None and outcome == {"missing": "no close for QQQ on 2025-06-03"}


SPEC = {"conditions": [{"series": "z:SPY", "op": "<=", "value": -2}], "target": "SPY", "horizon": 5,
        "expect": "up"}


def _principle(conn, uid, created, spec=SPEC, status="draft", supersedes=None):
    pid = conn.execute("insert into principles (user_id, created_at, statement, test_spec, status, supersedes_id) "
                       "values (%s, %s, 'test', %s, %s, %s) returning id",
                       (uid, pd.Timestamp(created, tz=NY), json.dumps(spec), status, supersedes)).fetchone()[0]
    conn.commit()
    return pid


def test_the_history_score_is_taken_once_as_of_the_last_close_before_writing(db, nyse):
    p = nyse.asof("2025-06-30")
    me = _owner(db)
    evening = _principle(db, me, "2024-06-04 18:00")       # after that day's close: as of 2024-06-04
    morning = _principle(db, me, "2024-06-05 09:00")       # before 06-05's close: as of 2024-06-04 too
    bad = _principle(db, me, "2024-06-04 18:00", {**SPEC, "target": "NOPE"})
    future = _principle(db, me, "2025-07-03 18:00")        # the panel has not reached it
    out = learn.run(db, p, [], now="2025-06-30T23:00:00Z")
    assert out["in_sample"] == {"scored": 2, "refused": 1, "waiting": 1}
    want = history_test.run(nyse, SPEC, "2024-06-04")
    got = dict(db.execute("select id, in_sample from principles").fetchall())
    for pid in (evening, morning):
        assert got[pid]["asof"] == "2024-06-04" and got[pid]["n"] == want["n"] and got[pid]["hits"] == want["hits"]
    assert "NOPE" in got[bad]["error"] and got[future] is None
    assert learn.run(db, p, [])["in_sample"] == {"scored": 0, "refused": 0, "waiting": 1}


def test_forward_triggers_start_after_writing_and_are_scored_when_due(db, nyse):
    p = nyse.asof("2025-06-30")
    me = _owner(db)
    pid = _principle(db, me, "2023-01-03 18:00")
    retired = _principle(db, me, "2023-01-03 18:00", status="retired")
    old = _principle(db, me, "2023-01-03 18:00")
    _principle(db, me, "2023-01-03 18:00", supersedes=old)          # old is revised: no new triggers for it
    out = learn.run(db, p, [], now="2025-06-30T23:00:00Z")

    days = history_test.condition_days(p, SPEC)
    after = days[days > pd.Timestamp("2023-01-03")]
    want = [d.date() for d in trigger_dates(pd.Series(True, index=after).reindex(p.dates, fill_value=False), 5)]
    rows = db.execute("select principle_id, trigger_date, due_date, outcome_value, hit, status from predictions "
                      "order by trigger_date").fetchall()
    mine = [r for r in rows if r[0] == pid]
    assert [r[1] for r in mine] == want and len(want) >= 2
    assert {r[0] for r in rows} <= {pid, old + 1}                    # nothing for the retired or revised one
    assert retired not in {r[0] for r in rows}
    for _, trig, due, value, hit, status in mine:
        assert due == clock.sessions_after(trig, 5)
        if due <= p.last_date().date():
            assert status == "scored" and value == pytest.approx(_ret(p, "SPY", trig, due)) and hit == (value > 0)
        else:
            assert status == "open" and value is None
    assert out["predictions"]["added"] == len(rows)
    again = learn.run(db, p, [])["predictions"]
    assert again["added"] == 0 and again["scored"] == 0


def test_new_triggers_keep_their_distance_from_existing_ones(nyse):
    p = nyse.asof("2025-06-30")
    d = p.dates[-30:]
    days = pd.DatetimeIndex([d[0], d[2], d[6], d[8], d[20]])
    existing = {d[7].date()}
    # d[0] kept; d[2] too close to d[0]; d[6] and d[8] too close to the existing d[7]; d[20] kept
    assert learn._new_triggers(p, days, d[0].date(), existing, 5) == [d[0].date(), d[20].date()]
    assert learn._new_triggers(p, days, d[10].date(), set(), 5) == [d[20].date()]


def test_the_command_says_why_it_scores_nothing_and_exits_0(pg_url, monkeypatch, capsys, tmp_path):
    from mca import cli

    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    assert cli.main(["learn"]) == 0 and "no database" in capsys.readouterr().out
    monkeypatch.setenv("DATABASE_URL", pg_url)
    assert cli.main(["learn", "--reports", str(tmp_path)]) == 0 and "app_owner is empty" in capsys.readouterr().out
