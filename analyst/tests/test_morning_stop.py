"""The stop (mca.morning.stop): after an edition that went wrong, no other is paid for until a person has cleared it.
The rows are written as a run or the runbook writes them. No model is called."""

from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
import pytest
from mca import cli
from mca.morning import contract as C
from mca.morning import run as M
from mca.morning import stop
from mca.store import CacheStore, PgStore
from test_morning_run import (
    DAY,
    FED,
    MENU,
    NOW,
    NS,
    ON,
    SUPPORTED,
    _client,
    _go,
    _store,
    check_reply,
    draft,
    page_reply,
    read_replies,
    research_reply,
    write_reply,
)

ROOT = Path(__file__).resolve().parents[2]
D1, D2, D3 = "2024-12-01", "2024-12-02", "2024-12-03"
MARK = {"run": "morning", "stop_rule": 1}


def _paid(s, day, said=None, *, reserved=MARK, kind="settled", second=False, close=True) -> str:
    """One run's rows on `day`; the id of the last. `said`: the settled entry's `stop` (None: no such field)."""
    at = pd.Timestamp(day, tz="UTC") + pd.Timedelta(hours=10)
    rid = s.record_morning_usage({"date": day, "at": at, "kind": "reserved", "cost_usd": 1.0, "second_paid": second,
                                  "entry": reserved})
    if not close:
        return rid
    return s.record_morning_usage({"date": day, "at": at, "kind": kind, "reservation": rid,
                                   "cost_usd": 0.1 if kind == "settled" else 0,
                                   "entry": {"run": "morning", **({} if said is None else {"stop": said})}})


def _is(s) -> list[tuple]:
    return [(x["date"], x["reason"]) for x in stop.standing(s)]


def _refused(s, **kw) -> dict:
    """A run that may not pay: no client is made, no lead is fetched, nothing is reserved."""
    before = [r for r in s.morning_rows() if r["kind"] == "reserved"]

    def never(*a):
        raise AssertionError("asked for")

    out = _go(s, never, leads_fn=never, **kw)
    assert [r for r in s.morning_rows() if r["kind"] == "reserved"] == before
    return out


# --------------------------------------------------------------------------------------------- which stops stand

def test_an_older_stop_stands_behind_a_newer_clean_run(tmp_path):
    s = _store(tmp_path)
    _paid(s, D1, ["too_few"])
    _paid(s, D2, [])
    assert _is(s) == [(D1, "too_few")] and _refused(s)["reason"] == "morning_off"


def test_of_two_stops_one_cleared_the_other_stands(tmp_path):
    s = _store(tmp_path)
    for d in (D1, D2):
        _paid(s, d, ["fell_to_code", "too_few"])
    got = stop.clear(s, D1, NOW)
    assert got["ok"] and [x["reason"] for x in got["clears"]] == ["fell_to_code", "too_few"]
    assert _is(s) == [(D2, "fell_to_code"), (D2, "too_few")] and _refused(s)["reason"] == "morning_off"
    assert stop.clear(s, D2, NOW)["ok"] and _is(s) == [] and stop.why(s) is None


