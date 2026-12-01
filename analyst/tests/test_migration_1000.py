"""Migration 1000: a wrong case study can be marked superseded once, by the table owner, and nothing else about
it changes; it is still never deleted, and the refusal says what to do instead."""

import json

import pytest
from test_migration_0700 import _invite

from mca import casestudies as cs
from mca import store as st

READER = "00000000-0000-0000-0000-000000000001"


def _row(c, ticker="TXN", day="2018-01-24"):
    c.execute("insert into case_studies (ticker, day, research, model, cost_usd, validator, research_version) "
              "values (%s, %s, '{\"basis\": \"reported\"}', 'm', 0.12, '{\"ok\": true}', 'case/1')", (ticker, day))


def test_a_case_study_is_superseded_once_and_otherwise_stays_fixed(pg_url):
    import psycopg
    from psycopg.errors import CheckViolation, InsufficientPrivilege

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into instruments (ticker, asset_class) values ('TXN', 'stock')")
        _row(c)
        with pytest.raises(CheckViolation):                    # the two go together
            c.execute("update case_studies set superseded_at = now()")
        with pytest.raises(CheckViolation):                    # nothing else may change alongside
            c.execute("update case_studies set superseded_at = now(), superseded_reason = 'wrong quarter', "
                      "cost_usd = 0")
        with pytest.raises(CheckViolation):                    # nor the validator (validator_ok follows it)
            c.execute("update case_studies set superseded_at = now(), superseded_reason = 'wrong quarter', "
                      "validator = '{\"ok\": false}'")
        with pytest.raises(CheckViolation):                    # a blank reason is no reason
            c.execute("update case_studies set superseded_at = now(), superseded_reason = '  '")
        c.execute("update case_studies set superseded_at = now(), superseded_reason = 'the source was about 2019'")
        with pytest.raises(CheckViolation, match="marked superseded, once"):   # once
            c.execute("update case_studies set superseded_reason = 'again'")
        with pytest.raises(CheckViolation, match="mark it superseded"):        # the delete refusal says how
            c.execute("delete from case_studies")
        assert c.execute("select count(*), max(superseded_reason) from case_studies").fetchone() == (
            1, "the source was about 2019")
        # A signed-in reader cannot supersede (select only), and sees the column.
        _invite(c, READER)                                     # invited, from migration 1200 on
        c.execute("set role authenticated")
        c.execute("select set_config('request.jwt.claim.sub', %s, false)", (READER,))
        c.execute("select set_config('request.jwt.claims', %s, false)",
                  (json.dumps({"sub": READER, "role": "authenticated",
                               "is_anonymous": False}),))
        assert c.execute("select superseded_at is not null from case_studies").fetchone() == (True,)
        with pytest.raises(InsufficientPrivilege):
            c.execute("update case_studies set superseded_reason = 'x'")


def test_a_superseded_case_is_shown_as_withdrawn_and_never_sent_again(pg_url):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into instruments (ticker, asset_class) values ('TXN', 'stock')")
        _row(c)
        c.execute("update case_studies set superseded_at = now(), superseded_reason = 'wrong report'")
    s = st.PgStore(pg_url)
    try:
        research = s.case_research()
        assert research[("TXN", "2018-01-24")]["superseded_at"]
        cards = [{"past_cases": {"items": [{"ticker": "TXN", "date": "2018-01-24", "cause": None,
                                            "cause_status": cs.NOT_RESEARCHED}]}}]
        cs.attach_research(cards, research)
        item = cards[0]["past_cases"]["items"][0]
        assert item["cause"] is None and item["cause_status"] == cs.WITHDRAWN     # though its checks passed
        assert ("TXN", "2018-01-24") in s.cases_done()                          # its key stays taken
    finally:
        s.close()
