"""The nightly writer (brief/nightly.py) on a file store and a fake client: no network, no key."""

import json
import os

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
    assert state["status"] == "validated" and state["rendered"]
    assert [x["written_by"] for x in state["usage"]] == ["reserved", "model"]    # W1: reserved, then settled
    assert state["usage"][1]["settles"] == state["usage"][0]["reservation"]
    # L1: the entry says when the calls ended, not only when the run started
    assert pd.Timestamp(u["at"]) <= pd.Timestamp(u["finished_at"]) < pd.Timestamp(u["at"]) + pd.Timedelta(minutes=5)
    assert s.month_spend("2026-12-31T00:00:00Z") == pytest.approx(u["cost_usd"])
    assert s.month_spend("2027-01-01T00:00:00Z") == 0.0
    # a later entry of the same evening keeps it and calls nothing; the stored brief is as it was (plan 2: a
    # fill-only writer changes no existing value)
    kept_before = (s.brief_state(day), s.stored_draft(day))
    again = nightly.run(s, day, factory, now="2026-12-03T00:20:00Z")
    assert again["action"] == "kept" and again["ok"] and made == [1]
    assert (s.brief_state(day), s.stored_draft(day)) == kept_before
    # --force writes it again, and the usage list keeps both runs' spending
    nightly.run(s, day, factory, force=True, now="2026-12-03T00:30:00Z")
    assert [x["written_by"] for x in s.brief_state(day)["usage"]] == ["reserved", "model"] * 2 and made == [1, 1]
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


def test_a_next_event_with_no_time_given_keeps_the_grouped_fact_end_to_end(tmp_path, crash):
    """12-09: events_next[2] had no time_et, so pack.next did not exist while the watch_next description still
    pointed the writer at it; both drafts were refused and code wrote the brief. Nothing patched: the saved pack,
    the facts list the writer is sent, the model path and the code fallback."""
    import dataclasses

    from mca.brief import writer

    nxt = (crash.date + pd.offsets.BDay(1)).normalize()
    on = f"{nxt:%A}, {nxt:%B} {nxt.day}, {nxt.year}"
    ev = [{"event_key": "JOBLESS_CLAIMS", "name": "jobless claims", "date": str(nxt.date()), "time_et": "08:30"},
          {"event_key": "PPI", "name": "producer prices", "date": str(nxt.date()), "time_et": "08:30"},
          {"event_key": "EARNINGS:ORCL", "name": "ORCL earnings", "date": str(nxt.date()), "time_et": None}]
    want = (f"Jobless claims and producer prices are due on {on}, at 8:30 a.m. ET; "
            "ORCL earnings is due the same day (time not given).")
    day = str(crash.date.date())
    for case in ("model", "failed"):
        s = _saved(tmp_path / case, dataclasses.replace(crash, events_next=ev))
        pack = s.load_pack(day)
        assert pack["events_next"][2]["time_et"] is None
        listed = writer.facts_text(pack)
        assert f"- {{{{fact:pack.next}}}}: {want[0].lower()}{want[1:-1]}" in listed.splitlines()
        if case == "model":
            draft = {**sample_draft(pack), "watch_next": "{{fact:pack.next}}."}
            replies = [_msg([_text(json.dumps(draft))])]
        else:
            bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
            replies = [_msg([_text(json.dumps(bad))]), _msg([_text(json.dumps(bad))])]
        out = nightly.run(s, day, lambda r=replies: FakeClient([*_research_turns(), *r]), now="2026-12-02T23:30:00Z")
        assert out["action"] == ("model" if case == "model" else "code") and out["ok"], out["validator"]["errors"]
        if case == "model":
            assert out["usage"]["attempts"] == 1 and out["usage"]["refused"] == []
        b = json.loads((tmp_path / case / "results" / f"{day}.brief.json").read_text())
        assert want in b["text_final"], b["text_final"]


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
    # The brief says code wrote it, with no fallback reason: code is the writer such a day is meant to have (the
    # planner, 2026-12-03; stored before this, such a brief read written_by "model").
    b = json.loads((tmp_path / "results" / f"{quiet.date.date()}.brief.json").read_text())
    assert b["draft"]["written_by"] == "code" and "fallback_reason" not in b["draft"]
    assert b["rendered"]["written_by"] == "code" and b["rendered"]["fallback_reason"] is None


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
    assert again["action"] == "model"
    assert [x["written_by"] for x in s.brief_state(day)["usage"]] == ["reserved", "model", "reserved", "model"]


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


