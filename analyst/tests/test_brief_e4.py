"""Stage 2, step E4: brief-draft/5 behind the MCA_EXPLAINERS switch, with its own search budget and cost, a /4
fallback when explainers would pass the stops, and the page's values stored with the brief."""

import copy
import json
from types import SimpleNamespace as NS

import pytest
from test_send import FakeClient, _msg, _Stream, _text

from mca import store as st
from mca.brief import cost, nightly, send, writer
from mca.brief.sample import EXAMPLE_SOURCE, sample_draft
from mca.brief.schema import VERSION_EXPLAINERS, VERSION_GIST

PASSAGE = "Economists polled by the agency expected core prices to rise 0.3% in October, the same as in September."
CONSENSUS = {"value": 0.3, "units": "% m/m", "source": 1, "quote": "expected core prices to rise 0.3% in October"}


def _explainers(n_extra=0):
    cpi = {"id": "cpi-x", "event_key": "CPI", "kind": "release", "status": "pass",
           "expectations": {"basis": "proxy", "units": "% m/m", "surprise": 0.1, "size": 1.0},
           "direction": {"word": "above"}, "guard": None,
           "outcome": {"headline": "CPILFESL", "rows": [{"series": "CPILFESL", "first_print": 0.4}]},
           "chain": {"steps": [{"text": "yields rise", "instrument": "DGS2", "sign": 1, "observed": {"swings": 1.5}}]}}
    extra = [{"id": f"earn-{i}", "event_key": f"EARNINGS:X{i}", "kind": "earnings", "status": "pass"}
             for i in range(n_extra)]
    return {"items": [cpi, *extra, {"id": "new-x", "event_key": "NEW", "kind": "release", "status": "withheld"}]}


@pytest.fixture
def crash(day_results, plants):
    return day_results[plants.chip_crash]


@pytest.fixture
def pack(crash):
    p = json.loads(json.dumps(crash.data_pack()))
    p["event_explainers"] = _explainers()
    return p


def test_the_switch_reads_on_only():
    assert not nightly.explainers_enabled({}) and not nightly.explainers_enabled({"MCA_EXPLAINERS": "1"})
    assert nightly.explainers_enabled({"MCA_EXPLAINERS": "on"}) and nightly.explainers_enabled({"MCA_EXPLAINERS": " ON "})


def test_off_the_requests_are_exactly_the_brief_draft_4_ones(pack):
    bare = {k: v for k, v in pack.items() if k != "event_explainers"}
    off, before = writer.build_requests(pack, gist=True), writer.build_requests(bare, gist=True)
    assert off["version"] == VERSION_GIST and off["explainers"] == []
    assert [c["body"] for c in off["calls"]] == [c["body"] for c in before["calls"]]
    assert "event_explainers" not in json.dumps([c["body"] for c in off["calls"]])
    # Asked for, but no explainer passed code's checks: /4 as well.
    none = copy.deepcopy(pack)
    none["event_explainers"]["items"] = [i for i in none["event_explainers"]["items"] if i["status"] != "pass"]
    assert writer.build_requests(none, gist=True, explainers=True)["version"] == VERSION_GIST


def test_on_the_research_reads_the_explainers_with_three_searches_each_up_to_thirty(pack):
    on, off = writer.build_requests(pack, explainers=True), writer.build_requests(pack, gist=True)
    n = len(pack["cards"])
    research, write = (c["body"] for c in on["calls"])
    assert on["version"] == VERSION_EXPLAINERS and on["explainers"] == ["cpi-x"]
    assert research["tools"][0]["max_uses"] == 2 * n + 2 + 3 and on["search_cap"]["used"] == 2 * n + 2 + 3
    assert writer.RESEARCH_EXPLAINERS in research["system"][0]["text"]
    assert '"event_explainers"' in research["messages"][0]["content"][0]["text"] and "cpi-x" in research["messages"][0]["content"][1]["text"]
    assert writer.WRITER_EXPLAINERS in write["system"][0]["text"]
    assert '"event_explainers"' in write["messages"][0]["content"][0]["text"]
    assert "explainers" in write["output_config"]["format"]["schema"]["properties"]
    assert write["messages"][0]["content"][-1]["text"].startswith(f"Write the draft brief ({VERSION_EXPLAINERS})")
    e_on, e_off = cost.estimate(on, writer.MODEL), cost.estimate(off, writer.MODEL)
    assert e_on["explainers"] == 1 and e_on["high"]["usd"]["total"] > e_off["high"]["usd"]["total"]
    many = copy.deepcopy(pack)
    many["event_explainers"] = _explainers(n_extra=12)
    assert writer.build_requests(many, explainers=True)["calls"][0]["body"]["tools"][0]["max_uses"] == 30


