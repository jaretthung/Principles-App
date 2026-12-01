"""Migration 1100 on its own (before 1200): additive only. No policy or grant changes, so today's live page keeps
reading case studies with its current select (`ok:validator->ok`) as any signed-in account; validator_ok follows
the validator; the job's insert and a supersede still work."""

import json
import os
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
# web/lib/past-cases.ts CASE_STUDY_COLUMNS until the front end switches, as PostgREST runs it.
PAGE_SELECT = ("select ticker, day, research, sources, validator -> 'ok' as ok, research_version, researched_at, "
               "hindsight, superseded_at, superseded_reason from case_studies")
ACCESS = ("select (select json_agg(p order by p) from (select tablename || '.' || policyname || ':' || "
          "coalesce(qual, '') || ':' || coalesce(with_check, '') as p from pg_policies) x), "
          "(select json_agg(g order by g) from (select table_name || '.' || column_name || ':' || grantee || ':' || "
          "privilege_type as g from information_schema.column_privileges "
          "where grantee in ('anon', 'authenticated')) y)")


@pytest.fixture()
def conn():
    import psycopg

    base = os.environ.get("MCA_TEST_DATABASE_URL")
    if not base:
        pytest.skip("set MCA_TEST_DATABASE_URL to run the Postgres tests")
    name = f"mca_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"create database {name}")
    try:
        with psycopg.connect(psycopg.conninfo.make_conninfo(base, dbname=name), autocommit=True) as c:
            c.execute((Path(__file__).parent / "supabase_shim.sql").read_text())
            yield c
    finally:
        with psycopg.connect(base, autocommit=True) as c:
            c.execute(f"drop database if exists {name} with (force)")


def test_1100_alone_changes_no_access_and_the_live_page_select_still_reads(conn):
    from psycopg.errors import CheckViolation

    c = conn
    i = next(i for i, m in enumerate(MIGRATIONS) if m.name.startswith("20261201001100_"))
    for m in MIGRATIONS[:i]:
        c.execute(m.read_text())
    before = c.execute(ACCESS).fetchone()
    c.execute(MIGRATIONS[i].read_text())
    after = c.execute(ACCESS).fetchone()
    # case_studies gains a column, so its column grants list it; nothing else moves.
    added = sorted(set(after[1]) - set(before[1]))
    assert after[0] == before[0] and set(before[1]) <= set(after[1])
    assert added and all(g.startswith("case_studies.validator_ok:") for g in added), added

    # The job's insert (store.save_case's explicit column list), then any signed-in account reads it as today.
    c.execute("insert into instruments (ticker, asset_class) values ('TXN', 'stock')")
    c.execute("insert into case_studies (ticker, day, research, sources, model, usage, cost_usd, validator, "
              "research_version, researched_at) values ('TXN', '2018-01-24', '{}', '[]', 'm', '{}', 0.1, "
              "'{\"ok\": true, \"errors\": []}', 'case/1', now())")
    assert c.execute("select validator_ok from case_studies").fetchone() == (True,)
    c.execute("set role authenticated")
    c.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uuid.uuid4()),))
    c.execute("select set_config('request.jwt.claims', %s, false)",
              (json.dumps({"role": "authenticated", "is_anonymous": False}),))
    row = c.execute(PAGE_SELECT).fetchone()
    assert row[0] == "TXN" and row[4] is True
    c.execute("reset role")

    # A supersede still goes through (validator_ok is null in NEW in the BEFORE trigger); a changed validator does not.
    with pytest.raises(CheckViolation):
        c.execute("update case_studies set superseded_at = now(), superseded_reason = 'r', "
                  "validator = '{\"ok\": false}'")
    c.execute("update case_studies set superseded_at = now(), superseded_reason = 'the source was about 2019'")
    assert c.execute("select superseded_reason, validator_ok from case_studies").fetchone() == (
        "the source was about 2019", True)