def test_a_refused_run_keeps_why_each_draft_was_refused(tmp_path, crash, monkeypatch, capsys):
    """The planner, 2026-12-03: a night that fell back is diagnosable from the row. The usage entry (and the write
    step's log) has, per refused attempt, the checks it failed, as the validator wrote them."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
    out = nightly.run(s, day, lambda: FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]),
                                                  _msg([_text(json.dumps(bad))])]), now="2026-12-02T23:30:00Z")
    u = out["usage"]
    assert u["fallback_reason"] == "failed" and u["attempts"] == 2
    attempts = out["result"]["write"]["attempts"]
    want = [{"attempt": n, "step": "write", "more": 0,
             "errors": [{"rule": e["rule"], "where": e["where"], "detail": e["detail"]}
                        for e in a["validator"]["errors"]]} for n, a in enumerate(attempts, 1)]
    assert u["refused"] == want and all(r["errors"] for r in want)
    assert any(e["where"] == "summary" for e in want[0]["errors"])
    assert s.brief_state(day)["usage"][-1]["refused"] == want            # kept with the row
    # The validator and problems stored are the template's (it passed); the refusals are only in the entry.
    assert out["ok"] and out["validator"]["errors"] == []
    # A clean model run says nothing was refused; a run that sent nothing has no key.
    clean = nightly.run(s, day, lambda: _client(pack), force=True, now="2026-12-02T23:45:00Z")
    assert clean["action"] == "model" and clean["usage"]["refused"] == []
    assert "refused" not in nightly.usage_entry("code", "2026-12-02", reason="incomplete")
    # The write step prints the same: one line per attempt, one per check (nightly.run replaced from here on).
    assert _cli_nightly(monkeypatch, tmp_path, {k: out[k] for k in ("action", "ok", "usage")}) == 1
    printed = capsys.readouterr().out.splitlines()
    assert printed[1:1 + len(nightly.refused_lines(u))] == nightly.refused_lines(u)
    first = want[0]["errors"][0]
    assert f"attempt 1 refused by the checks: {len(want[0]['errors'])} failed" in printed
    assert f"  {first['rule']} at {first['where']}: {first['detail']}" in printed


def test_why_a_draft_was_refused_is_bounded_and_one_line_per_field():
    """No line break in any field (a quoted sentence cannot start a log line, so it cannot be a workflow
    command), at most MAX_REFUSED checks per attempt and DETAIL_MAX characters per detail; a reply that was no
    draft says so (rule "reply"); the schema's stripped constraints (rule "schema"); the independent check's own
    entry (step "verify")."""
    evil = "the sentence\n::error::was refused ##[error]x ##[add-mask]y " + "x" * 400
    errs = [{"rule": "fact_frame", "where": f"cards.c{i}\n::warning::", "detail": evil} for i in range(25)]
    result = {"sent": True, "write": {
        "attempts": [{"problems": ["the reply is not JSON (Expecting value: line 1 column 1 (char 0)); stop_reason end_turn"],
                      "draft": "not json"},
                     {"problems": ["x"], "stripped": ["$.headline: 400 characters, more than 300"],
                      "validator": {"errors": errs}}],
        "verify_errors": [{"rule": "outside_unverified", "where": "summary", "detail": "relied on claim 2"}]}}
    got = nightly.refused(result)
    assert [(r["attempt"], r["step"], len(r["errors"]), r["more"]) for r in got] == [
        (1, "write", 1, 0), (2, "write", nightly.MAX_REFUSED, 26 - nightly.MAX_REFUSED), (2, "verify", 1, 0)]
    assert got[0]["errors"][0]["rule"] == "reply" and "not JSON" in got[0]["errors"][0]["detail"]
    assert got[1]["errors"][0] == {"rule": "schema", "where": "$.headline", "detail": "400 characters, more than 300"}
    for r in got:
        for e in r["errors"]:
            assert all("\n" not in v and "\r" not in v for v in e.values())
            assert len(e["detail"]) <= nightly.DETAIL_MAX
    lines = nightly.refused_lines({"refused": got})
    assert not any(x.lstrip().startswith("::") or "##[" in x for x in lines)
    assert "## [error]x ## [add-mask]y" in got[1]["errors"][1]["detail"]
    assert lines[0] == "attempt 1 refused by the checks: 1 failed"
    assert f"  and {26 - nightly.MAX_REFUSED} more" in lines
    assert "attempt 2 refused by the independent check: 1 failed" in lines
    assert nightly.refused({"sent": False}) == [] and nightly.refused(None) == []


def test_a_code_brief_that_fails_the_checks_is_printed_check_by_check_and_bounded(monkeypatch, tmp_path, capsys):
    """The planner, 2026-12-19: a night whose own (code's) brief the checks refused ended "needs a person" with
    nothing to say why. The write step now prints the validator's failed checks after the run line, bounded and cut
    as refused_lines is (MAX_REFUSED checks, DETAIL_MAX characters, one line per check, no line starting "::")."""
    evil = "the sentence\n::error::was refused ##[error]x ##[add-mask]y " + "x" * 400
    errs = [{"rule": "elliptical", "where": f"cards.c{i}.what_happened\n::warning::", "detail": evil} for i in range(25)]
    out = {"action": "code", "ok": False, "validator": {"ok": False, "errors": errs},
           "usage": nightly.usage_entry("code", "2026-12-02T23:30:00Z", reason="unreachable")}
    lines = nightly.unpassed_lines(out)
    assert lines[0] == "the brief code wrote failed the checks: 25 failed"
    assert len(lines) == 1 + nightly.MAX_REFUSED + 1 and lines[-1] == f"  and {25 - nightly.MAX_REFUSED} more"
    assert lines[1].startswith("  elliptical at cards.c0.what_happened ::warning::: the sentence ::error::was refused")
    assert not any(x.lstrip().startswith("::") or "##[" in x or "\n" in x for x in lines)
    assert all(len(x.split(": ", 1)[1]) <= nightly.DETAIL_MAX for x in lines[1:-1])
    # The write step prints them right after the run line, and the night still needs a person.
    assert _cli_nightly(monkeypatch, tmp_path, out) == 1
    printed = capsys.readouterr().out.splitlines()
    assert printed[1:1 + len(lines)] == lines
    assert printed[-1].startswith("::error::the 2026-12-02 brief needs a person: ")
    # Nothing for a brief that passed, one the model wrote, or a run that saved nothing.
    assert nightly.unpassed_lines({**out, "ok": True}) == []
    assert nightly.unpassed_lines({**out, "action": "model"}) == []
    assert nightly.unpassed_lines({"action": "unsaved", "ok": False}) == [] and nightly.unpassed_lines(None) == []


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
    # V2: the searched page typed another way passes, and code stores the URL the search returned
    for typed in ("https://EXAMPLE.com/a/", "http://www.example.com/a?utm_source=x&fbclid=1", "https://example.com/A"):
        d["sources"] = [{**d["sources"][0], "url": typed}]
        out = nightly.run(s, day, lambda: _client(pack, d, 2), force=True, now="2026-12-02T23:40:00Z")
        att = out["result"]["write"]["attempts"][0]
        assert not [e for e in att["validator"]["errors"] if e["rule"] == "source_not_searched"], typed
        assert att["draft"]["sources"][0]["url"] == "https://example.com/a"
        assert att["sources_copied"] == [{"typed": typed, "searched": "https://example.com/a"}]
    # another host, a subdomain, or a different page are not the searched page
    for typed in ("https://example.org/a", "https://news.example.com/a", "https://example.com/a?id=2",
                  "https://example.com/b"):
        d["sources"] = [{**d["sources"][0], "url": typed}]
        out = nightly.run(s, day, lambda: _client(pack, d, 2), force=True, now="2026-12-02T23:50:00Z")
        errs = out["result"]["write"]["attempts"][0]["validator"]["errors"]
        assert [e["rule"] for e in errs if e["where"] == "sources[1]"] == ["source_not_searched"], typed


def test_path_case_matches_exactly_first_and_folds_only_to_one_page():
    """W3: two searched URLs that differ only in the path's case are two pages."""
    from mca.brief.send import copy_searched_urls
    from mca.brief.validate import match_searched

    two = {"https://example.com/Report", "https://example.com/report"}
    assert match_searched("https://www.example.com/Report/", two) == "https://example.com/Report"
    assert match_searched("http://example.com/report?utm_source=x", two) == "https://example.com/report"
    assert match_searched("https://example.com/REPORT", two) is None          # names neither page
    assert match_searched("https://example.com/REPORT", {"https://example.com/Report"}) == "https://example.com/Report"
    assert match_searched("https://example.com/report", {"https://example.com/Report",
                                                         "http://www.example.com/Report"}) == "http://www.example.com/Report"
    assert match_searched(None, two) is None
    d, swaps = copy_searched_urls({"sources": [{"url": "https://example.com/REPORT"},
                                               {"url": "https://EXAMPLE.com/Report"}]}, two)
    assert [x["url"] for x in d["sources"]] == ["https://example.com/REPORT", "https://example.com/Report"]
    assert swaps == [{"typed": "https://EXAMPLE.com/Report", "searched": "https://example.com/Report"}]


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
    assert saved["month_to_date"] == {"usd": 1.25, "from": "the store's month total"}
    assert saved["usage"]["run"] == "manual" and saved["usage_recorded"] and saved["usage"]["cost_usd"] > 0
    assert pd.Timestamp(saved["usage"]["finished_at"]) >= pd.Timestamp(saved["usage"]["at"])
    usage = s.brief_state(day)["usage"]
    assert [u.get("run") for u in usage] == [None, "manual"]
    # a manual entry is not a nightly brief: the nightly writer still writes the day
    assert nightly.run(s, day, lambda: _client(pack), now=pd.Timestamp.now(tz="UTC"))["action"] == "model"


def test_two_saves_of_the_same_day_store_the_same_pack_and_keep_the_brief(tmp_path, panel, plants):
    # N9 / V3: a pack that differed between two saves of the same inputs would clear the render and pay again.
    # Two fresh runs (other tests set the shared fixture's completeness), saved one after the other: the stored
    # pack is byte-identical, its hash the same, and the brief written between the saves is kept.
    import subprocess
    import sys

    from mca.brief import pack_hash
    from mca.pipeline import run_day

    d = plants.chip_crash
    s = st.CacheStore(tmp_path)
    first = run_day(panel, d)
    first.completeness = {"complete": True, "reasons": []}
    s.save_day(first, "report")
    day = str(d.date())
    stored = (tmp_path / "results" / f"{day}.json").read_bytes()
    nightly.run(s, day, lambda: _client(s.load_pack(day)), now="2026-12-02T23:30:00Z")
    again = run_day(panel, d)
    again.completeness = {"complete": True, "reasons": []}
    s.save_day(again, "report")
    assert (tmp_path / "results" / f"{day}.json").read_bytes() == stored
    assert s.brief_state(day)["rendered"]
    assert nightly.run(s, day, _never, now="2026-12-03T00:20:00Z")["action"] == "kept"
    # and in another process with another string-hash seed (set and dict order must not leak into the pack)
    # The child keeps this environment (so it imports this checkout's mca) with only the seed changed.
    code = ("import mca; from mca.synthetic import make_panel; from mca.pipeline import run_day;"
            "from mca.brief import pack_hash; p, pl = make_panel();"
            "print(mca.__file__); print(pack_hash(run_day(p, pl.chip_crash).data_pack()))")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True,
                         env={**os.environ, "PYTHONHASHSEED": "12345"})
    child_mca, child_hash = out.stdout.split()
    import mca

    assert child_mca == mca.__file__ and os.environ.get("PYTHONHASHSEED") != "12345"
    assert child_hash == pack_hash(run_day(panel, d).data_pack())


