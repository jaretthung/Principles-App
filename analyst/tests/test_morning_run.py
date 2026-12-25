"""mca.morning.run end to end on a CacheStore: no model is called (send's FakeClient answers), and nothing else is
patched: the real pack, request bodies, cost plan, store lock, freshness, validator, removals, check, render and
contract.check run as they do on the runner."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace as NS

import pandas as pd
import pytest
from mca import store as st
from mca.morning import contract as C
from mca.morning import cost, pack, pages
from mca.morning import render as R
from mca.morning import run as M
from mca.morning import stop
from test_send import FakeClient, _msg, _Stream, _text

ROOT = Path(__file__).resolve().parents[2]
DAY, BASIS = "2024-12-04", "2024-12-03"
NOW = pd.Timestamp("2024-12-04T10:10:00Z")          # 05:10 New York
URL = "https://example.com/markets/fed-governor-inflation"
OLD = "https://example.com/2024/12/01/background-on-rates"
FED = ("Fed Governor Smith said on Tuesday evening that inflation was 2.9% in October, a little above the goal. "
       "The comments matter for bond yields, according to the report, because they bear on the path of policy. "
       "Governor Smith spoke at a dinner in Chicago and took no questions after the speech.")
RATES = ("Two-year Treasury yields have risen this quarter as investors priced out rate cuts by the Federal Reserve. "
         "The move began after the September meeting and has gone on through most of the autumn. "
         "Longer yields have moved less, and the gap between the two has narrowed.")
MENU = "Menu\nMarkets\nSubscribe now\n"
ON = {"MCA_WRITER": "on"}


def _store(tmp_path) -> st.CacheStore:
    b = {x["date"]: x for x in json.loads((ROOT / "web" / "fixtures" / "briefs.json").read_text())["briefs"]}[BASIS]
    p = b["data_pack"]
    p["completeness"] = {**(p.get("completeness") or {}), "complete": True}
    (tmp_path / "results").mkdir(parents=True, exist_ok=True)
    (tmp_path / "results" / f"{BASIS}.json").write_text(json.dumps(p))
    (tmp_path / "results" / f"{BASIS}.pack_hash").write_text(b["pack_hash"])
    return st.CacheStore(tmp_path)


def research_reply(page_age="5 hours ago", old_age="December 1, 2024", more=()):
    """As the provider answers this request (the paid probe, 2026-12-25): the searches run from code the model wrote,
    the same one twice, and no text block has a citation."""
    by = {"type": "code_execution_20260120", "tool_id": "c1"}
    found = [NS(url=URL, title="Fed governor on inflation", page_age=page_age),
             NS(url=OLD, title="Background on rates", page_age=old_age), *more]
    return _msg([
        NS(type="server_tool_use", name="code_execution", id="c1", input={"code": "..."}, caller={"type": "direct"}),
        NS(type="server_tool_use", name="web_search", id="s1", input={"query": "fed governor inflation"}, caller=by),
        NS(type="web_search_tool_result", tool_use_id="s1", content=found, caller=by),
        NS(type="code_execution_tool_result", tool_use_id="c1", content=NS(type="encrypted_code_execution_result")),
        NS(type="server_tool_use", name="web_search", id="s2", input={"query": "Fed governor  inflation"}, caller=by),
        NS(type="web_search_tool_result", tool_use_id="s2", content=found, caller=by),
        NS(type="text", text="A Fed governor spoke on inflation overnight."),
        NS(type="text", text=f"Smith's speech, {URL}, published in the evening."),
    ], model=cost.RESEARCH_MODEL, server_tool_use={"web_search_requests": 2})


def page_reply(text=MENU + FED, at="2024-12-04T10:10:00Z", **usage):
    return _msg([NS(type="server_tool_use", name="web_fetch", id="f1", input={"url": "x"}),
                 NS(type="web_fetch_tool_result", tool_use_id="f1", content=NS(
                     type="web_fetch_result", url="x", retrieved_at=at, content=NS(
                         type="document", source=NS(type="text", media_type="text/plain", data=text)))),
                 _text("done")], model=pages.READ_MODEL, input_tokens=3300, output_tokens=60, **usage)


def refused_page(code="url_not_accessible"):
    return _msg([NS(type="web_fetch_tool_result", tool_use_id="f1",
                    content=NS(type="web_fetch_tool_result_error", error_code=code)), _text("I could not open it.")],
                stop="max_tokens", model=pages.READ_MODEL)


def read_replies():
    """The research and its two pages, read in the notes' order."""
    return [research_reply(), page_reply(), page_reply(MENU + RATES)]


