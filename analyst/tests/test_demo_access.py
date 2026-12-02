"""Migration 1200 (invited viewers, over 1100's validator_ok), from three signed-in accounts: the owner, an invited
viewer and an uninvited account that signed up, plus the edge cases of the invite match.

my_access() says 'owner', 'reader' or 'none', and can_read() agrees with it. The owner and the viewer read every
shared table; the uninvited account reads none. Nobody's browser reads the writer's draft or usage, or a case
study's, episode's or analogy's model, usage, cost or full validator. Only the owner writes, and only their own rows; the viewer and the
uninvited account write nothing anywhere. The daily job (the table owner) is unaffected."""

import json
import uuid

import pandas as pd
import pytest

from mca import store as st
from mca.pipeline import run_day
from mca.report import render

SHARED = ["instruments", "prices_daily", "prices_intraday", "macro_series", "calendar_events", "daily_features",
          "anomalies", "hypotheses", "analog_sets", "sources", "briefs", "relationships", "event_reactions",
          "case_studies", "episodes", "analogies", "brief_retimes", "library_versions", "library_board",
          "industry_board", "release_first_prints", "fund_refetches"]
UNFILLED = ("hypotheses", "sources", "event_reactions", "episodes", "analogies",    # the job writes none here yet
            "library_versions", "library_board", "industry_board", "release_first_prints",
            "fund_refetches")
PER_USER = ["journal", "principles", "principle_versions", "principle_tests", "predictions", "agent_messages",
            "market_views"]


@pytest.fixture()
def db(pg_url, panel, plants):
    """A database the daily job has filled (as the table owner), with the owner set and a case study stored."""
    import psycopg
    from test_store import _fill

    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    s.upsert_intraday("SPY", pd.DataFrame({"open": [1.0], "high": [1.0], "low": [1.0], "close": [1.0], "volume": [1.0]},
                                          index=pd.DatetimeIndex([pd.Timestamp("2026-01-02 14:30", tz="UTC")])))
    r = run_day(s.load_panel(), plants.chip_crash, with_relationships=True)
    s.save_day(r, render(r))
    assert s.save_retime({"date": str(plants.chip_crash.date()), "card_id": "c1", "ticker": "SPY", "outcome": "retimed",
                          "timing": {"status": "ok"}, "cause_fit": None, "bars": 78, "retime_version": "retime/1",
                          "pack_hash": s.stored_pack_hash(plants.chip_crash)})
    a = {k: str(uuid.uuid4()) for k in ("owner", "viewer", "other", "unconfirmed", "spoof")}
    c = psycopg.connect(pg_url, autocommit=True)
    c.execute("insert into app_owner (user_id) values (%s)", (a["owner"],))
    c.execute("insert into app_viewers (email, note) values ('viewer@school.example', 'test'), "
              "('unconfirmed@school.example', 'test')")
    users = [(a["owner"], "owner@home.example", True, None), (a["viewer"], " Viewer@School.Example", True, None),
             (a["other"], "other@school.example", True, None),
             (a["unconfirmed"], "unconfirmed@school.example", False, None),
             # The spoof's own address is not invited; its user-editable metadata names an invited one.
             (a["spoof"], "spoof@school.example", True, '{"email": "viewer@school.example"}')]
    for uid, email, confirmed, meta in users:
        c.execute("insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) "
                  "values (%s, %s, case when %s then now() end, %s)", (uid, email, confirmed, meta))
    owner = a["owner"]
    c.execute("insert into case_studies (ticker, day, research, sources, model, usage, cost_usd, validator, "
              "research_version) values ('NVDA', '2026-01-02', '{}', '[]', 'm', '{\"input_tokens\": 1}', 0.5, "
              "'{\"ok\": true, \"errors\": []}', 'r1')")
    c.execute("insert into journal (user_id, date, text) values (%s, '2026-01-02', 'owner note')", (owner,))
    c.execute("insert into agent_messages (user_id, conversation_id, role, content) values (%s, %s, 'user', '{}')",
              (owner, str(uuid.uuid4())))
    yield c, a
    c.close()