def test_paid_attempts_for_one_day_are_capped(tmp_path, crash, monkeypatch, capsys):
    # V1: a save that fails after every paid call stops after MAX_PAID_PER_DAY attempts; code writes the brief
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    real = s.save_brief

    def broken(d, draft, **kw):
        if draft.get("written_by") == "model":
            raise RuntimeError("connection lost")
        return real(d, draft, **kw)

    monkeypatch.setattr(s, "save_brief", broken)
    for i in range(nightly.MAX_PAID_PER_DAY):
        assert nightly.run(s, day, lambda: _client(pack), now=f"2026-12-02T23:3{i}:00Z")["action"] == "unsaved"
    out = nightly.run(s, day, _never, now="2026-12-02T23:50:00Z")
    assert out["action"] == "code" and out["capped"] and out["usage"]["fallback_reason"] == "guard"
    assert "2 paid nightly attempts" in out["usage"]["error"]
    assert nightly.run(s, day, _never, now="2026-12-03T00:20:00Z")["action"] == "kept"
    # --force, by a person, sends one more
    assert nightly.run(s, day, lambda: _client(pack), force=True, now="2026-12-03T00:30:00Z")["action"] == "unsaved"
    monkeypatch.setattr(nightly, "run", lambda *a, **k: out)
    assert _cli_nightly(monkeypatch, tmp_path, out) == 1
    assert "::error::" in capsys.readouterr().out