def test_a_reason_found_after_the_clearing_is_another_stop(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    assert _is(s) == [(DAY, "too_few")] and stop.clear(s, DAY, NOW)["ok"] and _is(s) == []
    s.withhold_morning(DAY)
    assert _is(s) == [(DAY, "withheld")]
    assert stop.clear(s, DAY, NOW)["ok"] and _is(s) == []
    _paid(s, DAY, ["too_few"], second=True)              # a second paid run is another settled row
    assert _is(s) == [(DAY, "too_few")]


def test_a_hold_set_by_the_owners_own_statement_is_a_stop_and_a_code_edition_held_is_none(tmp_path):
    s = _store(tmp_path)
    _go(s, None, env={"MCA_MORNING": "off", "MCA_WRITER": "on"})
    p = tmp_path / "morning" / "briefs.json"

    def by_hand():
        eds = json.loads(p.read_text())
        eds[DAY]["status"] = eds[DAY]["render"]["status"] = "withheld"
        p.write_text(json.dumps(eds))

    by_hand()
    assert _is(s) == []
    p.unlink()
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    stop.clear(s, DAY, NOW)
    by_hand()
    [one] = stop.standing(s)
    assert one == {"date": DAY, "reason": "withheld",
                   "source": M.render_hash(s.morning_state(DAY)["edition"]["render"])}


@pytest.mark.parametrize("reserved", [MARK, {"run": "morning"}, {}])
def test_an_open_reservation_stops_and_only_closing_it_ends_that(tmp_path, reserved):
    s = _store(tmp_path)
    rid = _paid(s, D1, close=False, reserved=reserved)
    assert _is(s) == [(D1, "open")] and _refused(s)["reason"] == "morning_off"
    rows = s.morning_rows()
    got = stop.clear(s, D1, NOW)
    assert not got["ok"] and "close it first" in got["note"] and rid in got["note"] and s.morning_rows() == rows
    s.record_morning_usage({"date": D1, "kind": "code", "cost_usd": 0,      # even a row that names it
                            "entry": {"run": "clear-stop", "clears": [{"reason": "open", "source": rid}]}})
    assert _is(s) == [(D1, "open")]
    s.record_morning_usage({"date": D1, "kind": "released", "reservation": rid, "cost_usd": 0, "entry": {}})
    assert _is(s) == []


def test_a_probe_neither_sets_a_stop_nor_meets_one(tmp_path):
    s = _store(tmp_path)
    _paid(s, D1, reserved={"run": "probe"}, close=False)
    _paid(s, D2, ["too_few"], reserved={"run": "probe"})
    assert _is(s) == []


@pytest.mark.parametrize("kw", [{}, {"force": True}, {"second_paid": True}, {"force": True, "second_paid": True}])
def test_force_and_second_paid_do_not_pass_it(tmp_path, kw):
    s = _store(tmp_path)
    _paid(s, D1, ["sentences_gone"])
    out = _refused(s, **kw)
    assert out["action"] == "code" and out["reason"] == "morning_off"
    assert f"{D1} sentences_gone" in out["usage"]["error"]
    ed = s.morning_state(DAY)["edition"]["render"]
    assert C.check(ed) == [] and ed["fallback"]["text"].startswith("The morning briefing is switched off")


def test_it_never_touches_a_stored_model_edition(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    before = s.morning_state(DAY)
    for kw in ({}, {"force": True}, {"force": True, "second_paid": True}):
        assert _refused(s, **kw)["action"] == "kept" and s.morning_state(DAY) == before


@pytest.mark.parametrize("said", [None, "too_few", ["too_few", "tired"], [["too_few"]], {}, 0])
def test_a_marked_run_whose_row_does_not_say_is_a_stop_that_clears_like_the_others(tmp_path, said):
    s = _store(tmp_path)
    sid = _paid(s, D1, said)
    assert stop.standing(s) == [{"date": D1, "reason": "unsaid", "source": sid}]
    assert stop.clear(s, D1, NOW)["clears"] == [{"reason": "unsaid", "source": sid}] and _is(s) == []


def test_a_run_from_before_the_rule_stops_nothing(tmp_path):
    s = _store(tmp_path)
    _paid(s, D1, reserved={"run": "morning"})
    _paid(s, D2, kind="released")
    assert _is(s) == []


def test_the_paid_edition_that_failed_on_2026_12_25_stops_nothing(tmp_path):
    """Its rows, by shape: a reservation without the mark, and a settled row that ended in code's edition."""
    s = _store(tmp_path)
    head = {"estimate_usd": {"low": 0.2, "high": 1.4}, "searches": 8, "plan": {"send": True, "note": None},
            "leads": 25, "replaced_render_hash": None}
    rid = s.record_morning_usage({"date": D1, "kind": "reserved", "cost_usd": 1.4,
                                  "entry": {"run": "morning", "at": f"{D1}T12:00:00+00:00", **head}})
    s.record_morning_usage({"date": D1, "kind": "settled", "reservation": rid, "cost_usd": 0.6, "entry": {
        "run": "morning", "written_by": "code", "reason": "failed", "cost_usd": 0.6, "removed": 5,
        "error": "no story was left after the independent check", **head}})
    said = []
    out = M.dry_run(s, DAY, tmp_path / "r", now=NOW, say=said.append)
    assert stop.standing(s) == [] and out["plan"]["send"] is True and "stopped" not in " ".join(said)


@pytest.mark.parametrize("bad", [{"clears": "all"}, {"clears": [["too_few", "x"]]}, {"clears": [{"reason": "too_few"}]},
                                 {}, {"clears": [{"reason": "too_few", "source": "another row"}]}])
def test_a_clearing_that_does_not_name_the_stop_clears_nothing(tmp_path, bad):
    s = _store(tmp_path)
    sid = _paid(s, D1, ["too_few"])
    s.record_morning_usage({"date": D1, "kind": "code", "cost_usd": 0, "entry": {"run": "clear-stop", **bad}})
    good = {"clears": [{"reason": "too_few", "source": sid}]}
    s.record_morning_usage({"date": D2, "kind": "code", "cost_usd": 0, "entry": {"run": "clear-stop", **good}})
    s.record_morning_usage({"date": D1, "kind": "code", "cost_usd": 0, "entry": {"run": "morning", **good}})
    assert _is(s) == [(D1, "too_few")]


# --------------------------------------------------------------------------------------------- what a run says

def _three(*rest):
    """The replies of a run that reads three pages: the one its notes name, then the fresh one, then the old one."""
    third = NS(url="https://www.example.com/third", title="Third", page_age="5 hours ago")
    return [research_reply(more=(third,)), page_reply(), page_reply(MENU + FED), read_replies()[2], *rest]


def test_a_clean_run_says_so_and_the_next_date_is_paid_for(tmp_path):
    s = _store(tmp_path)
    out = _go(s, _client(*_three(write_reply(draft()), check_reply(SUPPORTED)))[1])
    assert out["action"] == "model" and out["usage"]["stop"] == [] and _is(s) == []
    assert out["usage"]["sentences"] == {"written": 4, "printed": 4}
    assert s.morning_rows()[0]["entry"]["stop_rule"] == stop.RULE


def test_a_run_that_paid_and_fell_to_code_stops_and_one_that_paid_nothing_does_not(tmp_path):
    s = _store(tmp_path)

    def down():
        raise ConnectionError("no route")

    assert "stop" not in _go(s, down)["usage"] and _is(s) == []
    out = _go(s, _client(*_three(write_reply(draft()), check_reply({})))[1])
    assert out["action"] == "code" and out["usage"]["stop"] == ["fell_to_code"] and _is(s) == [(DAY, "fell_to_code")]


@pytest.mark.parametrize("gone, says", [(("quick_hits[0]", "quick_hits[1]", "opener[0]"), []),
                                        (("quick_hits[0]", "quick_hits[1]", "opener[0]", "stories[0].why[0]"),
                                         ["sentences_gone"])])
def test_over_half_of_the_sentences_gone_from_the_last_draft_is_a_stop(tmp_path, gone, says):
    """Three of six gone is half, and stops nothing. Four is over half."""
    s = _store(tmp_path)
    d = draft(quick_hits=["Governor Smith spoke on inflation {{source:1}}.", "Smith took no questions {{source:1}}."])
    verdicts = {**SUPPORTED, "quick_hits[0]": "supported", "quick_hits[1]": "supported",
                **{at: "contradicted" for at in gone}}
    out = _go(s, _client(*_three(write_reply(d), check_reply(verdicts)))[1])
    assert out["action"] == "model" and out["usage"]["sentences"] == {"written": 6, "printed": 6 - len(gone)}
    assert out["usage"]["stop"] == says and _is(s) == [(DAY, x) for x in says]


def test_the_sentences_are_counted_from_the_second_draft_when_there_is_one(tmp_path):
    s = _store(tmp_path)
    first = draft(quick_hits=[f"Smith took walk {i} with no page to cite." for i in range(6)])
    out = _go(s, _client(*_three(write_reply(first), write_reply(draft()), check_reply(SUPPORTED)))[1])
    assert out["usage"]["sentences"] == {"written": 4, "printed": 4} and out["usage"]["stop"] == []


@pytest.mark.parametrize("written, printed, says", [(6, 3, []), (6, 2, ["sentences_gone"]), (5, 2, ["sentences_gone"])])
def test_half_is_not_over_half(written, printed, says):
    assert stop.of_run("model", {"too_few": False}, {"written": written, "printed": printed}) == says


# --------------------------------------------------------------------------------------------- the dry run, the command

def test_the_dry_run_says_it_first_and_still_writes_its_files(tmp_path):
    s = _store(tmp_path)
    _paid(s, D1, ["too_few"])
    said = []
    out = M.dry_run(s, DAY, tmp_path / "r", now=NOW, say=said.append,
                    leads_fn=lambda *a: said.append("leads") or [])
    assert said[0].startswith(f"stopped: {D1} too_few: no paid edition") and said[1] == "leads"
    assert out["plan"]["send"] is False and out["plan"]["note"] == said[0] and len(out["files"]) == 4


def test_a_record_that_cannot_be_read_is_a_stop(tmp_path, monkeypatch):
    s = _store(tmp_path)

    def broken(self):
        raise RuntimeError("row level security applies")

    for name in ("morning_rows", "withheld_mornings"):
        with monkeypatch.context() as m:
            m.setattr(CacheStore, name, broken)
            out = _go(s, lambda: 1 / 0)
            assert out["action"] == "blocked" and "could not be read" in out["note"] and "row level" in out["error"]
            dry = M.dry_run(s, DAY, tmp_path / "r", now=NOW)
            assert dry["plan"]["send"] is False and "could not be read" in dry["plan"]["note"]
    assert s.morning_rows() == []


@pytest.fixture
def go(tmp_path, monkeypatch, capsys):
    for k, v in {**ON, "MCA_CACHE_DIR": str(tmp_path)}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("DATABASE_URL", raising=False)

    def run(*args):
        try:
            rc = cli.main(["morning", *args])
        except SystemExit as e:
            rc = e.code
        return rc, capsys.readouterr().out

    return run


def test_the_command_prints_what_it_clears_and_what_still_stands(tmp_path, go):
    s = _store(tmp_path)
    sid = _paid(s, D1, ["too_few"])
    _paid(s, D2, ["fell_to_code"])
    rc, out = go("--clear-stop", D1)
    assert rc == 0 and f"{D1}: cleared too_few ({sid})" in out and f"Other dates still stand. stopped: {D2}" in out
    row = s.morning_rows()[-1]
    assert (row["kind"], row["date"], row["cost_usd"]) == ("code", D1, 0)
    assert row["entry"]["clears"] == [{"reason": "too_few", "source": sid}] and row["entry"]["run"] == "clear-stop"
    n = len(s.morning_rows())
    rc, out = go("--clear-stop", D1)
    assert rc == 1 and "no stop stands on this date: nothing written" in out and len(s.morning_rows()) == n
    rc, out = go("--clear-stop", D2)
    assert rc == 0 and "No stop stands now." in out


@pytest.mark.parametrize("args", [("--clear-stop", D1, x) for x in ("--send", "--force", "--second-paid", "--probe")]
                         + [("--clear-stop", D1, "--date", D1), ("--clear-stop", D1, "--withhold", D1),
                            ("--withhold", D1, "--clear-stop", ""), ("--clear-stop", ""), ("--clear-stop", "all")])
def test_the_command_stands_alone(tmp_path, go, args):
    s = _store(tmp_path)
    _paid(s, D1, ["too_few"])
    n = len(s.morning_rows())
    assert go(*args)[0] == 2 and len(s.morning_rows()) == n


# --------------------------------------------------------------------------------------------- Postgres

def test_pg_the_runbooks_closing_the_owners_hold_and_the_clearing(pg_url):
    """The README's statement for a reservation a run left open, as the owner would run it, then --clear-stop."""
    s = PgStore(pg_url)
    rid = _paid(s, D1, close=False)
    assert _is(s) == [(D1, "open")] and not stop.clear(s, D1, NOW)["ok"]
    readme = " ".join((ROOT / "README.md").read_text().split())
    sql = readme[readme.index("insert into morning_usage (date, kind, gen"):].partition(";")[0]
    with s.conn.cursor() as cur:
        cur.execute(sql.replace("BILLED", "0.42").replace("'RESERVATION'", "%s"), (rid,))
    s.conn.commit()
    assert _is(s) == [(D1, "died")] and s.morning_rows()[-1]["cost_usd"] == 0.42
    assert stop.clear(s, D1, NOW)["ok"] and _is(s) == []
    from test_morning_store import _seed

    _seed(s)
    out = _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    assert out["action"] == "model" and _is(s) == [(DAY, "too_few")] and stop.clear(s, DAY, NOW)["ok"]
    with s.conn.cursor() as cur:            # migration 1600's own statement
        cur.execute("update morning_briefs set status = 'withheld', render = jsonb_set(render, '{status}', "
                    "'\"withheld\"') where date = %s", (DAY,))
    s.conn.commit()
    assert _is(s) == [(DAY, "withheld")] and stop.clear(s, DAY, NOW)["ok"] and _is(s) == []
    s.close()