def _as(c, sub, anonymous=False, email=None):
    c.execute("reset role")
    c.execute("set role authenticated")
    c.execute("select set_config('request.jwt.claim.sub', %s, false)", (sub or "",))
    claims = {"sub": sub, "role": "authenticated", "is_anonymous": anonymous} if sub else None
    if claims and email:                                 # what a token says about the email is never trusted
        claims |= {"email": email, "user_metadata": {"email": email}}
    c.execute("select set_config('request.jwt.claims', %s, false)", (json.dumps(claims) if claims else "",))


def _access(c) -> tuple[str, bool]:
    return c.execute("select public.my_access(), public.can_read()").fetchone()


def _count(c, table) -> int:
    col = {"briefs": "date", "case_studies": "ticker"}.get(table, "*")
    return c.execute(f"select count({col}) from {table}").fetchone()[0]


def test_the_daily_job_filled_every_shared_table_the_tests_read(db):
    c, _ = db
    c.execute("reset role")
    empty = [t for t in SHARED if t not in UNFILLED and _count(c, t) == 0]
    assert empty == []
    # Episodes and analogies need a reviewed, complete row to be shown at all: their policies are checked here.
    for t in ("episodes", "analogies"):
        qual = c.execute("select qual from pg_policies where tablename = %s and policyname = %s",
                         (t, f"{t}_read")).fetchone()[0]
        assert "can_read()" in qual and "'shown'" in qual, qual


def test_the_owner_and_the_viewer_read_every_shared_table_and_an_uninvited_account_none(db):
    c, a = db
    c.execute("reset role")
    full = {t: _count(c, t) for t in SHARED}
    for who in ("owner", "viewer"):
        _as(c, a[who])
        assert {t: _count(c, t) for t in SHARED} == full, who
    for who in ("other", "unconfirmed", "spoof"):
        _as(c, a[who], email="viewer@school.example")
        assert all(_count(c, t) == 0 for t in SHARED), who
    for sub in (a["owner"], a["viewer"], str(uuid.uuid4())):   # an anonymous sign-in reads nothing, whatever its id
        _as(c, sub, anonymous=True)
        assert all(_count(c, t) == 0 for t in SHARED)


def test_per_user_rows_stay_with_their_user(db):
    c, a = db
    _as(c, a["owner"])
    assert _count(c, "journal") == 1 and _count(c, "agent_messages") == 1
    for who in ("viewer", "other"):
        _as(c, a[who])
        assert all(_count(c, t) == 0 for t in PER_USER), who


def test_my_access_names_the_caller_and_can_read_agrees(db):
    import psycopg

    c, a = db
    expect = {"owner": ("owner", True), "viewer": ("reader", True), "other": ("none", False),
              "unconfirmed": ("none", False), "spoof": ("none", False)}
    for who, want in expect.items():
        _as(c, a[who])
        assert _access(c) == want, who
        _as(c, a[who], anonymous=True)
        assert _access(c) == ("none", False), who
    _as(c, str(uuid.uuid4()))                           # a token for no account
    assert _access(c) == ("none", False)
    _as(c, None)
    assert _access(c) == ("none", False)
    # The viewer is a reader only while invited.
    c.execute("reset role")
    c.execute("delete from app_viewers where email = 'viewer@school.example'")
    _as(c, a["viewer"])
    assert _access(c) == ("none", False) and _count(c, "briefs") == 0
    # anon cannot call either function; the browser reads neither app_viewers nor auth.users.
    for role, sql in (("anon", "select public.my_access()"), ("anon", "select public.can_read()"),
                      ("authenticated", "select * from app_viewers"), ("authenticated", "select * from auth.users"),
                      ("authenticated", "insert into app_viewers (email) values ('me@school.example')")):
        c.execute("reset role")
        c.execute(f"set role {role}")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute(sql)


