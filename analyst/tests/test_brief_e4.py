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


SHOW_NOW = "2026-12-10T00:30:00Z"


def _two_briefs(tmp_path, day_results, plants):
    """A model-written day and a code-written day, saved with a usage entry each."""
    import pandas as pd

    s = st.CacheStore(tmp_path)
    model, code = day_results[plants.chip_crash], day_results[plants.volume_spike]
    for r in (model, code):
        r.completeness = {"complete": True, "reasons": []}
        s.save_day(r, "report")
    dm, dc = str(model.date.date()), str(code.date.date())
    now = pd.Timestamp(SHOW_NOW)
    s.save_brief(dm, sample_draft(s.load_pack(dm)), usage={**nightly.usage_entry("model", now), "cost_usd": 1.25})
    s.save_brief(dc, nightly.fallback_draft(s.load_pack(dc), "failed"),
                 usage=nightly.usage_entry("code", now, reason="failed"))
    return s, dm, dc


def test_revalidate_without_show_prints_exactly_what_it_printed_before_show_existed(tmp_path, day_results, plants,
                                                                                    capsys):
    from mca import cli

    _s, dm, dc = _two_briefs(tmp_path, day_results, plants)
    capsys.readouterr()
    before_show = (   # captured from the code before --show, byte for byte
        f"\n=== {dm}: brief-draft/3, written by the model; stored status validated, 0 stored error(s)\n"
        "  now: OK, 0 error(s)\n"
        f"\n=== {dc}: brief-draft/3, written by code; stored status validated, 0 stored error(s)\n"
        "  now: OK, 0 error(s)\n"
        "\n=== 2001-01-02: no stored draft\n"
        "\n(+ marks an error the stored validator did not have; nothing was written)\n")
    # U1b adds a warning count after each day's errors and a total by rule before the closing line; every line
    # printed before is still printed, byte for byte and in the same order.
    u1b = ("  0 warning(s)\n", "\nwarnings by rule, all days read: none\n")
    for a in (NS(dates=[dm, dc, "2001-01-02"]), NS(dates=[dm, dc, "2001-01-02"], show=False, field=None)):
        assert cli.cmd_revalidate(a, NS(database_url=None, cache_dir=str(tmp_path))) == 0
        out = capsys.readouterr().out
        assert out == (
            f"\n=== {dm}: brief-draft/3, written by the model; stored status validated, 0 stored error(s)\n"
            "  now: OK, 0 error(s)\n"
            "  0 warning(s)\n"
            f"\n=== {dc}: brief-draft/3, written by code; stored status validated, 0 stored error(s)\n"
            "  now: OK, 0 error(s)\n"
            "  0 warning(s)\n"
            "\n=== 2001-01-02: no stored draft\n"
            "\nwarnings by rule, all days read: none\n"
            "\n(+ marks an error the stored validator did not have; nothing was written)\n")
        assert out.replace(u1b[0], "").replace(u1b[1], "") == before_show


def test_revalidate_show_prints_each_stored_brief_as_stored_and_writes_nothing(tmp_path, day_results, plants,
                                                                               capsys):
    from mca import cli
    from mca.brief.render import _t

    _s, dm, dc = _two_briefs(tmp_path, day_results, plants)
    before = {p.name: p.read_bytes() for p in (tmp_path / "results").iterdir()}
    stored = {d: json.loads((tmp_path / "results" / f"{d}.brief.json").read_text()) for d in (dm, dc)}
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[dm, dc, "2001-01-02"], show=True, field=None),
                              NS(database_url=None, cache_dir=str(tmp_path))) == 0
    out = capsys.readouterr().out
    lines = out.splitlines()
    assert all(line.startswith("|") for line in lines)
    assert (f"| === {dm}: status validated, written by model, validator ok True, "
            "rendered from the pack stored now") in lines
    assert (f"| === {dc}: status validated, written by code, fallback reason failed, validator ok True, "
            "rendered from the pack stored now") in lines
    for d in (dm, dc):
        r = stored[d]["rendered"]
        assert f"| headline: {_t(r['headline'])}" in lines and f"| summary: {_t(r['summary'])}" in lines
        for i, c in enumerate(r["cards"], 1):
            assert f"| card {i} {c['id']} title: {_t(c['title'])}" in lines
            assert f"| card {i} {c['id']} what_happened: {_t(c['what_happened'])}" in lines
            assert f"| card {i} {c['id']} basis: {c['basis_text']}" in lines
        for i, src in enumerate(r["sources"], 1):
            assert f"| source {i}: {src['url']}" in lines
    assert (f"| usage 1: at {SHOW_NOW.replace('Z', '+00:00')}, run nightly, written by model, cost_usd 1.25, "
            "reservation -, settles -") in lines
    assert "| 2001-01-02: no stored brief" in lines and lines[-1].startswith("| (read-only")
    assert '"draft"' not in out and "data_pack" not in out and "lead_facts" not in out   # never the draft or pack
    assert {p.name: p.read_bytes() for p in (tmp_path / "results").iterdir()} == before   # read-only
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[dm], show=True, field="sources"),
                              NS(database_url=None, cache_dir=str(tmp_path))) == 0
    only = capsys.readouterr().out.splitlines()
    assert not [x for x in only if x.startswith(("| headline", "| summary", "| card", "| watch_next"))]
    assert [x for x in only if x.startswith("| source ")] == [
        f"| source {i}: {src['url']}" for i, src in enumerate(stored[dm]["rendered"]["sources"], 1)]


