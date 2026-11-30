"""The nightly writer (brief/nightly.py) on a file store and a fake client: no network, no key."""

import json

import pandas as pd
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


def _client(pack, draft=None, writes=1):
    good = draft or sample_draft(pack)
    return FakeClient([*_research_turns(), *[_msg([_text(json.dumps(good))]) for _ in range(writes)]])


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
    assert out["usage"] == {"at": "2026-12-02T23:30:00+00:00", "run": "nightly", "written_by": "code",
                            "fallback_reason": "incomplete",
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


# --- the reviewer's fixes (N1 to N9) -------------------------------------------------------------------------

def _never():
    raise AssertionError("nothing may be sent")


def test_nothing_is_sent_when_the_store_cannot_keep_the_brief_or_its_cost(tmp_path, crash, monkeypatch):
    # N1: migration 0400 not applied, or the day's pack_hash not stored: blocked before any client call
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    monkeypatch.setattr(s, "has_brief_columns", lambda: False)
    out = nightly.run(s, day, _never, now="2026-12-02T23:30:00Z")
    assert out["action"] == "blocked" and not out["ok"] and "20261129000400" in out["note"]
    monkeypatch.undo()
    (tmp_path / "results" / f"{day}.pack_hash").unlink()
    out = nightly.run(s, day, _never, now="2026-12-02T23:30:00Z")
    assert out["action"] == "blocked" and "pack_hash" in out["note"]
    assert not (tmp_path / "results" / f"{day}.brief.json").exists()


def test_a_paid_run_whose_save_fails_keeps_its_cost(tmp_path, crash, monkeypatch):
    # N1: the usage entry is recorded on its own before the save, so a failing save loses no spending
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)

    def broken(*a, **k):
        raise RuntimeError("connection lost")

    monkeypatch.setattr(s, "save_brief", broken)
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")
    assert out["action"] == "unsaved" and out["recorded"] and "connection lost" in out["error"]
    assert out["usage"]["cost_usd"] > 0
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(out["usage"]["cost_usd"])
    # nothing rendered, so the next entry writes it again (and the guard now counts the first run)
    monkeypatch.undo()
    again = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:45:00Z")
    assert again["action"] == "model" and len(s.brief_state(day)["usage"]) == 2


def test_a_failure_after_research_records_what_was_spent(tmp_path, crash):
    # N4a: the write call raises after the research turns were paid: their cost is in the entry
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    out = nightly.run(s, day, lambda: FakeClient(_research_turns()), now="2026-12-02T23:30:00Z")
    u = out["usage"]
    assert out["action"] == "code" and u["fallback_reason"] == "unreachable"
    assert u["cost_usd"] > 0 and [x["step"] for x in u["steps"]] == ["research", "research"]
    assert u["searches"] == 1
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(u["cost_usd"])


def test_an_unreachable_fallback_is_tried_again_the_others_are_kept(tmp_path, crash):
    # N3
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)

    def down():
        raise RuntimeError("connection refused")

    assert nightly.run(s, day, down, now="2026-12-02T23:30:00Z")["action"] == "code"
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-03T00:20:00Z")
    assert out["action"] == "model" and out["ok"]
    assert nightly.run(s, day, _never, now="2026-12-03T00:30:00Z")["action"] == "kept"


def test_a_failed_fallback_is_kept(tmp_path, crash):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
    first = nightly.run(s, day, lambda: FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]),
                                                    _msg([_text(json.dumps(bad))])]), now="2026-12-02T23:30:00Z")
    assert first["usage"]["fallback_reason"] == "failed"
    assert nightly.run(s, day, _never, now="2026-12-03T00:20:00Z")["action"] == "kept"


def test_a_model_draft_is_stored_as_the_models_and_may_not_say_who_wrote_it(tmp_path, crash):
    # N8: code sets written_by on a model draft; a reply that sets it (or a fallback reason) is rejected
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")
    b = json.loads((tmp_path / "results" / f"{day}.brief.json").read_text())
    assert out["action"] == "model" and b["draft"]["written_by"] == "model"
    assert b["rendered"]["written_by"] == "model" and b["rendered"]["fallback_reason"] is None
    sneaky = {**sample_draft(pack), "written_by": "code", "fallback_reason": "guard"}
    out = nightly.run(s, day, lambda: _client(pack, sneaky, 2), force=True, now="2026-12-02T23:40:00Z")
    assert out["usage"]["fallback_reason"] == "failed"
    errs = out["result"]["write"]["attempts"][0]["validator"]["errors"]
    assert sorted(e["where"] for e in errs if e["rule"] == "model_fields") == ["fallback_reason", "written_by"]


