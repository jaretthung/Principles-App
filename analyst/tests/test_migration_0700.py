"""Migration 0700: case studies are hindsight-only and job-written; episodes and analogies reach a reader only
once shown, in order, and any rewrite sends them back to draft; a claim cites only a shown analogy."""

import json
import os
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
COVERAGE = json.dumps({"names": 14, "gone": 5, "note": "Lucent, Nortel, WorldCom, Global Crossing, JDSU"})


def _invite(c, sub):
    """From migration 1200 on, a signed-in account reads the shared tables only once invited."""
    if c.execute("select to_regclass('public.app_viewers')").fetchone()[0]:
        email = f"{sub}@school.example"
        c.execute("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now())", (sub, email))
        c.execute("insert into app_viewers (email) values (%s)", (email,))


def _session(c):
    from psycopg.errors import CheckViolation, InsufficientPrivilege

    def as_user(sub, anonymous=False):
        c.execute("reset role")
        c.execute("set role authenticated")
        c.execute("select set_config('request.jwt.claims', %s, false)",
                  (json.dumps({"sub": sub, "role": "authenticated", "is_anonymous": anonymous}),))
        c.execute("select set_config('request.jwt.claim.sub', %s, false)", (sub,))

    def as_job():
        c.execute("reset role")

    def refused(sql, args=(), err=InsufficientPrivilege):
        with pytest.raises(err):
            c.execute(sql, args)

    def count(table):
        return c.execute(f"select count(*) from {table}").fetchone()[0]

    return as_user, as_job, refused, count, CheckViolation


def test_case_studies_are_hindsight_rows_the_job_writes_and_signed_in_users_read(pg_url):
    import psycopg

    me = str(uuid.uuid4())
    with psycopg.connect(pg_url, autocommit=True) as c:
        _invite(c, me)
        as_user, _, refused, count, CheckViolation = _session(c)
        c.execute("insert into instruments (ticker, asset_class) values ('TXN', 'stock')")
        row = ("insert into case_studies (ticker, day, research, model, cost_usd, validator, research_version{}) "
               "values ('TXN', '2018-01-24', '{{}}', 'm', 0.12, '{{}}', 'case/1'{})")
        c.execute(row.format("", ""))
        assert c.execute("select hindsight from case_studies").fetchone()[0] is True
        refused(row.format(", hindsight", ", false").replace("2018-01-24", "2018-01-25"), err=CheckViolation)
        refused("insert into case_studies (ticker, day, research, model, cost_usd, validator, research_version) "
                "values ('ZZZ', '2018-01-24', '{}', 'm', 0.1, '{}', 'case/1')", err=psycopg.errors.ForeignKeyViolation)
        refused("delete from case_studies", err=CheckViolation)              # paid for once, kept
        as_user(me)
        assert count("case_studies") == 1
        refused(row.format("", "").replace("2018-01-24", "2019-01-24"))
        refused("update case_studies set cost_usd = 0")
        refused("delete from case_studies")
        as_user(me, anonymous=True)
        assert count("case_studies") == 0
        c.execute("reset role")
        c.execute("set role anon")
        refused("select count(*) from case_studies")