def _no_runner_line(out: str) -> list[str]:
    """Every physical line of `out` (split as the runner does, and wider) starts with the marker, and no control
    character but tab is left in it. Returns the lines."""
    import re

    lines = out.splitlines()
    assert lines and all(x.startswith("| ") for x in lines), [x for x in lines if not x.startswith("| ")]
    assert not [x for x in out.replace("\r", "\n").split("\n") if x and not x.startswith("| ")]
    assert not re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", out.replace("\n", ""))
    return lines


def test_revalidate_show_cannot_print_a_line_the_runner_reads_as_a_command(tmp_path, day_results, plants, capsys):
    from mca import cli

    _s, dm, _dc = _two_briefs(tmp_path, day_results, plants)
    path = tmp_path / "results" / f"{dm}.brief.json"
    b = json.loads(path.read_text())
    b["rendered"]["headline"] = [{"text": "x\n::error::y"}]
    b["rendered"]["summary"] = [{"text": "fine\n::add-mask::x\r::warning::y\r\n  ::group::z\u2028::notice::w"
                                         "\u2029::debug::v\x85::stop-commands::t"}]
    b["rendered"]["watch_next"] = [{"text": "  ::error::leading spaces"}]
    b["rendered"]["cards"][0]["title"] = [{"text": "ok\x1b[2K\x1b[1Afake line\x00end\x9b"}]
    b["rendered"]["sources"] = [{"url": "https://example.com/a\r::warning::z"}]
    b["usage"][0]["written_by"] = "x\n::error::y"
    b["usage"][0]["run"] = "nightly\r::error::from usage"
    path.write_text(json.dumps(b))
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[dm], show=True, field=None),
                              NS(database_url=None, cache_dir=str(tmp_path))) == 0
    lines = _no_runner_line(capsys.readouterr().out)
    assert ["| headline: x", "|   ::error::y"] == lines[1:3]
    i = lines.index("| summary: fine")
    assert lines[i:i + 7] == ["| summary: fine", "|   ::add-mask::x", "|   ::warning::y", "|     ::group::z",
                              "|   ::notice::w", "|   ::debug::v", "|   ::stop-commands::t"]
    assert "| watch_next:   ::error::leading spaces" in lines
    card = b["rendered"]["cards"][0]["id"]
    assert f"| card 1 {card} title: ok\\x1b[2K\\x1b[1Afake line\\x00end\\x9b" in lines
    assert ["| source 1: https://example.com/a", "|   ::warning::z"] == \
        lines[lines.index("| source 1: https://example.com/a"):lines.index("| source 1: https://example.com/a") + 2]
    assert [x for x in lines if x.startswith("| usage 1")] == ["| usage 1: at 2026-12-10T00:30:00+00:00, run nightly"]
    assert "|   ::error::from usage, written by x" in lines and "|   ::error::y, cost_usd 1.25, reservation -, " \
        "settles -" in lines


def test_plain_revalidate_marks_the_stored_text_it_prints_and_nothing_else(tmp_path, crash, capsys):
    """Plain revalidate's error and `sentence:` lines are the model's stored text, so they carry the marker
    (the planner, 15:29Z: byte-identical except these lines); the header, `now:` and closing lines are unchanged."""
    from mca import cli

    crash.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(crash, "report")
    day = str(crash.date.date())
    s.save_brief(day, sample_draft(s.load_pack(day)))
    path = tmp_path / "results" / f"{day}.brief.json"
    stored = json.loads(path.read_text())
    stored["draft"]["summary"] += " Core inflation came in hotter than expected\n::error::y and \x1b[2Kmore."
    path.write_text(json.dumps(stored))
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[day]), NS(database_url=None, cache_dir=str(tmp_path))) == 0
    out = capsys.readouterr().out
    assert not [x for x in out.replace("\r", "\n").split("\n") if x.lstrip().startswith("::")]
    marked = [x for x in out.splitlines() if x.startswith("| ")]
    assert marked and _no_runner_line("\n".join(marked) + "\n")
    assert any(x.startswith("|   + [expectation_words] summary:") for x in marked)
    assert any(x.startswith("|       sentence: ") for x in marked) and "|   ::error::y and \\x1b[2Kmore." in marked
    rest = [x for x in out.splitlines() if not x.startswith("| ")]
    assert rest[:2] == ["", (f"=== {day}: brief-draft/3, written by the model; stored status validated, "
                             "0 stored error(s)")]
    assert rest[2].startswith("  now: NOT OK, ") and rest[-2:] == [
        "", "(+ marks an error the stored validator did not have; nothing was written)"]