def test_app_viewers_holds_lower_cased_addresses_only(db):
    import psycopg

    c, _ = db
    c.execute("reset role")
    for bad in ("Viewer2@school.example", " v@school.example", "no-at-sign"):
        with pytest.raises(psycopg.errors.CheckViolation):
            c.execute("insert into app_viewers (email) values (%s)", (bad,))


@pytest.mark.parametrize("who", ["owner", "viewer"])
def test_no_browser_reads_the_draft_usage_model_cost_or_full_validator(db, who):
    import psycopg

    c, a = db
    _as(c, a[who])
    assert c.execute("select date, status, pack_hash, data_pack is not null, rendered, validator is not null "
                     "from briefs").fetchone()[0] is not None
    assert c.execute("select ticker, day, research, sources, validator_ok, research_version, researched_at, "
                     "hindsight, superseded_at, superseded_reason from case_studies").fetchone()[4] is True
    hidden = ("model", "usage", "cost_usd", "validator")
    for t in ("episodes", "analogies"):     # the same for episodes and analogies (their policies show 'shown' rows)
        shown = [r[0] for r in c.execute("select attname from pg_attribute where attrelid = %s::regclass "
                                         "and attnum > 0 and not attisdropped order by attnum", (f"public.{t}",))]
        assert set(hidden) < set(shown)
        c.execute(f"select {', '.join(x for x in shown if x not in hidden)} from {t}")
        for col in (*hidden, "*"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                c.execute(f"select {col} from {t}")
    for sql in ("select draft from briefs", "select usage from briefs", "select * from briefs",
                "select model from case_studies", "select usage from case_studies", "select cost_usd from case_studies",
                "select validator from case_studies", "select validator -> 'ok' from case_studies"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute(sql)


@pytest.mark.parametrize("who", ["viewer", "other"])
def test_only_the_owner_writes(db, who):
    import psycopg

    c, a = db
    _as(c, a[who])
    refused = (psycopg.errors.InsufficientPrivilege, psycopg.errors.CheckViolation)
    attempts = [
        "insert into journal (date, text) values ('2026-01-03', 'spam')",
        "insert into agent_messages (conversation_id, role, content) values (gen_random_uuid(), 'user', '\"x\"')",
        ("insert into principles (statement, mechanism, conditions, prediction, test_spec, confidence, type) "
         "values ('s', 'm', 'c', 'p', '{}', 0.5, 'market')"),
        "insert into market_views (instrument, direction, horizon, reason) values ('SPY', 'up', 5, 'r')",
        "insert into principle_versions (principle_id, version, snapshot, reason) values (1, 1, '{}', 'r')",
        "insert into principle_tests (principle_id, asof, spec, result) values (1, '2026-01-02', '{}', '{}')",
        "insert into predictions (principle_id, trigger_date, due_date) values (1, '2026-01-02', '2026-01-03')",
        "insert into instruments (ticker, asset_class) values ('X', 'stock')", "update briefs set status = 'rejected'",
        "truncate journal",
    ]
    for sql in attempts:
        with pytest.raises(refused) as e:
            c.execute(sql)
        assert isinstance(e.value, psycopg.errors.InsufficientPrivilege) or "row-level security" in str(e.value), sql
    for sql in ("update journal set text = 'x'", "delete from journal", "delete from agent_messages"):
        c.execute(sql)
    # Updates and deletes the policies filter rather than refuse change nothing.
    c.execute("reset role")
    assert c.execute("select text from journal").fetchall() == [("owner note",)]


def test_the_owner_still_writes_their_own_journal_and_agent_messages(db):
    c, a = db
    _as(c, a["owner"])
    c.execute("insert into journal (date, text) values ('2026-01-03', 'second note')")
    c.execute("insert into agent_messages (conversation_id, role, content) values (gen_random_uuid(), 'user', '\"x\"')")
    c.execute("update journal set text = 'edited' where text = 'second note'")
    c.execute("delete from agent_messages where content = '\"x\"'")
    assert _count(c, "journal") == 2 and _count(c, "agent_messages") == 1
