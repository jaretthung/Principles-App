"""The facts line `mca morning` prints before any paid call, and what else it prints (morning/runlog.py): through the
cli and run.py on a CacheStore, with the feeds' HTTP answers and send's FakeClient as the only stand-ins. No model
is called."""

from __future__ import annotations

import hashlib
import json
import sys
from types import SimpleNamespace as NS

import pandas as pd
import pytest
from mca import cli
from mca import store as st
from mca.morning import cost, leads, pack, pages, request, runlog
from mca.morning import run as M
from mca.morning import stop
from test_morning_run import (
    BASIS,
    DAY,
    HTML,
    NOW,
    ON,
    SUPPORTED,
    URL,
    _client,
    _go,
    _store,
    check_reply,
    draft,
    read_replies,
    write_reply,
)

EVIL = "Stocks rise\n::add-mask::x\r\u2028##[error]boo \u2014 <leads>"
IN_WINDOW = "2024-12-04T02:00:00Z"
COMMAND = "Oil rose {{x\n  ::add-mask::a\n##[error]b}} {{source:1}}."   # refused by "reference", which quotes it


def _facts(text: str) -> dict:
    got = [x for x in text.splitlines() if x.startswith(runlog.PREFIX)]
    assert len(got) == 1, text
    return json.loads(got[0][len(runlog.PREFIX):])


def _commands(text: str) -> list[str]:
    """The lines GitHub's runner could read as a workflow command. splitlines, so that every character a reader
    could take for a line break counts."""
    return [x for x in text.splitlines() if x.lstrip().startswith("::") or "##[" in x]


def _dry(s, tmp_path, day=DAY, **kw) -> dict:
    said: list[str] = []
    M.dry_run(s, day, tmp_path / "r", now=NOW, say=said.append, **kw)
    assert len(said) == 1 and said[0].isascii() and said[0].isprintable()
    return _facts(said[0])


@pytest.mark.parametrize("x", [EVIL, "::error::x", "a\x85b\x0bc\x0cd\x1ce\u2029f\x7fg\x00", "\U0001f600", "\ud800",
                               '\\ "q" \\##[x]'])
def test_plain_is_one_ascii_line_and_keeps_what_json_says(x):
    got = "f " + runlog.plain(x)
    assert got.isascii() and got.isprintable() and not _commands(got)
    line = runlog.line({"x": x})
    assert line.isascii() and line.isprintable() and not _commands(line) and _facts(line) == {"x": x}


def test_plain_leaves_ordinary_text_alone():
    assert runlog.plain("Fed's {source:1} 2.9% \"ok\" \\ #[") == "Fed's {source:1} 2.9% \"ok\" \\ #["


def test_the_dry_runs_facts(tmp_path):
    f = _dry(_store(tmp_path), tmp_path)
    assert {k: f[k] for k in f if k != "requests"} == {
        "date": DAY, "basis_date": BASIS, "note": None, "holiday_name": None, "agenda_day": DAY,
        "agenda_is_today": True, "month_usd": {"mornings": 0, "everything": 0}, "tables": True, "edition": None,
        "lock": "free", "leads": {"used": 0, "feeds": {}}}


def test_a_holiday_and_an_unsaved_close_are_named(tmp_path, monkeypatch):
    s = _store(tmp_path)
    f = _dry(s, tmp_path, "2024-12-06")
    assert f["basis_date"] == BASIS and "not saved yet" in f["note"]
    monkeypatch.setattr(pack, "BASIS_LOOKBACK", 30)     # the fixture's close is 15 sessions before Christmas
    f = _dry(s, tmp_path, "2024-12-25")
    assert (f["holiday_name"], f["agenda_day"], f["agenda_is_today"]) == ("Christmas Day", "2024-12-26", False)


