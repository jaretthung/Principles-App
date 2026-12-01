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


GUIDE_P = "Texas Instruments raised its full-year revenue outlook on Tuesday, citing stronger demand from carmakers."
TONE_P = "Investors read the statement as hawkish, with officials signalling fewer cuts next year than in September."
GUIDE = {"direction": "raised", "source": 1, "quote": "Texas Instruments raised its full-year revenue outlook"}
TONE = {"direction": "hawkish", "source": 1, "quote": "Investors read the statement as hawkish"}


def _ps(pack, *texts):
    url = _draft(pack)["sources"][0]["url"]
    return [{"url": url, "text": t} for t in texts]


def test_guidance_and_tone_need_their_own_kind_of_event_and_a_real_source(withcpi):
    ps = _ps(withcpi, GUIDE_P, TONE_P)
    ok, _ = _sourced(withcpi, _ex("earn-x", guidance=GUIDE), ps)
    assert ok == {"earn-x": {"guidance": GUIDE}}
    _, ref = _sourced(withcpi, _ex("cpi-x", guidance=GUIDE), ps)
    assert "company results only" in ref[0]["detail"]
    ok, _ = _sourced(withcpi, _ex("fomc-x", fomc_tone=TONE), ps)
    assert ok == {"fomc-x": {"fomc_tone": TONE}}
    _, ref = _sourced(withcpi, _ex("fomc-x", fomc_tone={**TONE, "source": 4}), ps)
    assert "not in the brief's sources" in ref[0]["detail"]


@pytest.mark.parametrize("key,event,given,passage,why", [
    # No quote, or one that is not in the cited source's own passages: refused, as a consensus is.
    ("guidance", "earn-x", {"direction": "raised", "source": 1}, GUIDE_P, "not word for word"),
    ("guidance", "earn-x", GUIDE, "Texas Instruments kept its outlook.", "not word for word"),
    ("fomc_tone", "fomc-x", {"direction": "hawkish", "source": 1}, TONE_P, "not word for word"),
    # The quote is there but does not say it.
    ("guidance", "earn-x", {**GUIDE, "direction": "lowered"}, GUIDE_P, "does not state"),
    ("guidance", "earn-x", {"direction": "raised", "source": 1, "quote": "Texas Instruments raised prices"},
     "Texas Instruments raised prices for analog chips.", "does not state"),     # raised, but not the outlook
    ("guidance", "earn-x", {"direction": "raised", "source": 1, "quote": "the company did not raise its outlook"},
     "As feared, the company did not raise its outlook.", "does not state"),     # negated
    ("fomc_tone", "fomc-x", {**TONE, "direction": "dovish"}, TONE_P, "does not state"),
    ("fomc_tone", "fomc-x", {"direction": "hawkish", "source": 1, "quote": "The statement was not hawkish"},
     "The statement was not hawkish, officials said.", "does not state"),
    ("fomc_tone", "fomc-x", {"direction": "hawkish", "source": 1, "quote": "Officials signalled fewer cuts"},
     "Officials signalled fewer cuts next year.", "does not state"),            # a reading, not the word
    ("fomc_tone", "fomc-x", {"direction": "stern", "source": 1, "quote": "Investors read the statement as hawkish"},
     TONE_P, "is not one of"),
])
def test_guidance_and_tone_need_a_quote_from_their_source_that_states_them(withcpi, key, event, given, passage, why):
    got, ref = _sourced(withcpi, _ex(event, **{key: given}), _ps(withcpi, passage))
    assert got == {} and len(ref) == 1 and why in ref[0]["detail"], (got, ref)
    # The refusal names the rule, never the refused direction.
    assert given["direction"] not in ref[0]["detail"] or given["direction"] in ("raised",) and "raised" not in ref[0]["detail"]


@pytest.mark.parametrize("given,passage", [
    ({"direction": "maintained", "source": 1, "quote": "reaffirmed its annual forecast"},
     "The chipmaker reaffirmed its annual forecast."),
    ({"direction": "not_given", "source": 1, "quote": "did not provide guidance for the quarter"},
     "The company did not provide guidance for the quarter."),
    ({"direction": "withdrawn", "source": 1, "quote": "withdrew its full-year outlook"},
     "The company withdrew its full-year outlook."),
])
def test_each_guidance_direction_is_accepted_when_its_quote_states_it(withcpi, given, passage):
    got, ref = _sourced(withcpi, _ex("earn-x", guidance=given), _ps(withcpi, passage))
    assert got == {"earn-x": {"guidance": given}} and ref == []


def test_as_expected_needs_the_words_as_expected(withcpi):
    t = {"direction": "as_expected", "source": 1, "quote": "The Fed held rates steady, as widely expected"}
    got, _ = _sourced(withcpi, _ex("fomc-x", fomc_tone=t), _ps(withcpi, "The Fed held rates steady, as widely expected."))
    assert got == {"fomc-x": {"fomc_tone": t}}


