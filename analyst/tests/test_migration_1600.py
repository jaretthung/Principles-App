"""Migration 1600 (morning_briefs, morning_usage): an edition's columns can never disagree with its render; readers
see ok editions only, never the draft, and no browser reads or writes morning_usage; one paid edition per date is
held by the database, a race included; a usage row is written once."""

import json
import threading
import uuid
from pathlib import Path

import pytest
from test_demo_access import _as

EDITIONS = json.loads((Path(__file__).resolve().parents[2] / "web" / "fixtures" / "morning-briefs.json").read_text())[
    "editions"]


def _cols(e: dict, **over) -> dict:
    return {"date": e["date"], "status": e["status"], "written_by": e["written_by"],
            "reason": (e.get("fallback") or {}).get("reason"), "version": e["version"],
            "basis_date": e["markets"]["basis_date"], "render": json.dumps(e), **over}


def _save(c, e: dict, **over) -> None:
    cols = _cols(e, **over)
    c.execute(f"insert into morning_briefs ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})",
              list(cols.values()))


def _use(c, day, kind, cost=0.0, gen=0, reservation=None, second_paid=False):
    """One morning_usage row as the job writes it; its id."""
    entry = json.dumps({"at": f"{day}T05:10:00-05:00", "run": "morning", "written_by": kind, "cost_usd": cost})
    return c.execute("insert into morning_usage (date, kind, gen, second_paid, reservation, cost_usd, entry) "
                     "values (%s, %s, %s, %s, %s, %s, %s) returning id",
                     (day, kind, gen, second_paid, reservation, cost, entry)).fetchone()[0]


def test_an_edition_s_columns_mirror_its_render_and_a_withhold_sets_both(pg_url):
    import psycopg
    from psycopg.errors import CheckViolation

    model, code, holiday = EDITIONS
    assert model["written_by"] == "model" and code["fallback"]["reason"] and holiday["trading_day"] is False
    with psycopg.connect(pg_url, autocommit=True) as c:
        for e in EDITIONS:
            _save(c, e)
        assert c.execute("select count(*) from morning_briefs").fetchone() == (3,)
        day = model["date"]
        refused = [
            "update morning_briefs set status = 'withheld' where date = %s",                       # column only
            "update morning_briefs set render = jsonb_set(render, '{status}', '\"withheld\"') where date = %s",
            "update morning_briefs set written_by = 'code', reason = 'guard' where date = %s",      # render says model
            "update morning_briefs set reason = 'guard' where date = %s",                          # model with reason
            "update morning_briefs set basis_date = basis_date - 1 where date = %s",
            "update morning_briefs set render = jsonb_set(render, '{date}', '\"2024-12-05\"') where date = %s",
            ("update morning_briefs set status = 'shown', "
             "render = jsonb_set(render, '{status}', '\"shown\"') where date = %s"),
        ]
        for sql in refused:
            with pytest.raises(CheckViolation):
                c.execute(sql, (day,))
        with pytest.raises(CheckViolation):                     # a code edition's reason is its fallback's
            c.execute("update morning_briefs set reason = 'guard' where date = %s", (code["date"],))
        with pytest.raises(CheckViolation):                     # the basis is a close before the edition
            _save(c, {**model, "date": "2024-12-10", "markets": {**model["markets"], "basis_date": "2024-12-10"}})
        with pytest.raises(CheckViolation):
            _save(c, {**model, "date": "2024-12-11", "version": "morning-render/2"})
        with pytest.raises(CheckViolation):
            _save(c, {**model, "date": "2024-12-12"}, basis_pack_hash="sha256:short")
        # A render missing a mirrored key fails its check rather than passing it as null (the reviewer's G1): on
        # update, on insert, and with a one-field withhold riding on a render that lost its status.
        for path in (["status"], ["written_by"], ["version"], ["date"], ["markets", "basis_date"]):
            with pytest.raises(CheckViolation):
                c.execute("update morning_briefs set render = render #- %s where date = %s", (path, day))
            bare = {**json.loads(json.dumps(holiday)), "date": "2024-12-13"}   # a fresh date, all else as stored
            node = bare
            for k in path[:-1]:
                node = node[k]
            del node[path[-1]]
            with pytest.raises(CheckViolation):
                _save(c, holiday, date="2024-12-13", render=json.dumps(bare))
        _save(c, holiday, date="2024-12-13", render=json.dumps({**holiday, "date": "2024-12-13"}))   # the control
        with pytest.raises(CheckViolation):
            c.execute("update morning_briefs set status = 'withheld', render = render - 'status' where date = %s",
                      (day,))
        c.execute("update morning_briefs set status = 'withheld', "
                  "render = jsonb_set(render, '{status}', '\"withheld\"') where date = %s", (day,))
        assert c.execute("select status, render ->> 'status' from morning_briefs where date = %s",
                         (day,)).fetchone() == ("withheld", "withheld")