def test_explainers_that_would_pass_the_stops_are_left_out_and_the_day_gets_its_brief_draft_4(pack):
    h5 = cost.estimate(writer.build_requests(pack, explainers=True), writer.MODEL)["high"]["usd"]["total"]
    h4 = cost.estimate(writer.build_requests(pack, gist=True), writer.MODEL)["high"]["usd"]["total"]
    assert h4 < h5 <= cost.DAILY_CAP_USD
    req, _, pl = send.plan_requests(pack, 0.0, explainers=True)
    assert req["version"] == VERSION_EXPLAINERS and pl["send"] and req["explainers_plan"]["used"]
    mtd = cost.MONTHLY_GUARD_USD - (h4 + h5) / 2                     # /4 fits the month, /5 does not
    req, _, pl = send.plan_requests(pack, mtd, explainers=True)
    ep = req["explainers_plan"]
    assert req["version"] == VERSION_GIST and pl["send"] and not ep["used"] and ep["possible"]
    assert ep["why"].startswith("explainers left out:") and "monthly guard" in ep["why"]
    # Off: the plan is the /4 one, and says nothing about explainers.
    req, _, _ = send.plan_requests(pack, 0.0, gist=True)
    assert req["version"] == VERSION_GIST and req["explainers_plan"] == {"asked": False, "possible": False,
                                                                         "used": False, "why": None}


def _draft(pack):
    d = sample_draft(pack, example_source=True)
    card = pack["cards"][0]["id"]
    d["sources"] = [{k: v for k, v in s.items() if k != "synthetic"}
                    | {"gist": "New export rules for advanced chips were announced the evening before.",
                       "about": [card, "cpi-x"]} for s in d["sources"]]
    d["explainers"] = [{"event": "cpi-x", "consensus": CONSENSUS, "guidance": None, "fomc_tone": None,
                        "what_happened": "Core prices rose faster than forecasters expected {{source:1}}.",
                        "why_it_mattered": "It kept the question of rate cuts open {{source:1}}."}]
    return d


def _research(url):
    search = NS(type="server_tool_use", name="web_search", id="s1", input={"query": "core CPI October consensus"})
    result = NS(type="web_search_tool_result", tool_use_id="s1",
                content=[NS(url=url, title="Export rules", page_age="2 hours ago")])
    paused = _msg([search, result], stop="pause_turn", server_tool_use={"web_search_requests": 1})
    cite = NS(type="web_search_result_location", url=url, cited_text=PASSAGE)
    done = _msg([NS(type="text", text="cpi-x: forecasters expected 0.3%.", citations=[cite])])
    return [paused, done]


class _CheckedClient(FakeClient):
    """The fake client, and after the replies run out, the independent check's answer to the items it was sent:
    every claim supported, no paragraph flagged."""

    def _stream(self, **kw):
        if self.replies:
            return super()._stream(**kw)
        self.sent.append(kw)
        items = json.loads(kw["messages"][0]["content"].removeprefix("<items>\n").removesuffix("\n</items>"))
        body = {"claims": [{"id": c["id"], "verdict": "supported"} for c in items["claims"]],
                "paragraphs": [{"id": p["id"], "compares_with_expectation": False, "contradicts_direction": False}
                               for p in items["paragraphs"]]}
        return _Stream(_msg([_text(json.dumps(body))], model="claude-haiku-5-5", input_tokens=900, output_tokens=200))


