"""morning-render/1 (mca.morning.contract) and the sample editions the page builds against (mca.morning.sample).

No collaborator is patched: the sample editions are built from the committed fixture packs (web/fixtures/briefs.json)
through the real brief.render.segments, and checked by the real contract.check.
"""

import copy
import json
import re
from pathlib import Path

import pytest
from mca.morning import contract as C
from mca.morning import sample

ROOT = Path(__file__).resolve().parents[2]
BRIEFS = ROOT / "web" / "fixtures" / "briefs.json"
FIXTURE = ROOT / "web" / "fixtures" / "morning-briefs.json"


@pytest.fixture(scope="module")
def packs():
    return {b["date"]: b["data_pack"] for b in json.loads(BRIEFS.read_text())["briefs"]}


@pytest.fixture(scope="module")
def eds(packs):
    return {e["date"]: e for e in sample.editions(packs)["editions"]}


def _model(eds):
    return copy.deepcopy(eds[sample.DAYS["model"][0]])


def _code(eds):
    return copy.deepcopy(eds[sample.DAYS["code"][0]])


def _holiday(eds):
    return copy.deepcopy(eds[sample.DAYS["holiday"][0]])


def test_the_committed_fixture_is_what_the_sample_builds(packs):
    assert json.loads(FIXTURE.read_text()) == json.loads(json.dumps(sample.editions(packs)))


def test_each_sample_edition_passes_the_contract_and_covers_what_the_page_asked_for(eds):
    m, c, h = _model(eds), _code(eds), _holiday(eds)
    for e in (m, c, h):
        assert C.check(e) == []
    assert m["written_by"] == "model" and m["trading_day"] and len(m["stories"]) == 5
    assert any("watch" in s for s in m["stories"])
    assert any(s["why_state"] == "unexplained" and s["unexplained_text"] == C.UNEXPLAINED_TEXT for s in m["stories"])
    assert any(h_["undated"] for h_ in m["quick_hits"])
    assert any(s["precision"] == "hour" for s in m["sources"])
    assert any(s["background"] for s in m["sources"])
    assert c["written_by"] == "code" and c["fallback"] == {"reason": "writer_off", "text": C.REASONS["writer_off"]}
    assert c["markets"]["note"] and c["opener"] is None and c["stories"] == c["quick_hits"] == c["sources"] == []
    assert h["closed"] == {"reason": "holiday", "holiday_name": "Christmas Day",
                           "text": "US markets are closed today for Christmas Day."}
    assert h["few_stories_note"] == "Only 2 stories passed this morning's checks."
    # a time in code's words reads as the page shows a calendar row's
    assert not re.search(r"at \d\d:\d\d(?! [ap]\.m\. ET)", json.dumps([m, c, h]))
    assert len(h["agenda"]["next"]) == 5 and h["agenda"]["is_today"] is False and h["agenda"]["items"] == []


def test_paragraphs_are_the_written_briefs_segments(eds):
    m = _model(eds)
    cites = [seg for p in m["stories"][0]["what_happened"] for seg in p if "ref" in seg]
    assert cites[0] == {"text": "[2]", "ref": "{{source:2}}", "path": "source", "value": 2, "format": "source"}


def test_markets_rows_are_the_basis_packs_glance_rows_verbatim(eds, packs):
    m = _model(eds)
    assert m["markets"]["rows"] == packs[sample.DAYS["model"][1]]["display"]["glance"]["rows"]
    assert m["markets"]["basis_label"] == "Tuesday's close"


def test_the_sample_names_no_real_publication(eds):
    for e in eds.values():
        for s in e["sources"]:
            assert s["url"].startswith("https://example.com/") and s["publisher"].startswith("Example ")


@pytest.mark.parametrize("n,text", [(1, "Only 1 story passed this morning's checks."),
                                    (2, "Only 2 stories passed this morning's checks."), (3, None), (0, None)])
def test_few_stories(n, text):
    assert C.few_stories(n) == text


