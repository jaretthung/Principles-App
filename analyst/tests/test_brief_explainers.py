"""Stage 2: brief-draft/5, the writer's words on the day's event explainers (analyst/schema/event_explainers.md)."""

import copy
import json

import pytest

from mca.brief.render import render
from mca.brief.sample import sample_draft
from mca.brief.schema import (
    VERSION_EXPLAINERS,
    VERSION_GIST,
    draft_schema,
    explainer_ids,
)
from mca.brief.validate import validate

GIST = "New export rules for advanced chips were announced the evening before."


@pytest.fixture(scope="module")
def base(day_results, plants):
    pack = json.loads(json.dumps(day_results[plants.chip_crash].data_pack()))
    pack["event_explainers"] = {"items": [
        {"id": "cpi-x", "event_key": "CPI", "kind": "release", "status": "pass",
         "expectations": {"basis": "proxy", "units": "% m/m"}},
        {"id": "fomc-x", "event_key": "FOMC", "kind": "fomc", "status": "pass", "expectations": {"basis": "none"}},
        {"id": "new-x", "event_key": "NEW", "kind": "release", "status": "withheld"}]}
    return pack


def _draft(pack, explainers=None, about=None):
    d = sample_draft(pack, example_source=True)
    card = pack["cards"][0]["id"]
    d["sources"] = [{k: v for k, v in s.items() if k != "synthetic"} | {"gist": GIST, "about": about or [card]}
                    for s in d["sources"]]
    d["version"] = VERSION_EXPLAINERS
    d["explainers"] = explainers if explainers is not None else [
        {"event": "cpi-x", "consensus": None, "guidance": None, "fomc_tone": None,
         "what_happened": "Prices rose across most of the basket {{source:1}}.",
         "why_it_mattered": "It kept the question of rate cuts open {{source:1}}."}]
    return d


def _rules(d, pack):
    return [(e["rule"], e["where"]) for e in validate(d, pack, render(d, pack))["errors"]]


def test_the_schema_lists_the_days_explainers_and_asks_each_source_what_it_bears_on(base):
    s = draft_schema(base, explainers=True)
    assert s["$id"] == VERSION_EXPLAINERS and "explainers" in s["required"]
    assert explainer_ids(base) == ["cpi-x", "fomc-x"]                         # withheld ones are not offered
    items = s["properties"]["explainers"]["items"]
    assert items["properties"]["event"]["enum"] == ["cpi-x", "fomc-x"] and s["properties"]["explainers"]["maxItems"] == 2
    assert items["properties"]["consensus"]["oneOf"][1]["properties"]["units"]["enum"] == ["% m/m"]
    src = s["properties"]["sources"]["items"]
    assert {"gist", "about"} <= set(src["required"])
    assert src["properties"]["about"]["items"]["enum"] == ["cpi-x", "fomc-x", *[c["id"] for c in base["cards"]]]
    assert draft_schema(base, gist=True)["$id"] == VERSION_GIST and "explainers" not in draft_schema(base)["properties"]


def test_a_brief_draft_5_renders_its_explainers_and_renumbers_their_sources(base):
    d = _draft(base)
    r = render(d, base)
    assert r.ok, r.problems
    out = r.to_dict()
    assert out["version"] == VERSION_EXPLAINERS and [e["event"] for e in out["explainers"]] == ["cpi-x"]
    seg = out["explainers"][0]["what_happened"]
    assert any(x.get("format") == "source" for x in seg)
    assert validate(d, base, r)["ok"], validate(d, base, r)["errors"]
    # A /4 brief has no explainers key.
    four = {**_draft(base), "version": VERSION_GIST}
    four.pop("explainers")
    assert "explainers" not in render(four, base).to_dict()


def test_explainer_words_cite_a_source_each_sentence_hold_no_fact_and_name_a_real_event(base):
    ok = _draft(base)["explainers"][0]
    unsourced = {**ok, "what_happened": "Prices rose {{source:1}}. Markets did not care."}
    assert ("explainer_unsourced", "explainers.cpi-x.what_happened") in _rules(_draft(base, [unsourced]), base)
    lead = _draft(base)["cards"][0]["what_happened"]
    with_fact = {**ok, "why_it_mattered": lead}
    assert ("explainer_fact", "explainers.cpi-x.why_it_mattered") in _rules(_draft(base, [with_fact]), base)
    typed = {**ok, "what_happened": "Prices rose 0.4% {{source:1}}."}
    assert ("typed_number", "explainers.cpi-x.what_happened") in _rules(_draft(base, [typed]), base)
    rules = _rules(_draft(base, [{**ok, "event": "new-x"}, ok, copy.deepcopy(ok)]), base)
    assert ("render", "explainers.new-x") in rules and ("render", "explainers.cpi-x") in rules   # withheld; twice