HTML = {"ok": True, "type": "html", "status": 200, "asked": ["HEAD"]}


def draft(**over):
    d = {
        "opener": ["A Fed governor spoke about inflation overnight {{source:1}}."],
        "stories": [{
            "tag": "fed", "headline": "Fed governor speaks on inflation",
            "what_happened": ["Fed Governor Smith said inflation was 2.9% in October {{source:1}}."],
            "why_state": "reported",
            "why": ["The comments bear on the path of policy at the Fed {{source:1}}.",
                    "Two-year Treasury yields have risen this quarter as rate cuts were priced out {{source:2}}."],
            "reading": [], "cause_type": "central_bank", "via": ["rates"],
            "channel": "Expected rates feed through to bond prices.", "moved": ["DGS2"], "principle_ids": [],
            "watch": ""}],
        "quick_hits": [],
        "sources": [{"n": 1, "url": URL, "publisher": "Example Wire", "gist": "A governor's remarks on prices."},
                    {"n": 2, "url": OLD, "publisher": "Example Wire", "gist": "Background on where short yields stood."}],
    }
    d.update(over)
    return d


def write_reply(d):
    return _msg([_text(json.dumps(d))], model=cost.WRITE_MODEL)


def check_reply(verdicts: dict[str, str]):
    return _msg([_text(json.dumps({"items": [{"id": k, "verdict": v} for k, v in verdicts.items()]}))],
                model="claude-haiku-5-5")


SUPPORTED = {"opener[0]": "supported", "stories[0].headline": "supported",
             "stories[0].what_happened[0]": "supported",
             "stories[0].why[0]": "supported", "stories[0].why[1]": "supported"}


def _client(*replies):
    c = FakeClient(list(replies))
    return c, (lambda: c)


def _go(s, factory, **kw):
    kw.setdefault("env", ON)
    kw.setdefault("now", NOW)
    kw.setdefault("check", lambda url: HTML)       # no address is asked in tests
    return M.run(s, DAY, factory, **kw)


def _looked(s) -> None:
    """A person looked at the date's edition and cleared its stop (these runs read two pages, which is too few)."""
    assert stop.clear(s, DAY, NOW)["ok"]


def test_a_model_edition_is_written_checked_and_its_spend_settled(tmp_path):
    s = _store(tmp_path)
    c, f = _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))
    out = _go(s, f)
    assert out["action"] == "model", out
    ed = s.morning_state(DAY)["edition"]
    r = ed["render"]
    assert ed["status"] == "ok" and ed["written_by"] == "model" and C.check(r) == []
    assert [x["url"] for x in r["sources"]] == [URL, OLD]
    assert r["sources"][0]["precision"] == "hour" and r["sources"][1]["background"] is True
    assert r["few_stories_note"] == C.few_stories(1)
    # research, two pages, write, check: five calls; the research call's search cap is the fitted one
    assert [b["model"] for b in c.sent] == [cost.RESEARCH_MODEL, *[pages.READ_MODEL] * 2, cost.WRITE_MODEL,
                                            pages.READ_MODEL]
    assert c.sent[0]["tools"][0]["max_uses"] == out["searches"] <= cost.MORNING_SEARCHES
    rows = s.morning_state(DAY)["usage"]
    assert [x["kind"] for x in rows] == ["reserved", "settled"]
    assert rows[1]["reservation"] == rows[0]["id"] and rows[1]["cost_usd"] == out["spent_usd"] > 0
    assert rows[0]["cost_usd"] == pytest.approx(out["estimate_usd"]["high"], abs=1e-6)
    assert s.morning_spend(NOW) == pytest.approx(out["spent_usd"])