def test_reading_minutes_counts_every_printed_word_at_230_a_minute(eds):
    m = _model(eds)
    words = sum(len(t.split()) for t in C.texts(m))
    assert m["reading_minutes"] == max(1, -(-words // 230))


@pytest.mark.parametrize("which,mutate,needle", [
    ("code", lambda e: e["stories"].append({}), "stories is []"),
    ("code", lambda e: e.update(fallback={"reason": "writer_off", "text": "something else"}), "fallback"),
    ("model", lambda e: e.update(fallback={"reason": "guard", "text": C.REASONS["guard"]}), "no fallback"),
    ("model", lambda e: e["stories"][0]["watch"].update(key="nope-2024-12-04"), "watch.key"),
    ("model", lambda e: e["sources"][0].update(url="javascript:alert(1)"), "http(s)"),
    ("model", lambda e: e["sources"].append({**e["sources"][-1], "n": 10}), "never cited"),
    ("model", lambda e: e["stories"][0]["what_happened"][0].append(
        {"text": "[12]", "ref": "{{source:12}}", "path": "source", "value": 12, "format": "source"}), "not a citation"),
    ("model", lambda e: e["stories"][0].update(headline="Rates up 25 basis points"), "no digits"),
    ("model", lambda e: e["quick_hits"][0].update(undated=False), "undated exactly"),
    ("model", lambda e: e["stories"][0]["reading"]["paragraphs"][0].append(
        {"text": "[2]", "ref": "{{source:2}}", "path": "source", "value": 2, "format": "source"}), "never cites"),
    ("model", lambda e: e["sources"][1].update(background=True), "background only"),
    ("model", lambda e: e["agenda"]["items"].reverse(), "time order"),
    ("model", lambda e: e.update(reading_minutes=99), "reading_minutes"),
    ("model", lambda e: e["markets"].update(basis_label="Monday's close"), "basis_label"),
    ("model", lambda e: e["stories"][0]["chain"]["moved"].append({"key": "BTC", "label": "Bitcoin"}), "moved"),
    ("model", lambda e: e["stories"][0]["chain"]["cause_type"].update(label="a raw key"), "cause_type"),
    ("model", lambda e: e["stories"][0]["tag"].update(key="sports"), "tag"),
    ("model", lambda e: e["stories"][1].update(why=[[{"text": "x"}]]), "unexplained means"),
    ("model", lambda e: e.update(status="invalid"), "status"),
    ("model", lambda e: e["stories"][4].update(key="s9"), "story keys"),
    ("holiday", lambda e: e.update(closed=None), "closed"),
    ("holiday", lambda e: e.update(few_stories_note=None), "few_stories_note"),
    ("holiday", lambda e: e["agenda"]["next"].append({"day": "2024-01-04", "label": "x", "text": "y"}), "at most 5"),
    # the reviewer's F1-F5 and nits on step (i)
    ("model", lambda e: e["opener"][0].insert(0, {"text": "Stocks fell 2% overnight. "}), "opener: no digits"),
    ("model", lambda e: e["opener"][0].insert(0, {"text": "In 2024, "}), "opener: no digits"),
    ("model", lambda e: e["sources"][1].update(published_at="2024-12-04T06:00:00-05:00"), "after written_at"),
    ("model", lambda e: e["sources"][4].update(published_at="2024-12-05"), "after written_at"),
    ("model", lambda e: e["stories"][0]["what_happened"][0].append(
        {"text": "[9]", "ref": "{{source:9}}", "path": "source", "value": 9, "format": "source"}), "which has no time"),
    ("model", lambda e: e["sources"][8].update(background=True), "a background source has a time"),
    ("model", lambda e: e["stories"][0]["what_happened"][0].append({"text": "[3]", "format": "source"}),
     "not a citation"),
    ("model", lambda e: e["stories"][0]["what_happened"][0].append(
        {"text": "[99]", "path": "source", "value": 99, "format": "source"}), "not a citation"),
    ("model", lambda e: e["stories"][0]["what_happened"][0].append(
        {"text": "[2]", "ref": "{{source:2}}", "path": "source", "value": True, "format": "source"}), "not a citation"),
    ("model", lambda e: e["sources"][3].update(published_at="2024-12-03T15:30:00-05:00"), "not fresh"),
    ("model", lambda e: e["sources"][4].update(published_at="2024-12-03"), "not fresh"),
    ("model", lambda e: e["sources"][5].update(published_at="2024-12-03"), "background is before cut"),
    ("model", lambda e: e["sources"][5].update(published_at="2024-12-03T17:00:00-05:00", precision="minute"),
     "background is before cut"),
    ("model", lambda e: e["sources"][0].update(published_at="2024-12-04T09:00:00-05:00"), "precision's form"),
    ("model", lambda e: e["sources"][1].update(published_at="2024-12-03T19:00:00"), "precision's form"),
    ("model", lambda e: e.pop("cut"), "cut is an ISO time"),
    ("model", lambda e: e.update(cut="2024-12-04T06:00:00-05:00"), "cut is before written_at"),
    # the reviewer's second round (G1, G2, New York offsets)
    ("model", lambda e: (e["sources"][5].update(background=False), e["quick_hits"].append(
        {"paragraphs": [[{"text": "Shipping rates fell. "},
                         {"text": "[6]", "ref": "{{source:6}}", "path": "source", "value": 6, "format": "source"}]],
         "undated": True})), "so it is background"),
    ("model", lambda e: e["sources"][3].update(published_at="2024-12-03T15:30:00-05:00"), "so it is background"),
    ("model", lambda e: e["stories"][0]["what_happened"][0].append(
        {"text": "fell 2%", "ref": "{{source:2}}", "path": "source", "value": 2, "format": "source"}), "not a citation"),
    ("model", lambda e: e.update(written_at="2024-12-04T10:12:40+00:00"), "written_at is an ISO time with its New York"),
    ("model", lambda e: e.update(cut="2024-12-03T21:00:00+00:00"), "cut is an ISO time with its New York"),
    # agenda expectation text (the planner, 2026-12-08)
    ("model", lambda e: e["agenda"]["items"][2]["expectation"].update(text="2.44"), "expectation_text(value, unit)"),
    ("model", lambda e: e["agenda"]["items"][2]["expectation"].update(text=None), "expectation_text(value, unit)"),
    ("model", lambda e: e["agenda"]["items"][2]["expectation"].update(value=None), "text is null when value is"),
    ("model", lambda e: e["agenda"]["items"][2]["expectation"].update(value="2.44"), "value is a number or null"),
])
def test_the_check_refuses_each_break(eds, which, mutate, needle):
    e = {"model": _model, "code": _code, "holiday": _holiday}[which](eds)
    if needle != "reading_minutes":
        mutate(e)
        e["reading_minutes"] = C.reading_minutes(e)
    else:
        mutate(e)
    problems = C.check(e)
    assert any(needle in p for p in problems), problems


@pytest.mark.parametrize("mutate", [
    lambda e: e.update(sources=["not a source"]),
    lambda e: e.update(stories=["not a story"]),
    lambda e: e.update(opener=[["not a segment"]]),
    lambda e: e["agenda"].update(items=[None]),
    lambda e: e["quick_hits"][0]["paragraphs"][0].append({"text": "[x]", "format": "source", "value": "x"}),
    lambda e: e.update(markets=None, agenda=None, written_at=5, cut=[]),
    lambda e: e["stories"][0].update(chain={"via": ["rates"], "moved": [None]}),
])
def test_the_check_is_total_and_reports_a_malformed_edition(eds, mutate):
    e = _model(eds)
    mutate(e)
    problems = C.check(e)
    assert isinstance(problems, list) and problems


def test_the_check_refuses_a_non_object():
    assert C.check([]) == ["an edition is an object"]


def test_a_quick_hit_may_cite_a_day_only_source_on_cuts_own_date(eds):
    """Ambiguous (it may be before or after the close), so not background; the quick hit is marked undated."""
    e = _model(eds)
    e["sources"][8].update(published_at="2024-12-03", precision="day")
    assert e["quick_hits"][0]["undated"] is True
    assert C.check(e) == []


@pytest.mark.parametrize("value,unit,text", [
    (2.44, C.EPS_UNIT, "$2.44"), (-0.2, C.EPS_UNIT, "\u2212$0.20"), (-0.001, C.EPS_UNIT, "$0.00"),
    (1234.5, C.EPS_UNIT, "$1,234.50"), (0.2028, "%", "0.2%"), (0.125, "%", "0.13%"), (1.005, "%", "1%"),
    (166.2223, "thousands", "166.2 thousand"), (203509.938, "claims", "203,510 claims"), (-0.004, "bp", "0 bp"),
    (-12.5, "bp", "\u221212.5 bp"), (3.0, None, "3"), (None, C.EPS_UNIT, None),
])
def test_expectation_text_prints_as_the_day_page_does(value, unit, text):
    """The day page's own formatters (web/lib/format.ts dollars, web/lib/events.ts withUnits/plainNumber), ported:
    JS toFixed rounding (the exact binary value, half away from zero), a true minus, never a negative zero."""
    assert C.expectation_text(value, unit) == text