def test_a_second_paid_attempt_is_planned_with_the_days_spend_so_far(tmp_path, crash, monkeypatch):
    from mca.brief import send

    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    real = s.save_brief

    def broken(d, draft, **kw):
        if draft.get("written_by") == "model":
            raise RuntimeError("connection lost")
        return real(d, draft, **kw)

    monkeypatch.setattr(s, "save_brief", broken)
    first = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")
    assert first["action"] == "unsaved" and first["usage"]["cost_usd"] > 0
    seen = {}
    real_run = send.run

    def spy(*a, **k):
        seen.update(k)
        return real_run(*a, **k)

    monkeypatch.setattr(send, "run", spy)
    # A cap this run's high estimate fits under on its own, but not with what the first attempt spent.
    high = send.plan_requests(pack, 0.0, gist=True)[2]["high_usd"]
    monkeypatch.setattr(send.cost, "DAILY_CAP_USD", high + first["usage"]["cost_usd"] / 2)
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:40:00Z")
    assert seen["day_spent_usd"] == pytest.approx(first["usage"]["cost_usd"])
    # The earlier spend plus this run's high estimate passes the cap: code writes it, nothing is sent.
    assert out["action"] == "code" and out["usage"]["fallback_reason"] == "guard"
    assert "already spent on this day" in out["result"]["note"]


def test_spend_that_could_not_be_recorded_is_named_in_the_error_and_the_summary(monkeypatch, tmp_path, capsys):
    # V1: the store did not take the usage entry of a paid run
    summary = tmp_path / "summary.md"
    entry = {**nightly.usage_entry("model", "2026-12-02"), "cost_usd": 1.2345}
    out = {"action": "unsaved", "ok": False, "recorded": False, "usage": entry, "error": "recording usage: down"}
    from mca import cli

    monkeypatch.setenv("MCA_WRITER", "on")
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setattr(nightly, "run", lambda *a, **k: {"date": "2026-12-02", **out})
    assert cli.main(["write", "2026-12-02", "--nightly", "--reports", str(tmp_path / "reports")]) == 1
    said = capsys.readouterr().out
    assert "::error::spend was not recorded: $1.2345" in said
    assert "spend was not recorded: $1.2345" in summary.read_text()


def test_evalpacks_writes_the_packs_and_never_writes_to_the_store(tmp_path, crash, monkeypatch, capsys):
    """mca evalpacks: each evaluation day rebuilt in memory (jobs.recompute) to reports/evalpacks/, read-only."""
    from mca import cli, jobs

    s = _saved(tmp_path / "cache", crash)
    day = str(crash.date.date())

    class ReadOnly:
        def __init__(self, inner):
            self.inner = inner

        def __getattr__(self, name):
            if name.startswith(("save", "upsert", "record")):
                raise AssertionError(f"evalpacks called store.{name}")
            return getattr(self.inner, name)

    monkeypatch.setattr(cli, "_store", lambda settings: ReadOnly(s))
    monkeypatch.setattr(jobs, "recompute", lambda settings, store, d: crash)
    before = sorted((p.name, p.read_bytes()) for p in (tmp_path / "cache" / "results").iterdir())
    assert cli.main(["evalpacks", day, "1999-01-04", "--reports", str(tmp_path / "rep")]) == 0
    out = tmp_path / "rep" / "evalpacks"
    index = json.loads((out / "index.json").read_text())["days"]
    assert [d["date"] for d in index] == [day, "1999-01-04"]
    assert index[0]["cards"] == len(crash.data_pack()["cards"]) and index[0]["pack_hash"].startswith("sha256:")
    assert index[1]["pack"] is None and "no stored prices" in index[1]["how"]
    assert json.loads((out / f"{day}.json").read_text())["date"] == day
    assert sorted((p.name, p.read_bytes()) for p in (tmp_path / "cache" / "results").iterdir()) == before
    said = capsys.readouterr().out
    assert "nothing saved to the store" in said and "PACK " not in said
    pack = crash.data_pack()
    first = pack["cards"][0]
    assert f"  {first.get('display') or first.get('ticker')}: " in said      # each card's candidates, one line
    assert said.count(" | ") >= len(pack["cards"])
    # --log-packs: the pack itself in the log, one line, the same as the file
    assert cli.main(["evalpacks", day, "--reports", str(tmp_path / "rep2"), "--log-packs"]) == 0
    line = next(x for x in capsys.readouterr().out.splitlines() if x.startswith(f"PACK {day} "))
    assert json.loads(line.split(" ", 2)[2]) == json.loads((tmp_path / "rep2" / "evalpacks" / f"{day}.json").read_text())


def test_cache_store_lists_only_briefs_rendered_from_the_stored_pack(tmp_path, crash):
    """stored_briefs (read by mca causes) as PgStore: a brief whose pack has since changed is left out."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = json.loads((tmp_path / "results" / f"{day}.json").read_text())
    s.save_brief(day, sample_draft(pack), usage={"at": "2026-12-02T23:30:00+00:00", "written_by": "model"})
    got = s.stored_briefs()
    assert [(b["date"], b["status"], b["usage"][0]["written_by"]) for b in got] == [(day, "validated", "model")]
    assert got[0]["rendered"]["pack_hash"] == s.stored_pack_hash(day)
    (tmp_path / "results" / f"{day}.pack_hash").write_text("sha256:other")
    assert s.stored_briefs() == []


def test_spend_is_reserved_before_paying_and_settled_after(tmp_path, crash):
    """W1: a reservation at the plan's high estimate is written before the first call; the run's entry settles it."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    seen_at_first_call = []
    client = _client(pack)
    first = client.beta.messages.stream

    def stream(**kw):
        if not seen_at_first_call:
            seen_at_first_call.append([u.get("written_by") for u in s.brief_state(day)["usage"]])
        return first(**kw)

    client.beta.messages.stream = stream
    out = nightly.run(s, day, lambda: client, now="2026-12-02T23:30:00Z")
    assert out["action"] == "model" and seen_at_first_call == [["reserved"]]
    usage = s.brief_state(day)["usage"]
    res, run = usage
    assert res["written_by"] == "reserved" and res["cost_usd"] == pytest.approx(out["result"]["estimate"]["high"])
    assert run["settles"] == res["reservation"] and out["reserved_usd"] == res["cost_usd"]
    assert res["cost_usd"] > run["cost_usd"] > 0
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(run["cost_usd"])   # not both