@pytest.fixture(scope="module")
def full(withcpi):
    pack = copy.deepcopy(withcpi)
    cpi = pack["event_explainers"]["items"][0]
    cpi["expectations"] |= {"surprise": 0.1, "size": 1.0}                      # a typical surprise of 0.1
    cpi["direction"] = {"word": "above"}
    cpi["guard"] = None
    cpi["chain"] = {"steps": [{"text": "words only", "instrument": None},
                              {"text": "yields rise", "instrument": "DGS2", "sign": 1, "observed": {"swings": 1.5}},
                              {"text": "stocks fall", "instrument": "SPY", "sign": -1, "observed": {"swings": 0.2}},
                              {"text": "no fixed", "instrument": "UUP", "sign": 0, "observed": {"swings": 2.0}}]}
    earn = next(i for i in pack["event_explainers"]["items"] if i["id"] == "earn-x")
    earn |= {"expectations": {"basis": "provider_estimate"}, "direction": {"word": "beat"}}
    return pack


def _errs(pack, explainer, passages=None, rule=None):
    d = _draft(pack, [explainer])
    v = validate(d, pack, render(d, pack), passages=passages)
    return [e["detail"] for e in v["errors"] if rule is None or e["rule"] == rule]


GOOD_C = {"value": 0.3, "units": "% m/m", "source": 1, "quote": "expected core prices to rise 0.3% in October"}


def test_expectation_words_need_a_validated_consensus_and_must_agree_with_code(full):
    url = _draft(full)["sources"][0]["url"]
    ps = [{"url": url, "text": PASSAGE}]
    hot = "Core prices came in hotter than expected {{source:1}}."
    assert "naive proxy is never a consensus" in _errs(full, _ex(what_happened=hot), ps, "expectation_words")[0]
    assert _errs(full, _ex(what_happened=hot, consensus=GOOD_C), ps, "expectation_words") == []
    cool = "Core prices came in cooler than expected {{source:1}}."
    assert _errs(full, _ex(what_happened=cool, consensus=GOOD_C), ps, "expectation_words")       # actual 0.4 > 0.3
    above = "Core prices rose above forecasts {{source:1}}."
    assert _errs(full, _ex(what_happened=above, consensus=GOOD_C), ps, "expectation_words") == []
    beat = "Core prices beat the consensus {{source:1}}."
    assert "company results only" in _errs(full, _ex(what_happened=beat, consensus=GOOD_C), ps, "expectation_words")[0]
    # Refused consensus (no passages): the words are refused too.
    assert _errs(full, _ex(what_happened=hot, consensus=GOOD_C), None, "expectation_words")


def test_beat_and_missed_follow_codes_reading_and_guidance_and_tone_words_need_their_source(full):
    ps = _ps(full, GUIDE_P, TONE_P)
    beat = _ex("earn-x", what_happened="The company beat estimates {{source:1}}.")
    assert _errs(full, beat, [], "expectation_words") == []
    missed = _ex("earn-x", what_happened="The company missed estimates {{source:1}}.")
    assert _errs(full, missed, [], "expectation_words")
    raised = "The company raised its outlook for the year {{source:1}}."
    assert _errs(full, _ex("earn-x", what_happened=raised), ps, "guidance_words")
    assert _errs(full, _ex("earn-x", what_happened=raised, guidance=GUIDE), ps, "guidance_words") == []
    # A guidance with no quote from its source is refused, and so are the words that lean on it.
    assert _errs(full, _ex("earn-x", what_happened=raised, guidance={"direction": "raised", "source": 1}), ps,
                 "guidance_words")
    hawk = "The statement read as hawkish {{source:1}}."
    assert _errs(full, _ex("fomc-x", what_happened=hawk), ps, "tone_words")
    assert _errs(full, _ex("fomc-x", what_happened=hawk, fomc_tone=TONE), ps, "tone_words") == []
    assert _errs(full, _ex("fomc-x", what_happened=hawk, fomc_tone={"direction": "hawkish", "source": 1}), ps,
                 "tone_words")


@pytest.mark.parametrize("text", [
    "Core prices rose faster than economists had predicted {{source:1}}.",
    "Core prices came in hotter than projected {{source:1}}.",
    "The release surprised markets to the upside {{source:1}}.",
    "Core prices rose above what economists polled by Reuters looked for {{source:1}}.",
])
def test_an_expectation_in_other_words_still_needs_a_validated_consensus(full, text):
    ps = _ps(full, PASSAGE)
    assert _errs(full, _ex(what_happened=text), ps, "expectation_words")              # proxy only: refused
    assert _errs(full, _ex(what_happened=text, consensus=GOOD_C), None, "expectation_words")   # refused consensus
    # Quoted, cited and accepted (actual 0.4 against 0.3, above): allowed, and the direction agrees.
    assert _errs(full, _ex(what_happened=text, consensus=GOOD_C), ps, "expectation_words") == []
    low = text.replace("faster", "slower").replace("hotter", "cooler").replace("upside", "downside").replace(
        "above", "below")
    assert _errs(full, _ex(what_happened=low, consensus=GOOD_C), ps, "expectation_words")   # disagrees with code