@pytest.fixture()
def accounts(pg_url):
    """The three signed-in accounts of test_demo_access (owner, invited viewer, uninvited), three editions, one
    withheld, and two usage rows."""
    import psycopg

    a = {k: str(uuid.uuid4()) for k in ("owner", "viewer", "other")}
    c = psycopg.connect(pg_url, autocommit=True)
    c.execute("insert into app_owner (user_id) values (%s)", (a["owner"],))
    c.execute("insert into app_viewers (email, note) values ('viewer@school.example', 'test')")
    for uid, email in ((a["owner"], "owner@home.example"), (a["viewer"], "viewer@school.example"),
                       (a["other"], "other@school.example")):
        c.execute("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now())", (uid, email))
    for e in EDITIONS:
        _save(c, e, draft=json.dumps({"stories": []}))
    withheld = EDITIONS[1]["date"]
    c.execute("update morning_briefs set status = 'withheld', "
              "render = jsonb_set(render, '{status}', '\"withheld\"') where date = %s", (withheld,))
    rid = _use(c, EDITIONS[0]["date"], "reserved", 1.38)
    _use(c, EDITIONS[0]["date"], "settled", 0.41, reservation=rid)
    yield c, a, withheld
    c.close()


def test_readers_see_ok_editions_only_and_never_the_draft_or_the_usage(accounts):
    from psycopg.errors import InsufficientPrivilege

    c, a, withheld = accounts
    ok = sorted(e["date"] for e in EDITIONS if e["date"] != withheld)
    for who in ("owner", "viewer"):
        _as(c, a[who])
        got = sorted(str(r[0]) for r in c.execute("select date from morning_briefs").fetchall())
        assert got == ok, who
        assert c.execute("select count(*) from morning_briefs where date = %s", (withheld,)).fetchone() == (0,)
        assert all(r[0] == "ok" and r[1]["status"] == "ok"
                   for r in c.execute("select status, render from morning_briefs").fetchall())
    _as(c, a["other"])
    assert c.execute("select count(date) from morning_briefs").fetchone() == (0,)
    browser = [(lambda w=w: _as(c, a[w])) for w in ("owner", "viewer", "other")]

    def as_anon():
        c.execute("reset role")
        c.execute("set role anon")

    for become in [*browser, as_anon]:
        for sql in ("select draft from morning_briefs", "select basis_pack_hash from morning_briefs",
                    "select written_by from morning_briefs", "select count(*) from morning_usage",
                    "select cost_usd from morning_usage",
                    "insert into morning_briefs (date) values ('2024-12-20')",
                    "update morning_briefs set status = 'ok'", "delete from morning_briefs",
                    "insert into morning_usage (date, kind, cost_usd, entry) values ('2024-12-20', 'code', 0, '{}')"):
            become()
            with pytest.raises(InsufficientPrivilege):
                c.execute(sql)
    as_anon()
    with pytest.raises(InsufficientPrivilege):
        c.execute("select date from morning_briefs")
    c.execute("reset role")
    grants = c.execute("select grantee, privilege_type from information_schema.role_table_grants "
                       "where table_name in ('morning_briefs', 'morning_usage') "
                       "and grantee in ('anon', 'authenticated')").fetchall()
    assert grants == []           # no table-level grant; readers hold three named columns of morning_briefs
    cols = c.execute("select column_name from information_schema.column_privileges where table_name = "
                     "'morning_briefs' and grantee = 'authenticated' and privilege_type = 'SELECT' "
                     "order by column_name").fetchall()
    assert [r[0] for r in cols] == ["date", "render", "status"]