def test_a_reservation_that_cannot_be_written_sends_nothing(tmp_path, crash, monkeypatch, capsys):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    client = _client(pack)
    real = s.record_usage

    def refuse(d, entry):
        if entry.get("reservation"):
            raise RuntimeError("database down")
        return real(d, entry)

    monkeypatch.setattr(s, "record_usage", refuse)
    out = nightly.run(s, day, lambda: client, now="2026-12-02T23:30:00Z")
    assert out["action"] == "blocked" and "could not be reserved" in out["note"] and "database down" in out["error"]
    assert client.sent == [] and s.brief_state(day) is None
    monkeypatch.setattr(nightly, "run", lambda *a, **k: out)
    assert _cli_nightly(monkeypatch, tmp_path, out) == 1
    assert "::error::" in capsys.readouterr().out


def test_a_run_that_died_after_reserving_counts_as_spent_and_is_tried_again(tmp_path, crash):
    """An unsettled reservation counts at its amount in the month guard and the per-day cap, and is not a run."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    # A code brief from an unreachable night, then a run that reserved and died.
    assert nightly.run(s, day, lambda: (_ for _ in ()).throw(RuntimeError("no network")),
                       now="2026-12-02T23:30:00Z")["usage"]["fallback_reason"] == "unreachable"
    head = {"estimate": {"low": 0.4, "high": 1.5}, "model": "m"}
    s.record_usage(day, nightly.reservation_entry("2026-12-02T23:40:00Z", head, "dead1"))
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(1.5)
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:50:00Z")   # not "kept": tried again
    assert out["action"] == "model"
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(1.5 + out["usage"]["cost_usd"])
    # On another day, two runs that died after reserving are two paid attempts: the cap sends nothing more.
    s2 = _saved(tmp_path / "other", crash)
    for rid in ("dead2", "dead3"):
        s2.record_usage(day, nightly.reservation_entry("2026-12-02T23:40:00Z", head, rid))
    capped = nightly.run(s2, day, _never, now="2026-12-03T00:10:00Z")
    assert capped["action"] == "code" and capped["capped"] and "2 paid nightly attempts" in capped["note"]


def test_no_reservation_when_the_plan_sends_nothing(tmp_path, crash, monkeypatch):
    from mca.brief import cost

    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    monkeypatch.setattr(cost, "plan", lambda *a, **k: {"send": False, "note": "over the month's cap"})
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")
    assert out["usage"]["fallback_reason"] == "guard" and "settles" not in out["usage"]
    assert [u["written_by"] for u in s.brief_state(day)["usage"]] == ["code"] and "reserved_usd" not in out


# The planner's option (b), 2026-12-02: `mca write DAY --template` stores the template brief for a complete day with
# no cards (11-27), with no key and no model; a day with cards, or not saved complete, is refused.
def _cli_template(monkeypatch, tmp_path, day, *extra):
    from mca import cli

    monkeypatch.delenv("MCA_WRITER", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    return cli.main(["write", day, "--template", "--reports", str(tmp_path / "reports"), *extra])


def test_the_template_command_stores_a_quiet_days_brief_without_the_model(monkeypatch, tmp_path, day_results, capsys):
    quiet = next((r for r in day_results.values() if not r.data_pack()["cards"]), None)
    if quiet is None:
        pytest.skip("no fixture day without cards")
    s = _saved(tmp_path, quiet)
    day = str(quiet.date.date())
    assert _cli_template(monkeypatch, tmp_path, day) == 0
    state = s.brief_state(day)
    assert state["status"] == "validated" and [u["written_by"] for u in state["usage"]] == ["code"]
    assert (tmp_path / "reports" / f"writer-template-{day}.json").exists()
    assert _cli_template(monkeypatch, tmp_path, day) == 0 and "kept" in capsys.readouterr().out   # once


@pytest.mark.parametrize("complete", [True, False])
def test_the_template_command_refuses_a_day_with_cards_or_not_complete(monkeypatch, tmp_path, crash, complete, capsys):
    s = _saved(tmp_path, crash, complete=complete)
    day = str(crash.date.date())
    assert _cli_template(monkeypatch, tmp_path, day) == 1
    said = capsys.readouterr().out
    assert ("card(s)" if complete else "not complete") in said and "nothing written" in said
    assert s.brief_state(day) is None or not s.brief_state(day).get("usage")
    assert _cli_template(monkeypatch, tmp_path, "1999-01-04") == 1   # not saved


def test_the_template_command_never_forces_over_a_model_brief(monkeypatch, tmp_path, day_results, capsys):
    # The reviewer, 2026-12-02: --template --force refuses when the stored brief was written by the model.
    quiet = next((r for r in day_results.values() if not r.data_pack()["cards"]), None)
    if quiet is None:
        pytest.skip("no fixture day without cards")
    s = _saved(tmp_path, quiet)
    day = str(quiet.date.date())
    pack = s.load_pack(day)
    s.save_brief(day, sample_draft(pack), usage={"at": "2026-12-02T23:30:00Z", "written_by": "model",
                                                 "cost_usd": 0.5})
    before = s.brief_state(day)
    assert _cli_template(monkeypatch, tmp_path, day, "--force") == 1
    assert "written by the model" in capsys.readouterr().out and s.brief_state(day) == before
    # a template stored by code can be forced again
    s2 = _saved(tmp_path / "b", quiet)
    assert _cli_template(monkeypatch, tmp_path / "b", day) == 0
    first = s2.brief_state(day)
    hashed = s2.stored_pack_hash(day)
    capsys.readouterr()
    assert _cli_template(monkeypatch, tmp_path / "b", day, "--force") == 0
    assert [u["written_by"] for u in s2.brief_state(day)["usage"]] == ["code", "code"]
    # Plan 2's named exception (the planner, 2026-12-05): one line says what --force replaced.
    at = first["usage"][-1]["at"]
    assert (f"{day}: brief replaced by hand with --force; pack and hash unchanged; previous brief written {at} by code"
            in capsys.readouterr().out.splitlines())
    assert s2.stored_pack_hash(day) == hashed


def test_the_force_line_names_the_previous_writer_and_only_a_replacement():
    from mca.brief.nightly import forced_line

    model = {"rendered": "x", "usage": [{"at": "2026-12-04T23:30:00Z", "written_by": "model"},
                                        {"at": "2026-12-05T01:00:00Z", "written_by": "reserved", "reservation": True}]}
    assert forced_line("2026-12-04", model, {"action": "model"}) == (
        "2026-12-04: brief replaced by hand with --force; pack and hash unchanged; previous brief written "
        "2026-12-04T23:30:00Z by the model")
    assert forced_line("2026-12-04", {"rendered": "x", "usage": []}, {"action": "code"}).endswith(
        "previous brief written at a time not recorded by a writer not recorded")
    assert forced_line("2026-12-04", None, {"action": "model"}) is None                  # nothing stored before
    assert forced_line("2026-12-04", {"rendered": None, "usage": []}, {"action": "model"}) is None
    assert forced_line("2026-12-04", model, {"action": "blocked"}) is None               # nothing stored now


def _cli_nightly_force(monkeypatch, tmp_path, day, client):
    """`write DAY --nightly --force` as the manual task runs it (MCA_WRITER on, the send box's key), nightly.run not
    patched: only the API client is a fake."""
    import anthropic

    from mca import cli

    monkeypatch.setattr(anthropic, "Anthropic", lambda **kw: client())
    for k, v in {"MCA_WRITER": "on", "ANTHROPIC_API_KEY": "sk-test-not-a-key", "MCA_CACHE_DIR": str(tmp_path)}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    return cli.main(["write", day, "--nightly", "--force", "--reports", str(tmp_path / "reports")])


def test_nightly_force_never_replaces_a_model_brief(monkeypatch, tmp_path, crash, capsys):
    """The reviewer, 2026-12-10: --nightly --force on a day the model wrote is refused before any call: nothing
    sent, nothing saved, exit 1 (the same check as --template --force)."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    assert nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")["action"] == "model"
    before = s.brief_state(day)
    assert _cli_nightly_force(monkeypatch, tmp_path, day, lambda: pytest.fail("no call on a model-written day")) == 1
    said = capsys.readouterr().out
    assert "::error::" in said and "written by the model" in said and "nothing sent, nothing saved" in said
    assert s.brief_state(day) == before
    assert not (tmp_path / "reports" / f"writer-nightly-{day}.json").exists()


