"""The nightly writer (brief/nightly.py) on a file store and a fake client: no network, no key."""

import json

import pytest
from test_send import FakeClient, _msg, _research_turns, _text

from mca import store as st
from mca.brief import nightly
from mca.brief.sample import sample_draft


def _saved(tmp_path, res, complete=True):
    res.completeness = {"complete": complete, "reasons": [] if complete else ["closes not posted for XLV"]}
    s = st.CacheStore(tmp_path)
    s.save_day(res, "report")
    return s


@pytest.fixture
def crash(day_results, plants):
    return day_results[plants.chip_crash]


def _client(pack, draft=None):
    good = draft or sample_draft(pack)
    return FakeClient([*_research_turns(), _msg([_text(json.dumps(good))])])


def test_the_switch_is_off_unless_it_says_on():
    assert not nightly.enabled({})
    assert not nightly.enabled({"MCA_WRITER": "1"}) and not nightly.enabled({"MCA_WRITER": "true"})
    assert nightly.enabled({"MCA_WRITER": "on"})


def test_a_complete_day_is_written_by_the_model_once_and_kept(tmp_path, crash):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    made = []

    def factory():
        made.append(1)
        return _client(pack)

    out = nightly.run(s, day, factory, now="2026-12-02T23:30:00Z")
    assert out["action"] == "model" and out["ok"], out.get("validator")
    u = out["usage"]
    assert u["written_by"] == "model" and u["cost_usd"] > 0 and u["attempts"] == 1 and u["searches"] == 1
    assert [x["step"] for x in u["steps"]] == ["research", "research", "write"]
    state = s.brief_state(day)
    assert state["status"] == "validated" and state["rendered"] and len(state["usage"]) == 1
    assert s.month_spend("2026-12-31T00:00:00Z") == pytest.approx(u["cost_usd"])
    assert s.month_spend("2027-01-01T00:00:00Z") == 0.0
    # a later entry of the same evening keeps it and calls nothing
    again = nightly.run(s, day, factory, now="2026-12-03T00:20:00Z")
    assert again["action"] == "kept" and again["ok"] and made == [1]
    # --force writes it again, and the usage list keeps both runs' spending
    nightly.run(s, day, factory, force=True, now="2026-12-03T00:30:00Z")
    assert len(s.brief_state(day)["usage"]) == 2 and made == [1, 1]
    assert s.month_spend("2026-12-31T00:00:00Z") == pytest.approx(2 * u["cost_usd"])


def test_a_changed_pack_is_written_again(tmp_path, crash):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")
    (tmp_path / "results" / f"{day}.pack_hash").write_text("sha256:another\n")   # the day was re-saved
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:45:00Z")
    assert out["action"] == "model"


def test_an_incomplete_day_is_written_by_code_without_asking_the_model(tmp_path, crash):
    s = _saved(tmp_path, crash, complete=False)
    day = str(crash.date.date())

    def factory():
        raise AssertionError("the model must not be asked")

    out = nightly.run(s, day, factory, now="2026-12-02T23:30:00Z")
    assert out["action"] == "code" and out["ok"], out["validator"]["errors"]
    assert out["usage"] == {"at": "2026-12-02T23:30:00+00:00", "written_by": "code", "fallback_reason": "incomplete",
                            "cost_usd": 0.0}
    b = json.loads((tmp_path / "results" / f"{day}.brief.json").read_text())
    assert b["rendered"]["written_by"] == "code" and b["rendered"]["fallback_reason"] == "incomplete"
    assert "written by code because the day's data is not complete" in b["text_final"]
    assert all(c["basis"] == "unexplained" and c["cause_type"] == "none_found" for c in b["rendered"]["cards"])


@pytest.mark.parametrize("case", ["failed", "guard", "unreachable"])
def test_code_writes_the_brief_when_the_model_cannot(tmp_path, crash, case):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}

    def factory():
        if case == "unreachable":
            raise RuntimeError("ANTHROPIC_API_KEY is empty in the writer step")
        return FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]), _msg([_text(json.dumps(bad))])])

    if case == "guard":   # this month's spending already past the cap
        s.save_brief(day, sample_draft(pack), usage={"at": "2026-12-01T23:30:00Z", "written_by": "model",
                                                     "cost_usd": 500.0})
        (tmp_path / "results" / f"{day}.pack_hash").write_text("sha256:another\n")
    out = nightly.run(s, day, factory, now="2026-12-02T23:30:00Z")
    assert out["action"] == "code" and out["usage"]["fallback_reason"] == case
    assert out["ok"], out["validator"]["errors"]
    if case == "failed":
        assert out["usage"]["cost_usd"] > 0 and out["usage"]["attempts"] == 2   # what the drafts cost is kept
    if case == "guard":
        assert out["usage"]["cost_usd"] == 0.0 and out["usage"]["plan"]["send"] is False
    if case == "unreachable":
        assert "ANTHROPIC_API_KEY is empty" in out["usage"]["error"]


def test_a_day_with_no_cards_takes_the_template(tmp_path, day_results, plants):
    quiet = next((r for r in day_results.values() if not r.data_pack()["cards"]), None)
    if quiet is None:
        pytest.skip("no fixture day without cards")
    s = _saved(tmp_path, quiet)
    out = nightly.run(s, str(quiet.date.date()), lambda: pytest.fail("no model on a day with no cards"),
                      now="2026-12-02T23:30:00Z")
    assert out["action"] == "template" and out["ok"] and out["usage"]["written_by"] == "code"


def test_a_day_not_saved_writes_nothing(tmp_path):
    out = nightly.run(st.CacheStore(tmp_path), "2026-12-02", lambda: pytest.fail("no"))
    assert out["action"] == "none" and not out["ok"]


def test_the_command_is_off_without_the_switch(monkeypatch, capsys):
    from mca import cli

    monkeypatch.delenv("MCA_WRITER", raising=False)
    assert cli.main(["write", "2026-12-02", "--nightly"]) == 0
    assert "nightly writer is off" in capsys.readouterr().out
