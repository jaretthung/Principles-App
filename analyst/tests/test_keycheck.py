"""`mca check` with every provider faked: right verdicts, and no key ever printed."""

import pandas as pd
import requests

from mca import keycheck
from mca.config import Settings
from mca.data import eodhd, finnhub, fred, http

KEYS = dict(eodhd_key="eodhd-SECRET-1", fred_key="fred-SECRET-2", finnhub_key="finn-SECRET-3")


def _fakes(monkeypatch, news_refused=False):
    days = pd.bdate_range(end="2026-11-27", periods=8)
    bars = pd.DataFrame({c: 1.0 for c in eodhd.PRICE_COLS}, index=days)

    def get(url, params=None, **kw):
        assert url.endswith("/user")
        return {"subscriptionType": "monthly", "apiRequests": 12, "dailyRateLimit": 100000, "email": "x@example.com"}

    def news(*a, **kw):
        if news_refused:
            raise http.ClientError(f"{eodhd.BASE}/news answered 403: forbidden for eodhd-SECRET-1")
        return pd.DataFrame([{}])

    monkeypatch.setattr(http, "get", get)
    monkeypatch.setattr(eodhd, "history", lambda *a, **kw: bars)
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **kw: bars.iloc[:2])
    monkeypatch.setattr(eodhd, "intraday", lambda *a, **kw: bars)
    monkeypatch.setattr(eodhd, "news", news)
    monkeypatch.setattr(fred, "series", lambda *a, **kw: pd.Series([4.1, 4.2], index=days[-2:]))
    monkeypatch.setattr(finnhub, "earnings", lambda *a, **kw: pd.DataFrame([{}, {}]))


def test_all_pass(monkeypatch):
    _fakes(monkeypatch)
    lines = []
    assert keycheck.run(Settings(**KEYS, database_url=None), lines.append) == 1  # database missing
    text = "\n".join(lines)
    assert "FAIL  DATABASE_URL" in text and "not set" in text
    assert text.count("PASS") == 7
    assert "x@example.com" not in text


def test_refusals_are_explained_and_scrubbed(monkeypatch):
    _fakes(monkeypatch, news_refused=True)
    lines = []
    keycheck.run(Settings(**KEYS, database_url=None), lines.append)
    text = "\n".join(lines)
    assert "FAIL  EODHD news" in text and "403" in text
    assert "SECRET" not in text


def test_direct_database_address_is_flagged(monkeypatch):
    import psycopg

    def boom(*a, **kw):
        raise psycopg.OperationalError('failed to resolve host "hunt": [Errno -3] Temporary failure in name resolution')

    monkeypatch.setattr(psycopg, "connect", boom)
    lines = []
    keycheck.run(Settings(database_url="postgresql://postgres:hunter2pw@db.abc.supabase.co:5432/postgres"), lines.append)
    text = "\n".join(lines)
    assert "session pooler" in text and "hunter2pw" not in text


def test_http_errors_hide_keys(monkeypatch):
    def fail(*a, **kw):
        raise requests.ConnectionError("Max retries exceeded with url: /api/eod/SPY.US?api_token=eodhd-SECRET-1")

    monkeypatch.setattr(http.session(), "get", fail)
    monkeypatch.setattr(http.time, "sleep", lambda s: None)
    try:
        http.get("https://eodhd.com/api/eod/SPY.US", {"api_token": "eodhd-SECRET-1"}, retries=2)
    except http.SourceError as e:
        assert "SECRET" not in str(e) and "***" in str(e)
    else:
        raise AssertionError("expected a SourceError")


def test_connection_string_mistakes_are_named():
    pooler = "aws-0-us-east-1.pooler.supabase.com:5432/postgres"
    assert "placeholder" in keycheck.url_problem(f"postgresql://postgres.ref:[YOUR-PASSWORD]@{pooler}")
    assert "brackets" in keycheck.url_problem(f"postgresql://postgres.ref:[s3cret]@{pooler}")
    for pw in ("p@ss", "ab@4Y5V./x", "a/b"):
        assert "letters and digits" in keycheck.url_problem(f"postgresql://postgres.ref:{pw}@{pooler}")
    assert "pooler" in keycheck.url_problem("postgresql://postgres:pw@db.ref.supabase.co:5432/postgres")
    for pw in ("s3cret", "a#b", "a?b"):
        assert keycheck.url_problem(f"postgresql://postgres.ref:{pw}@{pooler}") is None
    assert keycheck.url_problem("postgresql://postgres@/mca?host=/var/tmp&port=54329") is None
    assert keycheck.url_parts(f"postgresql://postgres.ref:[s3cret]@{pooler}") == ("aws-0-us-east-1.pooler.supabase.com", "[s3cret]")


def test_bracketed_password_does_not_stop_the_other_checks(monkeypatch):
    _fakes(monkeypatch)
    lines = []
    url = "postgresql://postgres.ref:[s3cretpw]@aws-0-us-east-1.pooler.supabase.com:5432/postgres"
    assert keycheck.run(Settings(**KEYS, database_url=url), lines.append) == 1
    text = "\n".join(lines)
    assert text.count("PASS") == 7 and "brackets" in text and "s3cretpw" not in text


def test_connection_errors_never_quote_the_server(monkeypatch):
    import psycopg

    def boom(*a, **kw):
        raise psycopg.OperationalError('connection to server at "4Y5V." failed: something new')

    monkeypatch.setattr(psycopg, "connect", boom)
    lines = []
    keycheck.run(Settings(database_url="postgresql://postgres@/mca?host=/var/tmp"), lines.append)
    text = "\n".join(lines)
    assert "4Y5V" not in text and "details withheld" in text
