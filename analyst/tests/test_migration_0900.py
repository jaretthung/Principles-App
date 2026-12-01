"""Migration 0900: revenue columns on calendar_events, additive and nullable, readable as the other columns are."""

import json

from test_migration_0700 import _invite

READER = "00000000-0000-0000-0000-000000000001"


def test_revenue_columns_are_nullable_additions_that_leave_stored_rows_alone(pg_url):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        cols = dict(c.execute("select column_name, is_nullable || ':' || data_type from information_schema.columns "
                              "where table_name = 'calendar_events' and column_name like 'revenue%'").fetchall())
        assert cols == {"revenue_actual": "YES:double precision", "revenue_expected": "YES:double precision"}
        c.execute("insert into calendar_events (event_key, name, date, source) values ('CPI', 'CPI', '2026-12-10', 'fred')")
        c.execute("insert into calendar_events (event_key, name, date, ticker, actual, expected, unit, source, "
                  "revenue_actual, revenue_expected) values ('EARNINGS:ADI', 'ADI', '2026-11-24', 'ADI', 2.1, 1.95, "
                  "'EPS', 'finnhub', 3.08e9, 3.0e9)")
        rows = c.execute("select event_key, revenue_actual, revenue_expected from calendar_events order by event_key").fetchall()
        assert rows == [("CPI", None, None), ("EARNINGS:ADI", 3.08e9, 3.0e9)]
        # A signed-in reader sees the new columns as it sees the rest of the table.
        _invite(c, READER)                                     # invited, from migration 1200 on
        c.execute("set role authenticated")
        c.execute("select set_config('request.jwt.claim.sub', %s, false)", (READER,))
        c.execute("select set_config('request.jwt.claims', %s, false)",
                  (json.dumps({"sub": READER, "role": "authenticated",
                               "is_anonymous": False}),))
        assert c.execute("select revenue_actual from calendar_events where ticker = 'ADI'").fetchone() == (3.08e9,)