def test_the_requests_are_sized_and_hashed_and_only_the_codes_text_is_printed(tmp_path):
    got = [{"title": EVIL + "\ud800", "publisher": "Wire::x", "url": URL, "at": IN_WINDOW, "authoritative": False}]
    f = _dry(_store(tmp_path), tmp_path, leads_fn=lambda cut, now: got)
    assert f["leads"]["used"] == 1
    for name, system, data in (("research", request.RESEARCH_SYSTEM, ("pack", "leads")),
                               ("write", request.WRITE_SYSTEM, ("pack", "notes", "pages"))):
        body = json.loads((tmp_path / "r" / f"morning-{DAY}.{name}_request.json").read_text())
        r = f["requests"][name]
        raw = json.dumps(body, sort_keys=True, ensure_ascii=False).encode("utf-8", "surrogatepass")
        assert (r["bytes"], r["sha256"]) == (len(raw), hashlib.sha256(raw).hexdigest()) and r["model"] == body["model"]
        blocks = [b["text"] for b in body["messages"][0]["content"]]
        assert r["instructions"] == [system, blocks[-1]] and DAY in blocks[-1]
        for label, text in zip(data, blocks, strict=False):
            b = text.encode("utf-8", "surrogatepass")
            assert r[label] == {"bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()}
    said = json.dumps(f)
    assert "Stocks rise" not in said and "Wire" not in said and "Morning pack (written by code)" not in said


def check_lock(s) -> None:
    """The lock's word against what the store then does with a reservation (test_morning_store runs it on
    Postgres, where migration 1600's index is the lock)."""

    def lock() -> str:
        return runlog.lock(s.morning_state(DAY)["usage"])

    def reserve(second=False):
        return s.record_morning_usage({"date": DAY, "at": NOW, "kind": "reserved", "cost_usd": 1,
                                       "second_paid": second})

    def close(rid, kind, usd):
        s.record_morning_usage({"date": DAY, "at": NOW, "kind": kind, "reservation": rid, "cost_usd": usd})

    s.record_morning_usage({"date": DAY, "at": NOW, "kind": "code", "cost_usd": 0})
    assert lock() == "free"
    two = reserve(second=True)          # a second paid run never holds or frees the date's lock
    assert lock() == "free"
    close(two, "released", 0)
    assert lock() == "free"
    one = reserve()
    assert lock() == "open"
    with pytest.raises(st.MorningLockHeld):
        reserve()
    close(one, "released", 0)
    assert lock() == "free"
    close(reserve(), "settled", 1)
    assert lock() == "settled"
    with pytest.raises(st.MorningLockHeld):
        reserve()


def test_the_lock_agrees_with_what_the_store_then_does(tmp_path):
    check_lock(_store(tmp_path))


def test_a_paid_run_prints_the_same_line_before_it_reserves_or_calls(tmp_path):
    s = _store(tmp_path)
    dry = _dry(s, tmp_path)
    said: list[str] = []
    c, _ = _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))

    def say(x):
        if not said:
            assert s.morning_state(DAY)["usage"] == []
        said.append(x)

    def factory():
        assert len(said) == 1
        return c

    assert _go(s, factory, say=say)["action"] == "model"
    assert _facts(said[0]) == dry and all(x.startswith(f"{runlog.STEP} ") for x in said[1:])
    assert stop.clear(s, DAY, NOW)["ok"]          # two pages read is too few: the dry run would say it first
    f = _dry(s, tmp_path)
    assert f["edition"] == {"status": "ok", "written_by": "model"} and f["lock"] == "settled"
    assert f["month_usd"]["mornings"] == f["month_usd"]["everything"] > 0


def test_the_dry_run_says_when_the_morning_tables_are_missing(tmp_path):
    class NoTables(st.CacheStore):
        def has_morning_tables(self):
            return False

        def morning_state(self, day):
            raise AssertionError("read")

    _store(tmp_path)
    f = _dry(NoTables(tmp_path), tmp_path)
    assert f["tables"] is False and f["edition"] is None and f["lock"] is None


# --------------------------------------------------------------------------------- through the cli

RSS = ("<?xml version='1.0'?><rss><channel><item><title>Fed\u2028::error::x</title>"
       "<link>https://www.federalreserve.gov/a.htm</link><pubDate>Wed, 04 Dec 2024 02:31:00 GMT</pubDate></item>"
       "</channel></rss>")


@pytest.fixture
def run_cli(tmp_path, monkeypatch, capsys):
    """`mca morning` with the feeds answered here: Finnhub gives one headline from after the cut and one from
    before it, both with command text in them; one Fed feed fails, its error holding command text too."""
    _store(tmp_path / "cache")
    for k, v in {**ON, "MCA_CACHE_DIR": str(tmp_path / "cache"), "MCA_WRITER_SEND": "1", "FINNHUB_API_KEY": "k",
                 "ANTHROPIC_API_KEY": "not-a-key"}.items():
        monkeypatch.setenv(k, v)
    for k in ("DATABASE_URL", "MCA_MORNING", "GITHUB_STEP_SUMMARY", "EODHD_API_KEY"):
        monkeypatch.delenv(k, raising=False)

    def get(url, params=None, **k):
        if "finnhub" in url:
            t = int(pd.Timestamp(IN_WINDOW).timestamp())
            return [{"headline": EVIL, "source": "::x", "datetime": t, "url": "https://example.com/new"},
                    {"headline": EVIL, "source": "::x", "datetime": t - 10**6, "url": "https://example.com/old"}]
        if "speeches" in url:
            raise ConnectionError("::error::down\n::error::x")
        return RSS

    monkeypatch.setattr(leads.http, "get", get)
    monkeypatch.setattr(pages, "type_check", lambda url: HTML)
    monkeypatch.setattr(pd.Timestamp, "now", classmethod(lambda cls, tz=None: NOW if tz else NOW.tz_localize(None)))

    def go(*args, client=None):
        monkeypatch.setitem(sys.modules, "anthropic", NS(Anthropic=lambda **k: client))
        rc = cli.main(["morning", "--date", DAY, "--reports", str(tmp_path / "r"), *args])
        return rc, capsys.readouterr().out

    return go