def _stored_with_watch_next(tmp_path, crash, sentence):
    """A stored day whose draft's watch_next is a pack fact and then `sentence`, beside it."""
    crash.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(crash, "report")
    day = str(crash.date.date())
    s.save_brief(day, sample_draft(s.load_pack(day)))
    path = tmp_path / "results" / f"{day}.brief.json"
    stored = json.loads(path.read_text())
    stored["draft"]["watch_next"] = "{{fact:pack.glance.SPY.move}}. " + sentence
    path.write_text(json.dumps(stored))
    return day


def test_revalidate_prints_each_warning_and_the_total_by_rule(tmp_path, crash, capsys):
    """U1b: a stored day with a warning (U1's no_verb, a 10-word sentence beside a fact) prints it after the
    errors, marked as stored text, with its sentence; OK is unchanged; the total by rule counts it."""
    from mca import cli

    sentence = "Markets expect the Fed to raise rates at that decision."   # logged 12-08, no verb found, 10 words
    day = _stored_with_watch_next(tmp_path, crash, sentence)
    before = {p.name: p.read_bytes() for p in (tmp_path / "results").iterdir()}
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[day, "2001-01-02"]), NS(database_url=None, cache_dir=str(tmp_path))) == 0
    out = capsys.readouterr().out
    lines = out.splitlines()
    assert "  now: OK, 0 error(s)" in lines and "  1 warning(s)" in lines   # a warning never changes OK
    i = lines.index("  1 warning(s)")
    assert lines[i + 1] == ("|     warning [no_verb] watch_next: “Markets expect the Fed to raise rates at that "
                            "decision.” has no verb found (10 words): check it says its own thing in full")
    assert lines[i + 2] == f"|       sentence: {sentence}"
    assert lines[-3:] == ["warnings by rule, all days read: no_verb 1", "",
                          "(+ marks an error the stored validator did not have; nothing was written)"]
    assert {p.name: p.read_bytes() for p in (tmp_path / "results").iterdir()} == before   # read-only


def test_revalidate_warning_lines_cannot_print_a_line_the_runner_reads_as_a_command(tmp_path, crash, capsys):
    from mca import cli

    # A line break ends a sentence for the validator, so the warned sentence holds the escape character and the
    # field's text after it holds the line break: the detail line carries the one, the `sentence:` line the other.
    day = _stored_with_watch_next(tmp_path, crash,
                                  "Markets expect the Fed to raise rates at \x1b[Kthat decision\n::error::y.")
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[day]), NS(database_url=None, cache_dir=str(tmp_path))) == 0
    out = capsys.readouterr().out
    assert not [x for x in out.replace("\r", "\n").split("\n") if x.lstrip().startswith("::")]
    marked = [x for x in out.splitlines() if x.startswith("| ")]
    assert _no_runner_line("\n".join(marked) + "\n")
    assert marked == [
        ("|     warning [no_verb] watch_next: “Markets expect the Fed to raise rates at \\x1b[Kthat decision” has no "
         "verb found (10 words): check it says its own thing in full"),
        "|       sentence: Markets expect the Fed to raise rates at \\x1b[Kthat decision",
        "|   ::error::y."]
    assert "  now: OK, 0 error(s)" in out.splitlines() and "  1 warning(s)" in out.splitlines()
    assert "warnings by rule, all days read: no_verb 1" in out.splitlines()


def test_revalidate_show_a_day_with_usage_but_no_draft_says_so(tmp_path, day_results, plants, capsys):
    from mca import cli

    s = st.CacheStore(tmp_path)
    r = day_results[plants.chip_crash]
    r.completeness = {"complete": True, "reasons": []}
    s.save_day(r, "report")
    d = str(r.date.date())
    s.record_usage(d, {"at": SHOW_NOW, "run": "nightly", "written_by": "reserved", "reservation": "r1",
                       "cost_usd": 2.5})
    capsys.readouterr()
    assert cli.cmd_revalidate(NS(dates=[d], show=True, field=None), NS(database_url=None,
                                                                       cache_dir=str(tmp_path))) == 0
    assert capsys.readouterr().out.splitlines() == [
        f"| === {d}: status None, no draft stored, validator ok None, no render for the pack stored now",
        f"| usage 1: at {SHOW_NOW}, run nightly, written by reserved, cost_usd 2.5, reservation r1, settles -",
        "| (read-only: nothing was written, no model was called)"]


def test_revalidate_field_needs_show(tmp_path, capsys):
    from mca import cli

    assert cli.cmd_revalidate(NS(dates=["2001-01-02"], show=False, field="cards"),
                              NS(database_url=None, cache_dir=str(tmp_path))) == 2
    assert capsys.readouterr().out == "--field needs --show\n"


def test_the_manual_revalidate_task_never_gets_the_model_key():
    from pathlib import Path

    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    assert ("gkg, revalidate, retime, boards, library-versions, first-prints-freeze-check, firstprints, "
            "industry-history, probe-industries, macro-history, morning]"
            in wf)
    key = next(line for line in wf.splitlines() if "ANTHROPIC_API_KEY:" in line)
    assert "revalidate" not in key and "inputs.task == 'write' && inputs.send" in key