def test_one_paid_edition_per_date_is_held_by_the_database(pg_url):
    import psycopg
    from psycopg.errors import CheckViolation, UniqueViolation

    day, other = "2024-12-04", "2024-12-05"
    with psycopg.connect(pg_url, autocommit=True) as c:
        r0 = _use(c, day, "reserved", 1.38)
        with pytest.raises(UniqueViolation):                    # the date is held
            _use(c, day, "reserved", 1.38)
        with pytest.raises(CheckViolation):                     # and not by skipping ahead a try
            _use(c, day, "reserved", 1.38, gen=1)
        for kw in ({"gen": 1}, {"day": other}):                 # a close names its own reservation's date and gen
            with pytest.raises(CheckViolation):
                _use(c, kw.get("day", day), "released", 0.0, gen=kw.get("gen", 0), reservation=r0)
        with pytest.raises(CheckViolation):                     # a release spent nothing
            _use(c, day, "released", 0.2, reservation=r0)
        with pytest.raises(CheckViolation):                     # a close names a reservation
            _use(c, day, "settled", 0.2)
        free = _use(c, day, "code")
        with pytest.raises(CheckViolation):                     # ... a reserved one
            _use(c, day, "settled", 0.2, reservation=free)
        _use(c, day, "released", 0.0, reservation=r0)           # spent nothing: one more try
        with pytest.raises(UniqueViolation):                    # each reservation closes once
            _use(c, day, "settled", 0.0, reservation=r0)
        r1 = _use(c, day, "reserved", 1.38, gen=1)
        for gen in (1, 2):                                      # a run that paid holds the date for good
            with pytest.raises((UniqueViolation, CheckViolation)):
                _use(c, day, "reserved", 1.38, gen=gen)
        _use(c, day, "settled", 0.97, gen=1, reservation=r1)
        with pytest.raises(UniqueViolation):
            _use(c, day, "reserved", 1.38, gen=1)
        s = _use(c, day, "reserved", 1.38, second_paid=True)    # only the explicit by-hand input passes
        _use(c, day, "released", 0.0, reservation=s)            # and its release frees nothing for the lock
        with pytest.raises(CheckViolation):
            _use(c, day, "reserved", 1.38, gen=2)
        _use(c, other, "reserved", 1.2)                         # another date is its own
        for kw in ({"cost": 0.1}, {"second_paid": True}, {"gen": 1}):
            with pytest.raises(CheckViolation):                 # a code run costs nothing and holds nothing
                _use(c, day, "code", kw.get("cost", 0.0), gen=kw.get("gen", 0),
                     second_paid=kw.get("second_paid", False))
        n = c.execute("select count(*) from morning_usage").fetchone()
        for sql in ("update morning_usage set cost_usd = 0", "delete from morning_usage", "truncate morning_usage"):
            with pytest.raises(CheckViolation):
                c.execute(sql)
        assert c.execute("select count(*) from morning_usage").fetchone() == n == (8,)
        paid = c.execute("select sum(cost_usd) from morning_usage where date = %s and kind = 'settled'",
                         (day,)).fetchone()[0]
        assert float(paid) == 0.97


def test_two_runs_racing_for_one_date_cannot_both_reserve(pg_url):
    """Two connections reach the reservation insert together; exactly one holds the date (the reviewer's O1)."""
    import psycopg
    from psycopg.errors import UniqueViolation

    gate, out = threading.Barrier(2), []

    def run():
        with psycopg.connect(pg_url) as c:          # a transaction, as the job's reservation is its own
            gate.wait()
            try:
                _use(c, "2024-12-04", "reserved", 1.38)
                # The winner waits here for the other; the other is blocked inside its insert by the winner's
                # uncommitted row, so this times out, and the winner commits.
                gate.wait(timeout=3)
            except UniqueViolation:
                out.append("refused")
                c.rollback()
                return
            except threading.BrokenBarrierError:
                pass
            c.commit()
            out.append("reserved")

    threads = [threading.Thread(target=run) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert sorted(out) == ["refused", "reserved"]
    with psycopg.connect(pg_url, autocommit=True) as c:
        assert c.execute("select count(*) from morning_usage").fetchone() == (1,)