def test_each_source_names_what_it_bears_on(base):
    assert ("source_about", "sources[1].about") in _rules(_draft(base, about=["nope"]), base)
    d = _draft(base)
    d["sources"][0].pop("about")
    assert ("source_about", "sources[1].about") in _rules(d, base)
    assert not [r for r in _rules(_draft(base, about=["fomc-x"]), base) if r[0] == "source_about"]


PASSAGE = "Economists polled by the agency expected core prices to rise 0.3% in October, the same as in September."


@pytest.fixture(scope="module")
def withcpi(base):
    pack = copy.deepcopy(base)
    pack["event_explainers"]["items"][0]["outcome"] = {"headline": "CPILFESL", "rows": [
        {"series": "CPILFESL", "first_print": 0.4}]}
    pack["event_explainers"]["items"].append({"id": "jobs-x", "event_key": "JOBS", "kind": "release", "status": "pass",
                                              "expectations": {"basis": "proxy", "units": "thousands"},
                                              "outcome": {"headline": "PAYEMS", "rows": [{"series": "PAYEMS", "first_print": 228}]}})
    pack["event_explainers"]["items"].append({"id": "earn-x", "event_key": "EARNINGS:TXN", "kind": "earnings", "status": "pass"})
    return pack


def _sourced(pack, explainer, passages):
    d = _draft(pack, [explainer])
    v = validate(d, pack, render(d, pack), passages=passages)
    return v.get("sourced", {}), [w for w in v["warnings"] if w["rule"].endswith("_refused")]


def _ex(event="cpi-x", **kw):
    return {"event": event, "consensus": None, "guidance": None, "fomc_tone": None,
            "what_happened": "Prices rose {{source:1}}.", "why_it_mattered": "", **kw}


def test_a_consensus_is_used_only_when_its_quote_is_in_its_own_sources_passages_and_holds_the_number(withcpi):
    url = _draft(withcpi)["sources"][0]["url"]
    good = {"value": 0.3, "units": "% m/m", "source": 1, "quote": "expected core prices to rise 0.3% in October"}
    ok, refused = _sourced(withcpi, _ex(consensus=good), [{"url": url, "text": PASSAGE}])
    assert ok == {"cpi-x": {"consensus": good}} and refused == []

    def why(c, passages=({"url": url, "text": PASSAGE},), event="cpi-x"):
        got, ref = _sourced(withcpi, _ex(event, consensus={**good, **c}), list(passages) if passages is not None else None)
        assert got == {} and len(ref) == 1, (got, ref)
        return ref[0]["detail"]

    assert "not word for word" in why({}, passages=[{"url": "https://elsewhere.example/a", "text": PASSAGE}])
    assert "not word for word" in why({"quote": "expected core prices to rise 0.3% in November"})
    assert "does not hold the value" in why({"value": 0.4})
    assert "units" in why({"units": "%"})
    assert "not in the brief's sources" in why({"source": 9})
    assert "no cited passages" in why({}, passages=None)
    assert "macro release only" in why({}, event="earn-x")
    pack = copy.deepcopy(withcpi)
    pack["event_explainers"]["items"][0]["outcome"]["rows"][0]["first_print"] = None
    _, ref = _sourced(pack, _ex(consensus=good), [{"url": url, "text": PASSAGE}])
    assert "no actual" in ref[0]["detail"]


@pytest.mark.parametrize("quote,value,units,ok", [
    ("forecast 180,000 jobs added", 180, "thousands", True),
    ("forecast 180k jobs added", 180, "thousands", True),
    ("forecast 180 thousand jobs added", 180, "thousands", True),
    ("forecast 1.8 million claims", 1_800_000, "claims", True),
    ("forecast 170,000 jobs added", 180, "thousands", False),
    ("seen falling 0.1%", -0.1, "% m/m", True),
    ("seen at 0.1%", -0.1, "% m/m", False),              # the source gives no fall: the sign is the writer's
    ("seen at -0.1%", 0.1, "% m/m", False),
])
def test_the_number_is_matched_once_scaled_and_with_the_sources_sign(quote, value, units, ok):
    from mca.brief.consensus import number_matches

    assert number_matches(quote, value, units) is ok


def test_guidance_and_tone_need_their_own_kind_of_event_and_a_real_source(withcpi):
    ok, _ = _sourced(withcpi, _ex("earn-x", guidance={"direction": "raised", "source": 1}), [])
    assert ok == {"earn-x": {"guidance": {"direction": "raised", "source": 1}}}
    _, ref = _sourced(withcpi, _ex("cpi-x", guidance={"direction": "raised", "source": 1}), [])
    assert "company results only" in ref[0]["detail"]
    ok, _ = _sourced(withcpi, _ex("fomc-x", fomc_tone={"direction": "hawkish", "source": 1}), [])
    assert ok == {"fomc-x": {"fomc_tone": {"direction": "hawkish", "source": 1}}}
    _, ref = _sourced(withcpi, _ex("fomc-x", fomc_tone={"direction": "hawkish", "source": 4}), [])
    assert "not in the brief's sources" in ref[0]["detail"]
