import json
from pathlib import Path

import pytest

from mca import cli
from mca.brief import cost, draft_schema, evaluate, writer
from mca.brief.sample import sample_draft


@pytest.fixture(scope="module")
def pack(day_results, plants):
    return day_results[plants.chip_crash].data_pack()


def test_the_writer_module_has_no_way_to_send():
    import ast

    src = Path(writer.__file__).read_text()
    tree = ast.parse(src)
    mods = {n.name.split(".")[0] for x in ast.walk(tree) if isinstance(x, ast.Import) for n in x.names}
    mods |= {x.module.split(".")[0] for x in ast.walk(tree) if isinstance(x, ast.ImportFrom) and x.module}
    assert mods <= {"__future__", "copy", "json", "pathlib", "typing", "render", "schema"}
    assert "environ" not in src   # reads no key


def test_two_calls_research_then_write(pack):
    req = writer.build_requests(pack)
    assert req["dry_run"] and not req["sent"] and req["date"] == pack["date"]
    research, write = (c["body"] for c in req["calls"])
    assert [c["step"] for c in req["calls"]] == ["research", "write"]
    # step 1: the web-search tool, no output schema
    assert research["tools"] == [{"type": "web_search_20260209", "name": "web_search",
                                  "max_uses": min(2 * len(pack["cards"]) + 2, 20)}]
    assert "format" not in research["output_config"]
    # step 2: no tools (no forced tool choice either); the pinned schema through structured outputs
    assert "tools" not in write and "tool_choice" not in write and "tool_choice" not in research
    fmt = write["output_config"]["format"]
    assert fmt["type"] == "json_schema"
    assert fmt["schema"]["properties"]["cards"]["items"]["properties"]["id"]["enum"] == [c["id"] for c in pack["cards"]]
    assert write["messages"][0]["content"][1]["text"] == writer.facts_text(pack)
    assert writer.RESEARCH_NOTES in write["messages"][0]["content"][2]["text"]
    # both carry the pack, compact, and no sampling parameters (refused on the current API version)
    for b in (research, write):
        assert json.loads(b["messages"][0]["content"][0]["text"].split("\n", 1)[1]) == json.loads(json.dumps(pack))
        assert not {"temperature", "top_p", "top_k", "budget_tokens"} & set(json.dumps(b).replace('"', " ").split())
        assert b["thinking"] == {"type": "adaptive"}
    assert all(c["headers"]["anthropic-version"] == "2026-10-21" for c in req["calls"])
    assert req["schema_pinned"] == draft_schema(pack)


def test_api_schema_strips_what_the_subset_refuses_and_lists_it(pack):
    pinned = draft_schema(pack)
    sent = writer.api_schema(pinned)
    text = json.dumps(sent)
    for k in ("minLength", "maxLength", "minItems", "maxItems", "minimum", "oneOf", "$schema", "$id"):
        assert f'"{k}"' not in text
    assert '"anyOf"' in text
    assert all(o.get("additionalProperties") is False for o in _objects(sent))
    kinds = {c["keyword"] for c in writer.client_checks(pinned)}
    assert {"maxLength", "minItems", "maxItems", "minimum", "oneOf"} <= kinds


def _objects(x):
    if isinstance(x, dict):
        if x.get("type") == "object":
            yield x
        for v in x.values():
            yield from _objects(v)
    elif isinstance(x, list):
        for v in x:
            yield from _objects(v)


def test_check_stripped_catches_what_the_api_no_longer_enforces(pack):
    pinned = draft_schema(pack)
    good = sample_draft(pack)
    assert writer.check_stripped(good, pinned) == []
    bad = json.loads(json.dumps(good))
    bad["headline"] = "x" * 241
    bad["cards"] = bad["cards"][:-1]
    bad["cards"][0]["cause_time"] = {"event": "E", "source": 1, "at": "2024-01-01", "precision": "day"}
    probs = writer.check_stripped(bad, pinned)
    assert any("headline" in p and "241 characters" in p for p in probs)
    assert any(p.startswith("$.cards:") and "fewer than" in p for p in probs)
    assert any("cause_time" in p and "not exactly one" in p for p in probs)


def test_dry_run_command_writes_requests_and_cost(tmp_path, pack, capsys):
    pf = tmp_path / "pack.json"
    pf.write_text(json.dumps(pack))
    assert cli.main(["write", pack["date"], "--pack", str(pf)]) == 2           # no --dry-run: refused
    assert cli.main(["write", pack["date"], "--dry-run", "--pack", str(pf), "--reports", str(tmp_path)]) == 0
    req = json.loads((tmp_path / f"writer-request-{pack['date']}.json").read_text())
    assert req["sent"] is False
    out = capsys.readouterr().out
    assert "sent nothing" in out and "WRITER COST PER DAY" in out
    rep = json.loads((tmp_path / "writer-cost.json").read_text())
    assert {r["model"] for r in rep["rows"]} == {"claude-opus-5-5", "claude-sonnet-5-5"}


def test_cost_ranges_are_ordered_and_follow_prices(pack):
    req = writer.build_requests(pack)
    o, s = cost.estimate(req, "claude-opus-5-5"), cost.estimate(req, "claude-sonnet-5-5")
    for r in (o, s):
        assert 0 < r["low"]["usd"]["total"] < r["high"]["usd"]["total"]
        assert r["high"]["tokens_in"] > r["low"]["tokens_in"]
    # same tokens, half the token price; searches cost the same
    assert o["low"]["usd"]["input"] == pytest.approx(2 * s["low"]["usd"]["input"], rel=1e-3)
    assert o["high"]["usd"]["web_search"] == s["high"]["usd"]["web_search"] == pytest.approx(o["max_uses"] / 100)


def test_harness_scores_cards_and_lists_missing_days(pack):
    good = sample_draft(pack, example_source=True)
    typed = sample_draft(pack)
    typed["cards"][0]["what_happened"] = "It fell 7.8% on the day."
    d = pack["date"]
    rep = evaluate.run({d: good}, {d: pack}, {d: {"https://example.com/other"}}, days=[d, "2099-01-02"])
    assert rep["days_missing"] == ["2099-01-02"] and rep["briefs_ok"] == 1
    assert sum(rep["basis_mix"].values()) == rep["cards"] == len(pack["cards"])
    assert rep["sources_not_in_search"] == 1   # the example source was never in the search results
    assert rep["unverified_names"] == 0
    odd = sample_draft(pack)
    odd["summary"] = "Acme Widgets slipped, and {{fact:pack.glance.SPY.move}}. " + odd["summary"]
    assert evaluate.score(odd, pack)["unverified_names"] == 1
    bad = evaluate.score(typed, pack)
    first = bad["cards"][pack["cards"][0]["id"]]
    assert not bad["ok"] and sum(first["rejected_spans"].values()) >= 1 and first["errors"]["typed_number"] >= 1
    text = evaluate.render_report(evaluate.report([bad]))
    assert "WRITER EVALUATION" in text and pack["cards"][0]["id"][:26] in text
    assert len(evaluate.DAYS) == len({d for d, _ in evaluate.DAYS}) == 12