def test_nightly_force_rewrites_a_brief_code_wrote_after_refused_drafts(monkeypatch, tmp_path, crash, capsys):
    """12-09's state: two refused drafts, code's fallback stored (a reservation, then code "failed"). --force runs
    the writer again and the model's brief replaces it; the pack and its hash are untouched."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
    first = nightly.run(s, day, lambda: FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]),
                                                    _msg([_text(json.dumps(bad))])]), now="2026-12-02T23:30:00Z")
    assert first["action"] == "code" and first["usage"]["fallback_reason"] == "failed"
    h = s.stored_pack_hash(day)
    assert _cli_nightly_force(monkeypatch, tmp_path, day, lambda: _client(pack)) == 0
    assert "model" in capsys.readouterr().out
    state = s.brief_state(day)
    assert state["status"] == "validated" and state["usage"][-1]["written_by"] == "model"
    assert s.stored_pack_hash(day) == h and s.load_pack(day) == pack


# P1 (the reviewer's G1, 2026-12-10): a month total that cannot be read stops the run; it is never read as $0.
def _unreadable_month(tmp_path):
    """A real read failure, nothing patched: the research table's file the month total reads is not JSON."""
    (tmp_path / "case_studies.json").write_text("{")


def test_a_month_total_that_cannot_be_read_sends_nothing_and_each_entry_tries_again(tmp_path, crash):
    """The reviewer's P1-c: two entries on one day with the total still unreadable (22:15, 23:15): each writes
    code's brief for guard_unread at $0, makes no client, reserves nothing, and is not kept; once the total
    reads, the next entry sends."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    _unreadable_month(tmp_path)
    with pytest.raises(json.JSONDecodeError):
        s.total_month_spend("2026-12-02T22:15:00Z")
    for now in ("2026-12-02T22:15:00Z", "2026-12-02T23:15:00Z"):
        out = nightly.run(s, day, lambda: pytest.fail("no client when the month total cannot be read"), now=now)
        assert out["action"] == "code" and out["ok"]
        assert out["usage"]["fallback_reason"] == "guard_unread" and out["usage"]["cost_usd"] == 0.0
        assert out["error"].startswith("JSONDecodeError: ") and out["usage"]["error"].startswith("JSONDecodeError: ")
        assert "reserved_usd" not in out
    state = s.brief_state(day)
    assert [(u["written_by"], u["fallback_reason"]) for u in state["usage"]] == [("code", "guard_unread")] * 2
    assert not any(u.get("reservation") or u.get("settles") for u in state["usage"])
    assert nightly._keep(state) is None
    assert s.stored_draft(day)["draft"]["summary"].endswith(
        "This brief was written by code because the month's spend could not be read.")
    (tmp_path / "case_studies.json").unlink()
    out = nightly.run(s, day, lambda: _client(pack), now="2026-12-03T00:15:00Z")
    assert out["action"] == "model" and out["ok"]
    assert [u["written_by"] for u in s.brief_state(day)["usage"]] == ["code", "code", "reserved", "model"]


def test_a_guard_brief_is_still_kept(tmp_path, crash):
    """guard_unread is tried again; "guard" (the day cap, the month limit, the paid-attempt cap) is not."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    nightly._save(s, day, nightly.fallback_draft(pack, "guard"), "code",
                  nightly.usage_entry("code", "2026-12-02T22:15:00Z", reason="guard"))
    assert nightly.run(s, day, _never, now="2026-12-02T23:15:00Z")["action"] == "kept"


