"""`mca morning --withhold DATE`: a stored edition is hidden, and nothing else changes. The Postgres update is in
test_morning_store.py. No model is called."""

from __future__ import annotations

import copy

import pytest
from mca import cli
from mca.store import CacheStore
from test_morning_run import DAY, SUPPORTED, _client, _go, check_reply, draft, read_replies, write_reply


@pytest.fixture
def held(tmp_path, monkeypatch, capsys):
    """(the store the command opens, go): go(*args) runs `mca morning *args` where making a client is an error."""
    from test_morning_run import _store

    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path / "cache"))
    for k in ("DATABASE_URL", "GITHUB_STEP_SUMMARY", "MCA_WRITER_SEND"):
        monkeypatch.delenv(k, raising=False)
    s = _store(tmp_path / "cache")

    def go(*args):
        try:
            rc = cli.main(["morning", *args])
        except SystemExit as e:
            rc = e.code
        return rc, capsys.readouterr().out

    return s, go


def _write(s, **kw):
    return _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1], **kw)


def test_the_edition_is_hidden_and_nothing_else_changes(held):
    s, go = held
    assert _write(s)["action"] == "model"
    before = copy.deepcopy(s.morning_state(DAY))
    rc, out = go("--withhold", DAY)
    after = CacheStore(s.root).morning_state(DAY)
    assert rc == 0 and f"{DAY}: withheld. The page no longer shows it" in out
    assert "status ok, written by model" in out and "status withheld, written by model" in out
    assert after["edition"]["status"] == after["edition"]["render"]["status"] == "withheld"
    for x in (before, after):
        del x["edition"]["status"], x["edition"]["render"]["status"]
    assert before == after                                   # the text, its save time and the spending rows
    assert before["edition"]["render"]["stories"][0]["headline"] not in out


def test_no_run_replaces_it_afterwards_and_a_second_press_changes_nothing(held):
    s, go = held
    _write(s)
    go("--withhold", DAY)
    row = s.morning_state(DAY)
    assert _write(s, force=True, second_paid=True)["action"] != "model"
    rc, out = go("--withhold", DAY)
    assert rc == 0 and "withheld already. Nothing changed." in out
    assert s.withhold_morning(DAY) is False and s.morning_state(DAY)["edition"] == row["edition"]


def test_a_date_with_no_edition_fails_and_says_a_later_one_will_show(held):
    s, go = held
    rc, out = go("--withhold", DAY)
    assert rc == 1 and f"::error::{DAY}: nothing to withhold. An edition saved later will be shown." in out
    assert s.morning_state(DAY)["edition"] is None


def test_a_hold_that_did_not_take_is_an_error(held, monkeypatch):
    s, go = held
    _write(s)
    real = CacheStore.withhold_morning
    for says, does in ((True, False), (False, False), (False, True)):   # no row changed; or not by this press
        monkeypatch.setattr(CacheStore, "withhold_morning",
                            lambda self, day, says=says, does=does: (does and real(self, day), says)[1])
        rc, out = go("--withhold", DAY)
        assert rc == 1 and f"::error::{DAY}: this press did not withhold it" in out


@pytest.mark.parametrize("args", [("--withhold", DAY, x) for x in ("--send", "--force", "--second-paid", "--probe")]
                         + [("--withhold", DAY, "--date", DAY), ("--withhold", ""), ("--withhold", "yesterday"),
                            ("--withhold", "::error::x"), ("--withhold",)])
def test_with_anything_else_or_no_date_nothing_changes(held, args):
    s, go = held
    _write(s)
    before = s.morning_state(DAY)
    rc, out = go(*args)
    assert rc == 2 and s.morning_state(DAY) == before and not [x for x in out.splitlines() if x.startswith("::")]