def test_a_source_the_searches_did_not_return_is_rejected(tmp_path, crash):
    # N6: the research turns returned only https://example.com/a
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    d = sample_draft(pack, example_source=True)
    d["sources"] = [{**d["sources"][0], "url": "https://invented.example.org/story"}]
    out = nightly.run(s, day, lambda: _client(pack, d, 2), now="2026-12-02T23:30:00Z")
    errs = out["result"]["write"]["attempts"][0]["validator"]["errors"]
    assert [e["where"] for e in errs if e["rule"] == "source_not_searched"] == ["sources[1]"]
    # the same source at a URL the searches returned passes that rule (a trailing slash is the same page)
    d["sources"] = [{**d["sources"][0], "url": "https://EXAMPLE.com/a/"}]
    out = nightly.run(s, day, lambda: _client(pack, d, 2), force=True, now="2026-12-02T23:40:00Z")
    errs = out["result"]["write"]["attempts"][0]["validator"]["errors"]
    assert not [e for e in errs if e["rule"] == "source_not_searched"]


def _cli_nightly(monkeypatch, tmp_path, out):
    from mca import cli

    monkeypatch.setenv("MCA_WRITER", "on")
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setattr(nightly, "run", lambda *a, **k: {"date": "2026-12-02", **out})
    return cli.main(["write", "2026-12-02", "--nightly", "--reports", str(tmp_path / "reports")])


def test_the_command_exits_0_on_a_day_not_saved_and_1_when_blocked_or_unsaved(monkeypatch, tmp_path, capsys):
    # N2: a day not saved is the watchdog's
    assert _cli_nightly(monkeypatch, tmp_path, {"action": "none", "ok": False, "note": "the day is not saved"}) == 0
    assert "::notice::" in capsys.readouterr().out
    assert _cli_nightly(monkeypatch, tmp_path, {"action": "blocked", "ok": False, "note": "migration"}) == 1
    assert "::error::" in capsys.readouterr().out
    assert _cli_nightly(monkeypatch, tmp_path, {"action": "unsaved", "ok": False, "error": "x",
                                                "usage": nightly.usage_entry("model", "2026-12-02")}) == 1


def test_the_manual_send_records_its_cost_and_reads_the_month_from_the_store(tmp_path, crash, monkeypatch, capsys):
    # N4b
    import anthropic

    from mca import cli

    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    s.record_usage(day, {"at": pd.Timestamp.now(tz="UTC").isoformat(), "written_by": "model", "cost_usd": 1.25})
    fake = _client(pack)
    monkeypatch.setattr(anthropic, "Anthropic", lambda **kw: fake)
    for k, v in {"MCA_WRITER_SEND": "1", "ANTHROPIC_API_KEY": "sk-test-not-a-key",
                 "MCA_CACHE_DIR": str(tmp_path)}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert cli.main(["write", day, "--send", "--month-to-date", "0", "--reports", str(tmp_path / "rep")]) == 0
    saved = json.loads((tmp_path / "rep" / f"writer-run-{day}.json").read_text())
    assert saved["month_to_date"] == {"usd": 1.25, "from": "the store's usage entries"}
    assert saved["usage"]["run"] == "manual" and saved["usage_recorded"] and saved["usage"]["cost_usd"] > 0
    usage = s.brief_state(day)["usage"]
    assert [u.get("run") for u in usage] == [None, "manual"]
    # a manual entry is not a nightly brief: the nightly writer still writes the day
    assert nightly.run(s, day, lambda: _client(pack), now=pd.Timestamp.now(tz="UTC"))["action"] == "model"


def test_two_runs_of_the_same_day_give_the_same_pack(panel, plants):
    # N9: a pack that differed between two saves of the same inputs would clear the render and pay again.
    # (Fresh runs: other tests set the shared fixture's completeness.) Checked across processes with two
    # PYTHONHASHSEED values too, by hand, on every planted day.
    from mca.brief import pack_hash
    from mca.pipeline import run_day

    d = plants.chip_crash
    assert pack_hash(run_day(panel, d).data_pack()) == pack_hash(run_day(panel, d).data_pack())