def test_the_command_says_the_month_total_could_not_be_read_and_exits_1(monkeypatch, tmp_path, crash, capsys):
    """End to end through `write DAY --nightly` (nothing patched but the API client, which must not be made): the
    reason, the store's error through the log helper, and a red run."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    _unreadable_month(tmp_path)
    import anthropic

    from mca import cli

    monkeypatch.setattr(anthropic, "Anthropic", lambda **kw: pytest.fail("no client"))
    for k, v in {"MCA_WRITER": "on", "ANTHROPIC_API_KEY": "sk-test-not-a-key", "MCA_CACHE_DIR": str(tmp_path)}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert cli.main(["write", day, "--nightly", "--reports", str(tmp_path / "reports")]) == 1
    said = capsys.readouterr().out
    assert f"{day}: code: written by code because the month's spend could not be read; cost $0.0000" in said
    assert "| month total could not be read: JSONDecodeError: " in said
    assert f"::error::the {day} brief needs a person: " in said
    assert "unreachable" not in said
    assert s.brief_state(day)["usage"][-1]["fallback_reason"] == "guard_unread"


def _cli_dry_run(monkeypatch, tmp_path, day):
    """`write DAY --dry-run --reports R` as the manual task runs it with the send box off: no key, and the API
    library cannot even be imported."""
    import sys

    from mca import cli

    monkeypatch.setitem(sys.modules, "anthropic", None)
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    for k in ("DATABASE_URL", "ANTHROPIC_API_KEY", "MCA_EXPLAINERS", "GITHUB_STEP_SUMMARY"):
        monkeypatch.delenv(k, raising=False)
    return cli.main(["write", day, "--dry-run", "--reports", str(tmp_path / "reports")])


def test_the_dry_run_prints_the_month_total_the_nightly_reads_with_its_parts(monkeypatch, tmp_path, crash, capsys):
    """The planner, 2026-12-10: a free, read-only look at the total the nightly's guard will read."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    now = pd.Timestamp.now(tz="UTC")
    s.record_usage(day, nightly.usage_entry("model", now) | {"cost_usd": 1.25})
    s.record_usage(day, nightly.usage_entry("code", now, run="cases") | {"cost_usd": 0.5})
    (tmp_path / "case_studies.json").write_text(json.dumps({"NVDA|2024-01-02": {"cost_usd": 0.75,
                                                                                "researched_at": now.isoformat()}}))
    assert s.total_month_spend() == pytest.approx(2.0)
    assert _cli_dry_run(monkeypatch, tmp_path, day) == 0
    said = capsys.readouterr().out
    assert ("month total $2.0000, what the nightly's guard reads: usage entries $1.7500 (research runs among them "
            "$0.5000), research tables $0.7500, morning editions $0.0000, chat $0.0000") in said
    assert "sent nothing" in said


def test_the_dry_run_says_plainly_when_the_month_total_cannot_be_read(monkeypatch, tmp_path, crash, capsys):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    _unreadable_month(tmp_path)
    before = s.brief_state(day)
    assert _cli_dry_run(monkeypatch, tmp_path, day) == 0
    said = capsys.readouterr().out
    assert "| month total could not be read: JSONDecodeError: " in said
    assert "the nightly would write code's brief (guard_unread) and send nothing; this dry run goes on at $0.00" in said
    assert "month total $" not in said
    assert s.brief_state(day) == before   # read-only


# Send parity (2026-12-10): by hand, write --send sends what the nightly sends and guards as it does.
def _cli_send(monkeypatch, tmp_path, day, client):
    """`write DAY --send` as the manual task runs it (the send box: MCA_WRITER_SEND and the key); only the API client
    is a fake."""
    import anthropic

    from mca import cli

    monkeypatch.setattr(anthropic, "Anthropic", lambda **kw: client())
    for k, v in {"MCA_WRITER_SEND": "1", "ANTHROPIC_API_KEY": "sk-test-not-a-key",
                 "MCA_CACHE_DIR": str(tmp_path)}.items():
        monkeypatch.setenv(k, v)
    for k in ("DATABASE_URL", "GITHUB_STEP_SUMMARY", "MCA_EXPLAINERS"):
        monkeypatch.delenv(k, raising=False)
    return cli.main(["write", day, "--send", "--reports", str(tmp_path / "reports")])


def test_by_hand_send_makes_the_same_requests_as_the_nightly(monkeypatch, tmp_path, crash, capsys):
    """Item 1: one pack, two stores, the same switches; every request each path makes, word for word."""
    day = str(crash.date.date())
    clients = {}
    for path in ("nightly", "send"):
        root = tmp_path / path
        pack = _saved(root, crash).load_pack(day)
        fake = clients[path] = _client(pack)
        monkeypatch.delenv("MCA_EXPLAINERS", raising=False)
        if path == "nightly":
            assert _cli_nightly_force(monkeypatch, root, day, lambda f=fake: f) == 0
        else:
            assert _cli_send(monkeypatch, root, day, lambda f=fake: f) == 0
    capsys.readouterr()
    assert clients["send"].sent and clients["send"].sent == clients["nightly"].sent
    assert clients["send"].counted == clients["nightly"].counted
    run = json.loads((tmp_path / "send" / "reports" / f"writer-run-{day}.json").read_text())
    assert run["version"] == nightly.writer.VERSION_GIST