def test_a_model_edition_is_kept_and_force_does_not_lift_the_one_paid_run(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    called = []
    kept = _go(s, lambda: called.append(1))
    assert kept["action"] == "kept" and not called
    _looked(s)
    forced = _go(s, lambda: called.append(1), force=True)
    assert forced["action"] == "kept" and "already holds" in forced["note"] and not called
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved", "settled", "code"]
    assert s.morning_state(DAY)["edition"]["written_by"] == "model"


def test_second_paid_passes_the_lock_and_records_the_replaced_render(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    before = M.render_hash(s.morning_state(DAY)["edition"]["render"])
    _looked(s)
    out = _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1], force=True,
              second_paid=True)
    assert out["action"] == "model"
    rows = s.morning_state(DAY)["usage"]
    assert [(x["kind"], x["second_paid"]) for x in rows] == [("reserved", False), ("settled", False), ("code", False),
                                                            ("reserved", True), ("settled", False)]
    assert rows[4]["entry"]["replaced_render_hash"] == before


def test_a_model_edition_is_never_replaced_by_codes(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    before = s.morning_state(DAY)["edition"]["render"]
    called = []
    off = _go(s, lambda: called.append(1), force=True, env={"MCA_MORNING": "off", "MCA_WRITER": "on"})
    assert off["action"] == "kept" and "morning_off" in off["note"] and not called
    _looked(s)
    failed = _go(s, _client(*read_replies(), *[_msg([], stop="refusal", model=cost.WRITE_MODEL)] * 2)[1],
                 force=True, second_paid=True)
    assert failed["action"] == "kept" and not failed["ok"] and "failed" in failed["note"] and failed["spent_usd"] > 0
    assert s.morning_state(DAY)["edition"]["render"] == before
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved", "settled", "code", "reserved", "settled"]


def test_a_run_that_spent_nothing_is_released_and_retried(tmp_path):
    s = _store(tmp_path)

    def down():
        raise ConnectionError("no route")

    out = _go(s, down)
    assert out["action"] == "code" and out["reason"] == "unreachable" and out["spent_usd"] == 0
    assert s.morning_state(DAY)["edition"]["reason"] == "unreachable"
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved", "released"]
    # a code edition is retried, and the released try frees the next generation of the lock
    again = _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    assert again["action"] == "model"
    rows = s.morning_state(DAY)["usage"]
    assert [(x["kind"], x["gen"]) for x in rows] == [("reserved", 0), ("released", 0), ("reserved", 1),
                                                     ("settled", 1)]


def test_a_spent_run_that_failed_holds_the_date(tmp_path):
    s = _store(tmp_path)
    research_only = [*read_replies(), _msg([], stop="refusal", model=cost.WRITE_MODEL),
                     _msg([], stop="refusal", model=cost.WRITE_MODEL)]
    out = _go(s, _client(*research_only)[1])
    assert out["action"] == "code" and out["reason"] == "failed" and out["spent_usd"] > 0
    _looked(s)
    called = []
    again = _go(s, lambda: called.append(1))
    assert again["action"] == "code" and again["reason"] == "guard" and not called
    assert "already holds" in again["usage"]["error"]


def test_settled_at_zero_does_not_free_the_date(tmp_path):
    s = _store(tmp_path)
    rid = s.record_morning_usage({"date": DAY, "kind": "reserved", "cost_usd": 1.2, "entry": {}})
    s.record_morning_usage({"date": DAY, "kind": "settled", "reservation": rid, "cost_usd": 0, "entry": {}})
    called = []
    out = _go(s, lambda: called.append(1))
    assert out["action"] == "code" and out["reason"] == "guard" and not called


def test_an_unclosed_reservation_holds_the_date_and_counts_at_its_estimate(tmp_path):
    s = _store(tmp_path)
    s.record_morning_usage({"date": DAY, "at": NOW, "kind": "reserved", "cost_usd": 1.25, "entry": {}})
    assert s.morning_spend(NOW) == 1.25 and s.total_month_spend(NOW) == pytest.approx(1.25)
    called = []
    out = _go(s, lambda: called.append(1), second_paid=True)       # an open reservation stops every date's paid run
    assert out["reason"] == "morning_off" and f"{DAY} open" in out["usage"]["error"] and not called


def _withhold(root):
    """The owner's hold, as the runbook's one statement sets it: the column and the render's field together."""
    p = root / "morning" / "briefs.json"
    eds = json.loads(p.read_text())
    eds[DAY]["status"] = eds[DAY]["render"]["status"] = "withheld"
    p.write_text(json.dumps(eds))


def test_a_withheld_edition_is_never_replaced(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    _withhold(tmp_path)
    called = []
    for kw in ({}, {"force": True}, {"force": True, "second_paid": True}):
        out = _go(s, lambda: called.append(1), **kw)
        assert out["action"] == "kept" and "withheld" in out["note"]
    assert not called and s.morning_state(DAY)["edition"]["status"] == "withheld"


def test_a_hold_placed_while_a_run_is_in_its_calls_is_kept(tmp_path):
    """The run reads the stored edition before its calls; the owner withholds it during them. The save keeps the
    hold (store.save_morning's own rule), and the run's spend is still recorded."""
    s = _store(tmp_path)
    _go(s, None, env={"MCA_MORNING": "off", "MCA_WRITER": "on"})          # code's edition, free
    c = FakeClient([*read_replies(), write_reply(draft()), check_reply(SUPPORTED)])

    def factory():
        _withhold(tmp_path)          # after the run's check of the stored edition, before its save
        return c

    out = _go(s, factory)
    assert out["action"] == "kept" and not out["ok"] and "withheld" in out["note"] and len(c.sent) == 5
    ed = s.morning_state(DAY)["edition"]
    assert ed["status"] == "withheld" and ed["written_by"] == "code" and ed["render"]["status"] == "withheld"
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["code", "reserved", "settled"]


def test_the_cache_store_save_keeps_a_hold_and_a_model_edition_against_codes(tmp_path):
    s = _store(tmp_path)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    model = s.morning_state(DAY)["edition"]["render"]
    code = R.code_edition(pack.build(s, DAY, NOW), "guard")
    assert s.save_morning(DAY, code, None, BASIS, None) is False
    assert s.morning_state(DAY)["edition"]["written_by"] == "model"
    assert s.save_morning(DAY, model, None, BASIS, None) is True            # model over model: --force's case
    _withhold(tmp_path)
    assert s.save_morning(DAY, model, None, BASIS, None) is False
    assert s.morning_state(DAY)["edition"]["status"] == "withheld"


BROKEN, REFUSED = object(), object()


class _Broken:
    """A stream that opened (the request was accepted, so it may be billed) and died before its final message."""

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def get_final_message(self):
        raise ConnectionError("connection reset mid-stream")


class _Refused:
    """A request the API refused before any stream opened."""

    def __enter__(self):
        raise RuntimeError("400: the request was refused")

    def __exit__(self, *a):
        return False


class Faulty(FakeClient):
    def _stream(self, **kw):
        self.sent.append(kw)
        r = self.replies.pop(0)
        return _Broken() if r is BROKEN else _Refused() if r is REFUSED else _Stream(r)


def test_a_research_stream_that_dies_mid_call_leaves_the_reservation_open_and_holds_the_date(tmp_path):
    s = _store(tmp_path)
    out = _go(s, lambda: Faulty([BROKEN]))
    assert out["action"] == "code" and out["reason"] == "unreachable" and out["spent_usd"] == 0
    assert "1 call(s) opened a stream that never finished" in out["error"]       # the cli exits 1 on it
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved"]
    assert s.morning_state(DAY)["edition"]["written_by"] == "code"               # the reader still gets one
    assert s.morning_spend(NOW) == pytest.approx(out["estimate_usd"]["high"], abs=1e-6)
    called = []
    again = _go(s, lambda: called.append(1))
    assert again["reason"] == "morning_off" and f"{DAY} open" in again["usage"]["error"] and not called


def test_a_write_stream_that_dies_after_research_was_recorded_leaves_the_reservation_open(tmp_path):
    """The ledger holds research's cost, but the dead call's is unknown: a partly recorded run is not settled."""
    s = _store(tmp_path)
    c = Faulty([*read_replies(), BROKEN])
    out = _go(s, lambda: c)
    assert out["action"] == "code" and out["reason"] == "unreachable" and out["spent_usd"] > 0 and len(c.sent) == 4
    assert f"a reservation for {DAY} is open" in out["error"] and "no date gets a paid edition" in out["error"]
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved"]
    assert s.morning_state(DAY)["edition"]["reason"] == "unreachable"
    called = []
    assert _go(s, lambda: called.append(1))["reason"] == "morning_off" and not called


def test_a_check_stream_that_dies_mid_call_leaves_the_reservation_open(tmp_path):
    s = _store(tmp_path)
    out = _go(s, lambda: Faulty([*read_replies(), write_reply(draft()), BROKEN]))
    assert out["action"] == "code" and out["reason"] == "failed" and out["spent_usd"] > 0   # the check failed closed
    assert f"a reservation for {DAY} is open" in out["error"]
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved"]


def test_a_request_refused_before_its_stream_opened_is_released(tmp_path):
    s = _store(tmp_path)
    out = _go(s, lambda: Faulty([REFUSED]))
    assert out["action"] == "code" and out["reason"] == "unreachable" and "error" not in out
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["reserved", "released"]


@pytest.mark.parametrize(("env", "reason"), [({"MCA_MORNING": "off", "MCA_WRITER": "on"}, "morning_off"),
                                              ({"MCA_WRITER": ""}, "writer_off")])
def test_the_switches_write_a_free_code_edition(tmp_path, env, reason):
    s = _store(tmp_path)
    called = []
    out = _go(s, lambda: called.append(1), env=env)
    assert out["action"] == "code" and out["reason"] == reason and not called
    ed = s.morning_state(DAY)["edition"]
    assert ed["render"]["fallback"] == {"reason": reason, "text": C.REASONS[reason]} and C.check(ed["render"]) == []
    assert [(x["kind"], x["cost_usd"]) for x in s.morning_state(DAY)["usage"]] == [("code", 0)]


def test_over_the_morning_ceiling_code_writes_it_and_nothing_is_reserved(tmp_path):
    s = _store(tmp_path)
    for _ in range(3):   # $34.50 this month already, closed runs on other dates
        d = "2024-12-02"
        rid = s.record_morning_usage({"date": d, "at": NOW, "kind": "reserved", "cost_usd": 11.5,
                                      "second_paid": True, "entry": {}})
        s.record_morning_usage({"date": d, "at": NOW, "kind": "settled", "reservation": rid, "cost_usd": 11.5,
                                "entry": {}})
    called = []
    out = _go(s, lambda: called.append(1))
    assert out["action"] == "code" and out["reason"] == "guard" and not called
    assert "morning ceiling" in out["usage"]["error"]
    assert [x["kind"] for x in s.morning_state(DAY)["usage"]] == ["code"]


def test_a_sentence_that_fails_twice_is_removed_and_the_rest_is_printed(tmp_path):
    s = _store(tmp_path)
    bad = draft()
    bad["stories"][0]["what_happened"].append("Inflation was 3.1% in October {{source:1}}.")   # not in the passage
    c, f = _client(*read_replies(), write_reply(bad), write_reply(bad), check_reply(SUPPORTED))
    out = _go(s, f)
    assert out["action"] == "model"
    assert [x["where"] for x in out["removed"]] == ["stories[0].what_happened[1]"]
    assert "3.1%" not in json.dumps(s.morning_state(DAY)["edition"]["render"])
    assert "3.1%" in c.sent[4]["messages"][0]["content"][-1]["text"]   # the rewrite listed it


def test_the_check_removes_what_it_does_not_find_supported(tmp_path):
    s = _store(tmp_path)
    v = {**SUPPORTED, "stories[0].why[0]": "not_stated"}
    out = _go(s, _client(*read_replies(), write_reply(draft()), check_reply(v))[1])
    assert out["action"] == "model"
    assert [x["where"] for x in out["removed"]] == ["stories[0].why[0]"]
    assert out["removed"][0]["why"].startswith("check: ")


def test_a_story_whose_headline_the_check_does_not_find_supported_is_not_printed(tmp_path):
    """A headline cites nothing, so the check reads it against the pages its what_happened cites, and the story
    goes whole when they do not state it."""
    s = _store(tmp_path)
    d = draft(quick_hits=["Governor Smith spoke at a dinner {{source:1}}."])
    d["stories"].append({**d["stories"][0], "headline": "Fed governor calls for a cut", "why": [],
                         "why_state": "unexplained"})
    v = {**SUPPORTED, "stories[1].what_happened[0]": "supported", "stories[1].headline": "not_stated",
         "quick_hits[0]": "supported"}
    c, f = _client(*read_replies(), write_reply(d), check_reply(v))
    out = _go(s, f)
    assert out["action"] == "model", out
    assert [(x["where"], x["why"].split(":")[0]) for x in out["removed"]] == [("stories[1]", "check")]
    r = s.morning_state(DAY)["edition"]["render"]
    assert [x["headline"] for x in r["stories"]] == ["Fed governor speaks on inflation"]
    sent = c.sent[4]["messages"][0]["content"]
    its = {i["id"]: i for i in json.loads(sent[len("<items>\n"):-len("\n</items>")])["items"]}
    assert its["stories[1].headline"]["text"] == "Fed governor calls for a cut"
    assert its["stories[1].headline"]["passages"] == its["stories[1].what_happened[0]"]["passages"] != []


@pytest.mark.parametrize("headline, rule", [
    ("Oil climbs to a record", "superlative"), ('Oil climbs to a "record"', "superlative"),
    ("Stocks crash on inflation fears", "alarm"), ("Fed governor seems less sure on inflation", "reading_words")])
def test_a_headline_keeps_the_rules_on_words(tmp_path, headline, rule):
    """The same rules as a sentence's, quotation marks no excuse: a headline has no source to check a quote in."""
    s = _store(tmp_path)
    d = draft()
    d["stories"].append({**d["stories"][0], "headline": headline})
    v = {**SUPPORTED, **{k.replace("[0]", "[1]", 1): x for k, x in SUPPORTED.items() if k.startswith("stories")}}
    out = _go(s, _client(*read_replies(), write_reply(d), write_reply(d), check_reply(v))[1])
    assert out["action"] == "model", out
    [gone] = out["removed"]
    assert gone["where"] == "stories[1]" and gone["why"].startswith(f"{rule}: ")


@pytest.mark.parametrize("words, rule", [
    ("The speech by Smith was a record", "superlative"), ("The dinner in Chicago ended in a crash", "alarm"),
    ("The remarks of Smith suggest a slower path", "reading_words")])
def test_a_sentence_keeps_the_rules_on_words(tmp_path, words, rule):
    s = _store(tmp_path)
    d = draft()
    d["stories"][0]["what_happened"].append(words + " {{source:1}}.")
    out = _go(s, _client(*read_replies(), write_reply(d), write_reply(d), check_reply(SUPPORTED))[1])
    [gone] = out["removed"]
    assert gone["where"] == "stories[0].what_happened[1]" and gone["why"].startswith(f"{rule}: ")


def test_nothing_supported_falls_to_code(tmp_path):
    s = _store(tmp_path)
    v = {k: "contradicted" for k in SUPPORTED}
    out = _go(s, _client(*read_replies(), write_reply(draft()), check_reply(v))[1])
    assert out["action"] == "code" and out["reason"] == "failed" and out["spent_usd"] > 0
    assert s.morning_state(DAY)["edition"]["render"]["stories"] == []


def test_a_day_only_source_on_the_cuts_date_cannot_tell_what_happened(tmp_path):
    s = _store(tmp_path)
    c, f = _client(research_reply(page_age="December 3, 2024"), *read_replies()[1:], write_reply(draft()),
                   write_reply(draft()))
    out = _go(s, f)
    assert out["action"] == "code" and out["reason"] == "failed"
    assert len(c.sent) == 5   # research, two pages and two drafts: nothing was left to check
    assert "no story was left" in out["usage"]["error"]


def test_blocked_before_the_migration_and_none_without_a_close(tmp_path):
    class NoTables(st.CacheStore):
        def has_morning_tables(self):
            return False

    _store(tmp_path)
    assert M.run(NoTables(tmp_path), DAY, None, env=ON, now=NOW)["action"] == "blocked"
    empty = st.CacheStore(tmp_path / "empty")
    assert M.run(empty, DAY, None, env=ON, now=NOW)["action"] == "none"


@pytest.mark.parametrize("read", ["total_month_spend", "morning_spend"])
def test_a_month_total_that_cannot_be_read_blocks_the_run(tmp_path, monkeypatch, capsys, read):
    """The planner, 2026-12-24, through the cli: no reservation, no row, no send, exit 1, and one ::error:: line
    that names the error."""
    import sys

    from mca import cli
    from mca.morning import leads

    s = _store(tmp_path / "cache")
    made = []
    monkeypatch.setitem(sys.modules, "anthropic", NS(Anthropic=lambda **k: made.append(1)))
    monkeypatch.setattr(leads, "fetch", lambda *a, **k: [])   # no network in tests
    for k, v in {**ON, "MCA_CACHE_DIR": str(tmp_path / "cache"), "MCA_WRITER_SEND": "1",
                 "ANTHROPIC_API_KEY": "not-a-key"}.items():
        monkeypatch.setenv(k, v)
    for k in ("DATABASE_URL", "MCA_MORNING", "GITHUB_STEP_SUMMARY"):
        monkeypatch.delenv(k, raising=False)

    def unread(self, now=None):
        raise RuntimeError("permission denied for table briefs")

    monkeypatch.setattr(st.CacheStore, read, unread)
    assert cli.main(["morning", "--date", DAY, "--send", "--reports", str(tmp_path / "r")]) == 1
    said = [x for x in capsys.readouterr().out.splitlines() if x.startswith("::error::")]
    want = (f"::error::the {DAY} morning edition needs a person: {DAY}: blocked (the month's spend could not be read: "
            "nothing reserved, written or sent): RuntimeError: permission denied for table briefs")
    assert said == [want]
    assert not made and s.morning_state(DAY) == {"edition": None, "usage": []}


def test_the_dry_run_writes_the_requests_and_sends_nothing(tmp_path):
    s = _store(tmp_path)
    out = M.dry_run(s, DAY, tmp_path / "reports", now=NOW)
    assert out["plan"]["send"] and out["estimate_usd"]["high"] <= cost.MORNING_CAP_USD
    names = sorted(Path(f).name for f in out["files"])
    assert names == [f"morning-{DAY}.{n}.json" for n in ("estimate", "pack", "research_request", "write_request")]
    assert s.morning_state(DAY) == {"edition": None, "usage": []}


def test_the_cli_dry_run_and_its_send_switches(tmp_path, monkeypatch, capsys):
    from mca import cli
    from mca.morning import leads

    _store(tmp_path / "cache")
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(leads, "fetch", lambda *a, **k: [])   # no network in tests
    assert cli.main(["morning", "--date", DAY, "--reports", str(tmp_path / "r")]) == 0
    assert "dry run, nothing sent" in capsys.readouterr().out
    monkeypatch.delenv("MCA_WRITER_SEND", raising=False)
    assert cli.main(["morning", "--date", DAY, "--send"]) == 2
    monkeypatch.setenv("MCA_WRITER_SEND", "1")
    monkeypatch.delenv("MCA_SECOND_PAID", raising=False)
    assert cli.main(["morning", "--date", DAY, "--send", "--second-paid"]) == 2