def test_episodes_and_analogies_reach_a_reader_only_once_shown_and_a_rewrite_goes_back_to_draft(pg_url):
    import psycopg

    me = str(uuid.uuid4())
    with psycopg.connect(pg_url, autocommit=True) as c:
        _invite(c, me)
        as_user, as_job, refused, count, CheckViolation = _session(c)
        # Born a draft, whatever the insert says.
        eid = c.execute("insert into episodes (slug, title, start_date, status, reviewed_at) "
                        "values ('fiber-1996', 'Fiber build-out', '1996-01-02', 'shown', now()) returning id").fetchone()[0]
        assert c.execute("select status, reviewed_at from episodes").fetchone() == ("draft", None)
        # One step at a time; past draft it needs coverage and a validator.
        refused("update episodes set status = 'shown'", err=CheckViolation)
        refused("update episodes set status = 'reviewed'", err=CheckViolation)           # no coverage, no validator
        c.execute("update episodes set coverage = '{\"names\": 14}', validator = '{\"ok\": true}'")
        refused("update episodes set status = 'reviewed'", err=CheckViolation)           # coverage lacks "gone"
        c.execute("update episodes set coverage = %s", (COVERAGE,))
        refused("update episodes set status = 'shown', reviewed_at = now()", err=CheckViolation)   # skips review
        c.execute("update episodes set status = 'reviewed', aftermath = 'x'")      # an edit with it: stays a draft
        assert c.execute("select status from episodes").fetchone()[0] == "draft"
        refused("insert into episodes (slug, title, start_date, coverage) values ('b', 'B', '2000-01-03', '[]')",
                err=CheckViolation)
        c.execute("update episodes set status = 'reviewed'")
        assert c.execute("select reviewed_at is not null from episodes").fetchone()[0]
        # Analogies: at least three breaks and two anchors.
        ins = ("insert into analogies (slug, theme, episode_id, matches, breaks, anchors) "
               "values (%s, 'ai_buildout', %s, '[1, 2, 3]', %s, '[\"a\", \"b\"]') returning id")
        refused(ins, ("ai-vs-fiber", eid, "[1, 2]"), err=CheckViolation)
        aid = c.execute(ins, ("ai-vs-fiber", eid, "[1, 2, 3]")).fetchone()[0]
        c.execute("update analogies set validator = '{}'")
        c.execute("update analogies set status = 'reviewed'")
        c.execute("update analogies set status = 'shown'")
        as_user(me)
        assert (count("episodes"), count("analogies")) == (0, 0)    # a shown analogy of an unshown episode: hidden
        refused("update episodes set status = 'shown'")
        as_job()
        c.execute("update episodes set status = 'shown'")
        as_user(me)
        assert (count("episodes"), count("analogies")) == (1, 1)
        as_user(me, anonymous=True)
        assert (count("episodes"), count("analogies")) == (0, 0)
        # A rewrite of what it says sends it back to draft; so it leaves the page.
        as_job()
        c.execute("update episodes set aftermath = 'rewritten'")
        assert c.execute("select status, reviewed_at from episodes").fetchone() == ("draft", None)
        c.execute("update analogies set breaks = '[1, 2, 3, 4]'")
        assert c.execute("select status from analogies").fetchone()[0] == "draft"
        c.execute("update analogies set status = 'draft'")                  # back to draft: always allowed
        as_user(me)
        assert (count("episodes"), count("analogies")) == (0, 0)
        as_job()
        refused("delete from analogies", err=CheckViolation)
        refused("delete from episodes", err=CheckViolation)
        refused("delete from episodes where id = %s", (eid,), err=CheckViolation)
        assert aid


def test_a_claim_cites_only_a_shown_analogy_and_keeps_it(pg_url):
    import psycopg

    me = str(uuid.uuid4())
    with psycopg.connect(pg_url, autocommit=True) as c:
        as_user, as_job, refused, _, CheckViolation = _session(c)
        c.execute("insert into app_owner (user_id) values (%s)", (me,))
        eid = c.execute("insert into episodes (slug, title, start_date) values ('fiber-1996', 'Fiber', '1996-01-02') "
                        "returning id").fetchone()[0]
        aid = c.execute("insert into analogies (slug, theme, episode_id, matches, breaks, anchors) "
                        "values ('ai-vs-fiber', 'ai_buildout', %s, '[1]', '[1, 2, 3]', '[1, 2]') returning id",
                        (eid,)).fetchone()[0]
        as_user(me)
        refused("insert into principles (statement, analogy_id) values ('x', %s)", (aid,))    # a draft analogy
        as_job()
        c.execute("update episodes set coverage = %s, validator = '{}'", (COVERAGE,))
        c.execute("update analogies set validator = '{}'")
        for s in ("reviewed", "shown"):
            c.execute("update episodes set status = %s", (s,))
            c.execute("update analogies set status = %s", (s,))
        as_user(me)
        pid = c.execute("insert into principles (statement, analogy_id) values ('Capex runs ahead of demand', %s) "
                        "returning id", (aid,)).fetchone()[0]
        refused("update principles set analogy_id = null where id = %s", (pid,))
        as_job()
        refused("update principles set analogy_id = null where id = %s", (pid,), err=CheckViolation)
        assert c.execute("select analogy_id from principles where id = %s", (pid,)).fetchone()[0] == aid


def test_migration_0700_applies_over_episodes_written_before_it():
    """Any episode already stored becomes a draft: hidden until reviewed and shown."""
    import psycopg

    base = os.environ.get("MCA_TEST_DATABASE_URL")
    if not base:
        pytest.skip("set MCA_TEST_DATABASE_URL to run the Postgres tests")
    name = f"mca_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"create database {name}")
    url = psycopg.conninfo.make_conninfo(base, dbname=name)
    try:
        with psycopg.connect(url, autocommit=True) as c:
            c.execute((Path(__file__).parent / "supabase_shim.sql").read_text())
            i = next(i for i, m in enumerate(MIGRATIONS) if "case_studies_episodes_analogies" in m.name)
            for m in MIGRATIONS[:i]:
                c.execute(m.read_text())
            c.execute("insert into episodes (slug, title, start_date) values ('old', 'Old', '2013-05-22')")
            for m in MIGRATIONS[i:]:
                c.execute(m.read_text())
            assert c.execute("select slug, status from episodes").fetchall() == [("old", "draft")]
            c.execute("set role authenticated")
            assert c.execute("select count(*) from episodes").fetchone()[0] == 0
    finally:
        with psycopg.connect(base, autocommit=True) as c:
            c.execute(f"drop database {name} with (force)")