def test_by_hand_send_stops_when_the_month_total_cannot_be_read(monkeypatch, tmp_path, crash, capsys):
    """Item 2: the total the nightly reads; one that cannot be read sends nothing, records nothing, exits 2."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    _unreadable_month(tmp_path)
    assert _cli_send(monkeypatch, tmp_path, day, lambda: pytest.fail("no client")) == 2
    said = capsys.readouterr().out
    assert "| month total could not be read: JSONDecodeError: " in said
    assert f"::error::{day}: the month's spend could not be read, so the month guard cannot run. Nothing sent." in said
    assert s.brief_state(day) is None and not (tmp_path / "reports" / f"writer-run-{day}.json").exists()


def test_by_hand_send_says_why_each_draft_was_refused(monkeypatch, tmp_path, crash, capsys):
    """Item 3: the nightly's refused lines, through the log helper."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
    two_bad = lambda: FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]), _msg([_text(json.dumps(bad))])])
    assert _cli_send(monkeypatch, tmp_path, day, two_bad) == 1
    said = capsys.readouterr().out.splitlines()
    refused = [x for x in said if "refused by the checks" in x]
    assert [x.split(":")[0] for x in refused] == ["| attempt 1 refused by the checks", "| attempt 2 refused by the checks"]
    assert all(x.startswith("| ") for x in said[said.index(refused[0]):])


def _set_render(store, day, **fields):
    """Change fields of the stored render, as each store keeps it (a None value removes the field)."""
    d = str(pd.Timestamp(day).date())
    if isinstance(store, st.CacheStore):
        path = store.root / "results" / f"{d}.brief.json"
        b = json.loads(path.read_text())
        b["rendered"] = {k: v for k, v in {**b["rendered"], **fields}.items() if v is not None}
        path.write_text(json.dumps(b))
        return
    with store.conn.cursor() as cur:
        cur.execute("select rendered from briefs where date = %s", (d,))
        r = cur.fetchone()[0]
        r = {k: v for k, v in {**(r if isinstance(r, dict) else json.loads(r)), **fields}.items() if v is not None}
        cur.execute("update briefs set rendered = %s::jsonb where date = %s", (json.dumps(r), d))
    store.conn.commit()


def check_the_force_guard_reads_the_stored_render(store, day, pack):
    """Item 4, the same answers from either store (the planner, 2026-12-10: say what each returns, refuse in
    doubt). The usage list no longer decides."""
    from mca import cli

    guard = lambda: cli._model_wrote_stored_brief(store, day)
    assert store.stored_render_head(day) is None and not guard()                      # no brief: allowed
    nightly._save(store, day, nightly.fallback_draft(pack, "failed"), "code",
                  nightly.usage_entry("code", "2026-12-02T23:30:00Z", reason="failed"))
    h = store.stored_pack_hash(day)
    assert store.stored_render_head(day) == {"written_by": "code", "pack_hash": h, "stored_pack_hash": h}
    assert not guard()                                                                # code's: allowed
    store.record_usage(day, nightly.usage_entry("model", "2026-12-03T15:00:00Z", run="manual") | {"cost_usd": 1.0})
    assert not guard()    # (a) a by-hand --send entry over code's brief: still code's brief (it was refused before)
    nightly._save(store, day, {**sample_draft(pack), "written_by": "model"}, "model",
                  nightly.usage_entry("model", "2026-12-03T23:30:00Z") | {"cost_usd": 1.0})
    assert store.stored_render_head(day) == {"written_by": "model", "pack_hash": h, "stored_pack_hash": h}
    assert guard()                                                                    # the model's: refused
    store.record_usage(day, nightly.usage_entry("code", "2026-12-04T00:30:00Z", reason="unreachable"))
    assert guard()    # (b) code's entry over the model's brief (a save that failed after it): still refused
    _set_render(store, day, pack_hash="0" * 64)
    assert not guard()    # the model's render of an earlier pack, which the page does not show: allowed
    _set_render(store, day, pack_hash=None)
    assert guard()        # a model render that does not say its pack: refused (in doubt)
    _set_render(store, day, pack_hash=h, written_by=None)
    assert store.stored_render_head(day)["written_by"] is None and guard()   # does not say who wrote it: refused


def test_the_force_guard_reads_the_stored_render_on_the_file_store(tmp_path, crash):
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    check_the_force_guard_reads_the_stored_render(s, day, s.load_pack(day))


def test_by_hand_force_after_a_manual_entry_over_codes_brief_writes_the_day(monkeypatch, tmp_path, crash, capsys):
    """Item 4 (a) end to end: today a manual --send entry ("model") over code's brief makes --nightly --force refuse
    (probe-confirmed); now it writes the day."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
    assert nightly.run(s, day, lambda: FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]),
                                                    _msg([_text(json.dumps(bad))])]),
                       now="2026-12-02T23:30:00Z")["usage"]["fallback_reason"] == "failed"
    s.record_usage(day, nightly.usage_entry("model", "2026-12-03T15:00:00Z", run="manual") | {"cost_usd": 1.0})
    assert _cli_nightly_force(monkeypatch, tmp_path, day, lambda: _client(pack)) == 0
    capsys.readouterr()
    assert s.stored_render_head(day)["written_by"] == "model"


def test_by_hand_force_never_replaces_a_model_brief_under_a_code_entry(monkeypatch, tmp_path, crash, capsys):
    """Item 4 (b) end to end: a model brief whose last entry is code's (nightly._save records the entry, then the save
    fails: "unsaved") is still refused, before any call."""
    s = _saved(tmp_path, crash)
    day = str(crash.date.date())
    pack = s.load_pack(day)
    assert nightly.run(s, day, lambda: _client(pack), now="2026-12-02T23:30:00Z")["action"] == "model"
    s.record_usage(day, nightly.usage_entry("code", "2026-12-03T00:30:00Z", reason="unreachable"))
    before = s.brief_state(day)
    assert _cli_nightly_force(monkeypatch, tmp_path, day, lambda: pytest.fail("no call on a model-written day")) == 1
    assert "written by the model" in capsys.readouterr().out
    assert s.brief_state(day) == before