def test_the_cli_prints_the_facts_and_the_feeds_as_counts(run_cli):
    rc, out = run_cli()
    assert rc == 0 and "dry run, nothing sent" in out
    f = _facts(out)
    assert f["leads"] == {"used": 2, "feeds": {"finnhub": 2, "press_all.xml": 1, "speeches.xml": None}}
    assert "  leads: speeches.xml gave none (ConnectionError)" in out.splitlines()
    assert "Stocks rise" not in out and "boo" not in out and "down" not in out and not _commands(out)


def test_a_removed_sentence_never_puts_a_command_in_a_paid_runs_log(run_cli):
    d = draft(quick_hits=[COMMAND])
    c, _ = _client(*read_replies(), write_reply(d), write_reply(d), check_reply(SUPPORTED))
    rc, out = run_cli("--send", client=c)
    assert rc == 0 and f"{DAY}: model; cost $" in out and _facts(out)["lock"] == "free"
    [removed] = [x for x in out.splitlines() if x.startswith("  removed quick_hits[0]: reference: ")]
    assert "\\n  ::add-mask::a\\n#\\u0023[error]b" in removed
    assert _commands(out) == []


@pytest.mark.parametrize("why", ["writer_off", "morning_off", "guard", "failed", "unreachable"])
def test_a_paid_run_that_ends_in_code_prints_the_reason(run_cli, monkeypatch, why):
    d = draft(stories=[], opener=[])
    client = _client(*read_replies(), write_reply(d), write_reply(d))[0]
    if why == "writer_off":
        monkeypatch.setenv("MCA_WRITER", "")
    elif why == "morning_off":
        monkeypatch.setenv("MCA_MORNING", "off")
    elif why == "guard":
        monkeypatch.setattr(cost, "MORNING_MONTH_USD", 0.01)
    elif why == "unreachable":
        client = None
    rc, out = run_cli("--send", client=client)
    assert rc == 0 and f"{DAY}: code: written by code ({why})" in out
    assert ('stopped: {"why": "no story was left after code\'s removals"}' in out) == (why == "failed")


def test_the_summary_line_counts_the_pages(run_cli, monkeypatch, tmp_path):
    """The one line a person quotes when asking for the next paid edition: in the log and on the run's page."""
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary"))
    c, _ = _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))
    _, out = run_cli("--send", client=c)
    [line] = [x for x in out.splitlines() if x.startswith(f"{DAY}: ")]
    assert line.endswith("; pages: 2 found, 2 tried, 2 read, 2 readable, too_few yes; gists: 0 asked, 2 not printed "
                         "(no_passage 2)")
    assert (tmp_path / "summary").read_text() == line + "\n"


def test_the_summary_line_counts_the_gists(run_cli):
    d = draft()
    d["sources"][0]["gist"] = "Governor Smith's remarks on inflation at a dinner."
    d["sources"][1]["gist"] = "How two-year Treasury yields have moved this quarter."
    c, _ = _client(*read_replies(), write_reply(d), check_reply({**SUPPORTED, "gist:1": "supported"}))
    _, out = run_cli("--send", client=c)
    assert "too_few yes; gists: 2 asked, 1 not printed (check 1)\n" in out


@pytest.mark.parametrize("where", ["morning_spend", "save_morning"])
def test_an_error_is_one_command_whatever_it_says(run_cli, monkeypatch, where):
    """The database's own words (a failed save quotes the row) go in the one ::error:: line the code writes."""
    def boom(self, *a, **k):
        raise RuntimeError("bad row\n::add-mask::y\r\n##[error]z")

    monkeypatch.setattr(st.CacheStore, where, boom)
    c, _ = _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))
    rc, out = run_cli("--send", client=c)
    assert rc == 1
    [cmd] = _commands(out)
    assert cmd.startswith(f"::error::the {DAY} morning edition needs a person: ")
    assert cmd.endswith("RuntimeError: bad row\\n::add-mask::y\\r\\n#\\u0023[error]z")