@pytest.mark.parametrize("on", [True, False])
def test_the_nightly_writer_stores_brief_draft_5_with_the_pages_values_or_draft_4_when_off(tmp_path, crash, on):
    crash.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(crash, "report")
    day = str(crash.date.date())
    path = tmp_path / "results" / f"{day}.json"
    stored = json.loads(path.read_text())
    stored["event_explainers"] = _explainers()
    path.write_text(json.dumps(stored))
    pack = s.load_pack(day)
    draft = _draft(pack) if on else sample_draft(pack)
    client = _CheckedClient([*_research(EXAMPLE_SOURCE["url"]), _msg([_text(json.dumps(draft))])])
    out = nightly.run(s, day, lambda: client, now="2026-12-02T23:30:00Z", explainers=on)
    assert out["action"] == "model" and out["ok"], (out.get("usage", {}).get("fallback_reason"), out.get("error"), [a.get("problems") for a in (out.get("result") or {}).get("write", {}).get("attempts", [])])
    research, write = client.sent[0], client.sent[2]
    brief = json.loads((tmp_path / "results" / f"{day}.brief.json").read_text())
    if not on:
        assert brief["draft"]["version"] == VERSION_GIST and "explainers" not in brief["rendered"]
        assert "event_explainers" not in json.dumps(research) + json.dumps(write)
        return
    assert brief["draft"]["version"] == VERSION_EXPLAINERS
    assert out["validator"]["sourced"]["cpi-x"]["consensus"] == CONSENSUS     # found in its passage, then checked
    assert len(client.sent) == 4 and client.sent[3]["model"] == "claude-haiku-5-5"
    assert out["validator"]["verifier"]["ok"]
    code = brief["rendered"]["explainers"][0]["code"]
    assert code["basis"] == "consensus" and code["direction"]["word"] == "above"
    assert out["result"]["explainers_plan"]["used"] and out["result"]["version"] == VERSION_EXPLAINERS


def test_the_write_dry_run_shows_the_plan_and_estimate_when_on(tmp_path, pack, monkeypatch, capsys):
    from mca import cli

    p = tmp_path / "pack.json"
    p.write_text(json.dumps(pack))
    monkeypatch.setenv("MCA_EXPLAINERS", "on")
    a = NS(send=False, nightly=False, dry_run=True, pack=str(p), dates=[pack["date"]], recompute=False,
           reports=str(tmp_path / "reports"), model=writer.MODEL)
    assert cli.cmd_write(a, None) == 0
    out = capsys.readouterr().out
    assert "MCA_EXPLAINERS is on" in out and f"{VERSION_EXPLAINERS}; explainers cpi-x" in out and "high" in out
    req = json.loads((tmp_path / "reports" / f"writer-request-{pack['date']}.json").read_text())
    assert req["version"] == VERSION_EXPLAINERS
    assert writer.RESEARCH_EXPLAINERS in req["calls"][0]["body"]["system"][0]["text"]


def test_a_typical_day_with_explainers_stays_within_the_daily_cap(pack):
    """The planner's typical day: 2 releases and 3 company results beside the cards."""
    day = copy.deepcopy(pack)
    day["event_explainers"] = _explainers(n_extra=3)
    day["event_explainers"]["items"].insert(1, {**day["event_explainers"]["items"][0], "id": "jobs-x",
                                                "event_key": "JOBS"})
    req = writer.build_requests(day, explainers=True)
    est = cost.estimate(req, writer.MODEL)
    assert est["explainers"] == 5 and est["high"]["usd"]["total"] <= cost.DAILY_CAP_USD


def test_revalidate_reads_each_stored_brief_with_the_current_validator_and_writes_nothing(tmp_path, crash, capsys):
    from mca import cli

    crash.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(crash, "report")
    day = str(crash.date.date())
    s.save_brief(day, sample_draft(s.load_pack(day)))
    path = tmp_path / "results" / f"{day}.brief.json"
    stored = json.loads(path.read_text())
    stored["draft"]["summary"] += " Core inflation came in hotter than expected."
    path.write_text(json.dumps(stored))
    before = {p.name: p.read_bytes() for p in (tmp_path / "results").iterdir()}
    assert cli.cmd_revalidate(NS(dates=[day, "2001-01-02"]), NS(database_url=None, cache_dir=str(tmp_path))) == 0
    out = capsys.readouterr().out
    assert f"=== {day}: " in out and "NOT OK" in out and "+ [expectation_words] summary:" in out
    assert "sentence: Core inflation came in hotter than expected." in out
    assert "=== 2001-01-02: no stored draft" in out and "nothing was written" in out
    assert {p.name: p.read_bytes() for p in (tmp_path / "results").iterdir()} == before   # read-only


def test_the_manual_revalidate_task_never_gets_the_model_key():
    from pathlib import Path

    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    assert ("gkg, revalidate, retime, boards, library-versions, firstprints, industry-history, probe-industries, "
            "macro-history]"
            in wf)
    key = next(line for line in wf.splitlines() if "ANTHROPIC_API_KEY:" in line)
    assert "revalidate" not in key and "inputs.task == 'write' && inputs.send" in key