def test_a_refused_consensus_guidance_or_tone_is_stored_nowhere_in_the_render(full):
    from mca.brief import consensus

    ps = _ps(full, PASSAGE, GUIDE_P, TONE_P)
    bad_c = {**GOOD_C, "value": 0.37, "quote": "expected core prices to rise 0.37% in October"}
    bad_g = {"direction": "lowered", "source": 1, "quote": "zqx guidance quote"}
    bad_t = {"direction": "dovish", "source": 1, "quote": "zqx tone quote"}
    d = _draft(full, [_ex(consensus=bad_c), _ex("earn-x", guidance=bad_g), _ex("fomc-x", fomc_tone=bad_t)])
    r = render(d, full)
    v = validate(d, full, r, passages=ps)
    assert v["sourced"] == {} and len([w for w in v["warnings"] if w["rule"].endswith("_refused")]) == 3
    stored = consensus.recompute(r.to_dict(), full, v["sourced"])
    text = json.dumps(stored) + json.dumps(v)
    for x in ("0.37", "zqx", "lowered", "dovish"):
        assert x not in text, x
    for ex in stored["explainers"]:
        assert not {"consensus", "guidance", "fomc_tone"} & set(ex)
        assert ex["code"].get("consensus") is None and ex["code"]["guidance"] is None and ex["code"]["fomc_tone"] is None
    # Accepted: kept under code only, numbered as the render numbers its sources, with its quote.
    d = _draft(full, [_ex(consensus=GOOD_C), _ex("earn-x", guidance=GUIDE), _ex("fomc-x", fomc_tone=TONE)])
    r = render(d, full)
    v = validate(d, full, r, passages=ps)
    stored = consensus.recompute(r.to_dict(), full, v["sourced"])
    by = {ex["event"]: ex for ex in stored["explainers"]}
    assert not {"consensus", "guidance", "fomc_tone"} & set(by["cpi-x"])
    assert by["cpi-x"]["code"]["consensus"]["quote"] == GOOD_C["quote"]
    raw = {ex["event"]: ex for ex in r.to_dict()["explainers"]}        # the Rendered itself is left as it was
    assert by["earn-x"]["code"]["guidance"] == {**GUIDE, "source": raw["earn-x"]["guidance"]["source"]}
    assert by["fomc-x"]["code"]["fomc_tone"]["quote"] == TONE["quote"]


def test_the_page_values_are_recomputed_against_a_validated_consensus(full):
    from mca.brief import consensus

    url = _draft(full)["sources"][0]["url"]
    d = _draft(full, [_ex(consensus=GOOD_C, what_happened="Prices rose {{source:1}}.")])
    v = validate(d, full, render(d, full), passages=[{"url": url, "text": PASSAGE}])
    out = consensus.recompute(render(d, full).to_dict(), full, v["sourced"])
    code = out["explainers"][0]["code"]
    assert code["basis"] == "consensus" and code["consensus"] == GOOD_C
    assert code["direction"] == {"word": "above", "label": "hotter than expected"}       # 0.4 against 0.3
    st = {s["instrument"]: s for s in code["steps"]}
    assert st["DGS2"]["verdict"] == "fits" and st["SPY"]["verdict"] == "flat" and st["UUP"]["verdict"] == "not_judged"
    # Each recomputed step carries the pack step's own fields, as the page reads a pack step.
    assert st["DGS2"]["text"] == "yields rise" and st["DGS2"]["observed"] == {"swings": 1.5} and st["DGS2"]["sign"] == 1
    assert None not in st and st["DGS2"]["expected"] == "up" and st["SPY"]["expected"] == "down"
    # In line with the consensus (within a quarter of a typical surprise): nothing judged.
    inline = consensus.recompute(render(d, full).to_dict(), full, {"cpi-x": {"consensus": {**GOOD_C, "value": 0.39}}})
    c2 = inline["explainers"][0]["code"]
    assert c2["direction"]["word"] == "inline" and {s["verdict"] for s in c2["steps"]} == {"not_judged"}
    # No validated consensus: the pack's own basis and direction.
    plain = consensus.recompute(render(d, full).to_dict(), full, {})["explainers"][0]["code"]
    assert plain["basis"] == "proxy" and plain["direction"] == {"word": "above"} and plain["steps"] is None
    # A huge index day with a small surprise against the consensus: the guard fires on the recomputed steps.
    big = copy.deepcopy(full)
    big["event_explainers"]["items"][0]["guard"] = {"index": "SPY", "fired": True}
    g = consensus.recompute(render(d, big).to_dict(), big, {"cpi-x": {"consensus": GOOD_C}})["explainers"][0]["code"]
    assert g["guard"]["fired"] is True and {s["verdict"] for s in g["steps"]} == {"not_judged"}
