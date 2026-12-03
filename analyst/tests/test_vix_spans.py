"""A VIX change over more than one session (a VIX close missing in between), set against SPY's one-day return.

On such a day only (the planner's rulings, 2026-12-03): the fear_gauge card's move and rarity facts, and the saved
text report's line, say "over N sessions"; the card carries the page's spans keys (never shown to the model) and one
model-visible marker with no number and no date (vix_change_covers); a library claim that fired on feature:vix_chg_1d
carries the page's keys on that reading. Every other day is unchanged, and the brief's numbers rule is not relaxed.
"""

import copy
import json
import re
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from mca import display
from mca.brief import facts, numbers, writer
from mca.brief.render import render
from mca.brief.validate import validate
from mca.report import describe

WEB = Path(__file__).resolve().parents[2] / "web" / "fixtures"
PAGE_KEYS = ("spans", "spans_reason", "spans_caveat")
MARKER = "more than one session: no VIX close is stored for the session before"
TAIL = (", measured against a history of mostly one-session changes; this VIX change covers 2 sessions, SPY's move "
        "only the latest one")


def _fear(**card_keys):
    card = {"id": "c1", "check": "fear_gauge", "ticker": "VIX", "display": "VIX", "members": ["VIX"],
            "lead": {"n_history": 2520, "n_as_extreme": 0,
                     "detail": {"history_since": "2015-01-02", "vix": 51.4176, "vix_change_pct": 0.3,
                                "expected_change_pct": 0.012, "spy_return": -0.0058}}, **card_keys}
    return {"date": "2024-12-03", "cards": [card]}


def _spans_read(f) -> list:
    return [x for x in f.facts if x["path"].endswith(".spans")]


# ---------------------------------------------------------------- the facts


def test_the_move_and_rarity_facts_say_over_n_sessions_only_when_the_card_has_spans_over_1():
    plain = _fear()
    assert facts.resolve("c1.move", plain).text == "the VIX rose 30.0% to 51.42"
    base_rarity = ("a VIX move this far from what SPY's move implied had no match in the past 2,520 trading days, "
                   "since 2015")
    assert facts.resolve("c1.rarity", plain).text == base_rarity
    # spans 1, a bool, or no key: exactly the text as before, and no count read
    for extra in ({"spans": 1}, {"spans": True}, {}):
        p = _fear(**extra)
        for name in ("c1.move", "c1.rarity"):
            f = facts.resolve(name, p)
            assert f.text == facts.resolve(name, plain).text and not _spans_read(f)
    gap = _fear(spans=2, spans_reason="covers 2 sessions: no VIX close is stored for Dec 2",
                spans_caveat=display.SPANS_CAVEAT.format(n=2), vix_change_covers=MARKER)
    move = facts.resolve("c1.move", gap)
    assert move.text == "the VIX rose 30.0% to 51.42 over 2 sessions"
    rarity = facts.resolve("c1.rarity", gap)
    assert rarity.text == base_rarity + TAIL
    # the count has a recorded source, like every number in a fact (the reviewer)
    for f in (move, rarity):
        assert [(x["value"], x["format"]) for x in _spans_read(f)] == [(2, "int")]
    # the unchanged form, and the k > 0 rarity form (the fixture has k = 0)
    flat = copy.deepcopy(gap)
    flat["cards"][0]["lead"]["detail"]["vix_change_pct"] = 0.0
    assert facts.resolve("c1.move", flat).text == "the VIX was unchanged at 51.42 over 2 sessions"
    seen = copy.deepcopy(gap)
    seen["cards"][0]["lead"]["n_as_extreme"] = 3
    assert facts.resolve("c1.rarity", seen).text == (
        "a VIX move this far from what SPY's move implied came on only 3 of the past 2,520 trading days, since 2015"
        + TAIL)
    # `expected` is about SPY's one-day move: unchanged
    assert facts.resolve("c1.expected", gap).text == facts.resolve("c1.expected", plain).text


def test_the_report_line_says_over_n_sessions_from_the_same_wording():
    lead = _fear()["cards"][0]["lead"] | {"check": "fear_gauge", "subject": "VIX"}
    before = describe(lead)
    assert before == "VIX +30.0% to 51.4 when the S&P move of -0.58% usually implies +1.2%"
    assert describe(lead, None) == describe(lead, 1) == before
    assert describe(lead, 2) == "VIX +30.0% to 51.4 over 2 sessions when the S&P move of -0.58% usually implies +1.2%"
    assert display.over_sessions(2) in describe(lead, 2)


def test_over_sessions_and_the_marker():
    assert [display.over_sessions(n) for n in (None, 0, 1, True, 2, 3)] == [
        "", "", "", "", " over 2 sessions", " over 3 sessions"]
    assert display.vix_covers(2) == MARKER
    assert display.vix_covers(3) == "more than one session: no VIX close is stored for the sessions before"


# ---------------------------------------------------------------- the numbers rule


@pytest.mark.parametrize("typed", ["The VIX rose over two sessions.", "The VIX jumped across 2 sessions."])
def test_a_count_the_writer_types_is_still_rejected(typed):
    """Pinned so nobody reads this unit as having relaxed the numbers rule: only code's fact carries the count."""
    assert numbers.typed_spans(typed, set(), {})


def test_the_marker_has_no_number_or_date():
    for n in (2, 3):
        assert numbers.typed_spans(display.vix_covers(n), set(), {}) == []


# ---------------------------------------------------------------- the planted fixture


@pytest.fixture(scope="module")
def planted():
    f = WEB / "briefs-vix-spans-synthetic.json"
    if not f.exists():
        pytest.skip("no web/ on this branch")
    pack = json.loads(f.read_text())["briefs"][0]["data_pack"]
    rendered = json.loads((WEB / "rendered-briefs-vix-spans-synthetic.json").read_text())["briefs"][0]
    return pack, rendered


def _twin(pack: dict) -> dict:
    """The planted pack without this unit's keys: what the card would be with every fact as before."""
    out = copy.deepcopy(pack)
    for c in out["cards"]:
        for k in (*PAGE_KEYS, "vix_change_covers"):
            c.pop(k, None)
    for r in out["display"]["glance"]["rows"]:
        if r["id"] == "VIX":
            for k in PAGE_KEYS:
                r.pop(k, None)
    return out


def test_the_card_carries_the_page_keys_and_the_model_sees_only_the_marker(planted):
    pack, _ = planted
    (card,) = [c for c in pack["cards"] if c["check"] == "fear_gauge"]
    row = {r["id"]: r for r in pack["display"]["glance"]["rows"]}["VIX"]
    assert {k: card[k] for k in PAGE_KEYS} == {k: row[k] for k in PAGE_KEYS} and card["spans"] == 2
    assert card["vix_change_covers"] == MARKER
    others = [c for c in pack["cards"] if c["check"] != "fear_gauge"]
    assert others and not {k for c in others for k in c} & {*PAGE_KEYS, "vix_change_covers"}
    (seen,) = [c for c in writer.model_view(pack)["cards"] if c["check"] == "fear_gauge"]
    assert not set(PAGE_KEYS) & set(seen) and seen["vix_change_covers"] == MARKER


def _leaves(a, b, path=""):
    """(path, a, b) for each string leaf where the two bodies differ; the same shape is asserted on the way."""
    if isinstance(a, dict):
        assert isinstance(b, dict) and list(a) == list(b), path
        for k in a:
            yield from _leaves(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list):
        assert isinstance(b, list) and len(a) == len(b), path
        for i, (x, y) in enumerate(zip(a, b)):
            yield from _leaves(x, y, f"{path}[{i}]")
    elif a != b:
        assert isinstance(a, str) and isinstance(b, str), path
        yield path, a, b


def test_the_bodies_differ_from_the_twin_only_by_the_marker_and_the_three_facts(planted):
    pack, _ = planted
    twin = _twin(pack)
    cid = next(c["id"] for c in pack["cards"] if c["check"] == "fear_gauge")
    texts = [(facts.resolve(n, pack).text, facts.resolve(n, twin).text)
             for n in (f"{cid}.move", f"{cid}.rarity", "pack.macro.vix")]
    assert all(a != b for a, b in texts)
    marker = re.compile(r',\s*"vix_change_covers":\s*' + re.escape(json.dumps(MARKER)))
    for explainers in (False, True):
        for req in (writer.research_request, writer.write_request):
            diffs = list(_leaves(req(pack, explainers=explainers), req(twin, explainers=explainers)))
            assert diffs, (req.__name__, explainers)
            for path, a, b in diffs:
                # take out the marker and put back the two facts' texts as before: then the leaf is the same bytes
                a = marker.sub("", a)
                for new_text, old_text in texts:
                    a = a.replace(new_text, old_text)
                assert a == b, (req.__name__, explainers, path)
    assert numbers.pack_values(pack) == numbers.pack_values(twin)
    assert numbers.pack_names(pack) == numbers.pack_names(twin)


def test_the_brief_written_from_the_facts_passes_the_whole_validator(planted):
    pack, brief = planted
    assert brief["validator"]["ok"] is True and brief["validator"]["errors"] == []
    assert "The VIX rose 30.0% to 51.42 over 2 sessions" in brief["text_final"]
    assert TAIL in brief["text_final"]
    # the same draft run again here, so the fixture is not trusted blindly
    r = render(brief["draft"], pack, pack_hash=brief["pack_hash"])
    assert validate(brief["draft"], pack, r)["ok"] is True


def _card_text(draft: dict, cid: str) -> dict:
    return next(c for c in draft["cards"] if c["id"] == cid)


def test_the_marker_echoed_passes_and_a_typed_count_does_not(planted):
    pack, brief = planted
    cid = next(c["id"] for c in pack["cards"] if c["check"] == "fear_gauge")
    echoed = copy.deepcopy(brief["draft"])
    c = _card_text(echoed, cid)
    c["what_happened"] += f" The VIX change covers {MARKER}."
    r = render(echoed, pack, pack_hash=brief["pack_hash"])
    assert validate(echoed, pack, r)["ok"] is True
    typed = copy.deepcopy(brief["draft"])
    _card_text(typed, cid)["what_happened"] += " The VIX rose over two sessions."
    r = render(typed, pack, pack_hash=brief["pack_hash"])
    v = validate(typed, pack, r)
    assert v["ok"] is False and v["rejected_spans"]["other"] >= 1


def test_the_saved_report_lines_on_the_planted_day(planted):
    f = WEB / "briefs-vix-spans-synthetic.json"
    text = json.loads(f.read_text())["briefs"][0]["text_plain"]
    assert "[Fear gauge mismatch] VIX +30.0% to 51.4 over 2 sessions when the S&P move of" in text
    assert "  VIX 51.4 (+11.9 over 2 sessions) | " in text


def test_the_macro_vix_fact_says_over_n_sessions_from_the_glance_row(planted):
    pack, brief = planted
    f = facts.resolve("pack.macro.vix", pack)
    assert f.text == "the VIX closed at 51.42, up 11.87 points over 2 sessions"
    assert [(x["path"], x["value"]) for x in _spans_read(f)] == [("pack.display.glance.VIX.spans", 2)]
    # one session, a stale row, or a pack stored without display: the text as before, no count read
    for change in ({"spans": 1}, {"observed": "2024-12-02"}, None):
        p = copy.deepcopy(pack)
        if change is None:
            del p["display"]
        else:
            next(r for r in p["display"]["glance"]["rows"] if r["id"] == "VIX").update(change)
        g = facts.resolve("pack.macro.vix", p)
        assert g.text == "the VIX closed at 51.42, up 11.87 points" and not _spans_read(g)


def test_the_library_claims_on_the_vix_change_carry_the_page_keys():
    f = WEB / "library-vix-spans-synthetic.json"
    if not f.exists():
        pytest.skip("no web/ on this branch")
    b = json.loads(f.read_text())["library_board"][0]["board"]
    fired = [e for e in b["entries"] if e.get("triggered_today")]
    on_vix = [e for e in fired if any(t["series"] == "feature:vix_chg_1d" for t in e["today_reading"])]
    assert sorted(e["id"] for e in on_vix) == ["vix_spike_rebound_20", "vix_spike_rebound_5"]
    for e in on_vix:
        for t in e["today_reading"]:
            has = {k: t[k] for k in PAGE_KEYS if k in t}
            if t["series"] == "feature:vix_chg_1d":
                assert has["spans"] == 2 and has["spans_reason"] == "covers 2 sessions: no VIX close is stored for Dec 2"
            else:
                assert has == {}
    rest = [t for e in b["entries"] if e not in on_vix for t in (e.get("today_reading") or [])]
    assert not [t for t in rest if set(PAGE_KEYS) & set(t)]


# ---------------------------------------------------------------- the helper, on the synthetic market


def test_vix_spans_matches_the_glance_vix_row(panel):
    day = panel.dates[-30]
    q = panel.asof(day)
    assert display.vix_spans(q, day) == {}
    i = panel.dates.get_loc(day)
    close = panel.close.copy()
    close.loc[panel.dates[i - 1], "VIX"] = np.nan
    gapped = replace(panel, close=close).asof(day)
    sp = display.vix_spans(gapped, day)
    row = {r["id"]: r for r in display.glance(gapped, gapped.returns(), day)["rows"]}["VIX"]
    assert sp == {k: row[k] for k in PAGE_KEYS} and sp["spans"] == 2
    # no VIX close on the day itself: the check does not run, and nothing is added
    close.loc[day, "VIX"] = np.nan
    assert display.vix_spans(replace(panel, close=close).asof(day), day) == {}


def test_no_existing_fixture_pack_has_a_key_or_a_session_count(day_results):
    for res in day_results.values():
        pack = res.data_pack()
        assert not {k for c in pack["cards"] for k in c} & {*PAGE_KEYS, "vix_change_covers"}
        vix = [line for line in writer.facts_text(pack).splitlines() if "VIX" in line]
        assert vix and not [line for line in vix if "sessions" in line or "one-session" in line]


def test_a_vix_gap_with_no_card_still_says_over_n_sessions_in_the_macro_fact(panel, plants):
    """The twin plant (the planner): the same VIX gap without the level change, so fear_gauge does not fire; the
    macro fact and the report header still carry the clause, from the glance row."""
    from mca.brief.sample import fixture_days
    from mca.pipeline import run_day

    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in fixture_days(plants)))
    close = panel.close.copy()
    close.loc[panel.dates[panel.dates.get_loc(day) - 1], "VIX"] = np.nan
    res = run_day(replace(panel, close=close), day)
    pack = res.data_pack()
    assert not [c for c in pack["cards"] if c["check"] == "fear_gauge"]
    text = facts.resolve("pack.macro.vix", pack).text
    assert text.startswith("the VIX closed at ") and text.endswith(" points over 2 sessions")
    from mca.report import render as report

    assert " over 2 sessions) | " in report(res)


def test_no_vix_close_on_the_day_withholds_the_macro_fact_and_says_no_older_figure(panel, plants):
    """The planner (19:25Z): with the glance VIX row STALE (no VIX close stored for the pack's date), what does
    {{fact:pack.macro.vix}} tell the writer? Current behaviour: nothing. _macro_glance sets vix and vix_change only
    when the day has a VIX close, so the fact raises NoFact: it is left out of the writer's fact list, and a
    {{fact:pack.macro.vix}} the writer types anyway fails validation. The report header leaves VIX out too. Only the
    page-only display row still holds the previous session's figure, marked stale with its own date."""
    from mca.brief.sample import fixture_days
    from mca.pipeline import run_day
    from mca.report import render as report

    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in fixture_days(plants)))
    close = panel.close.copy()
    close.loc[day, "VIX"] = np.nan
    macro = panel.macro.copy()
    if "VIXCLS" in macro.columns and day in macro.index:
        macro.loc[day, "VIXCLS"] = np.nan
    res = run_day(replace(panel, close=close, macro=macro), day)
    pack = res.data_pack()
    assert "vix" not in pack["macro_glance"] and "vix_change" not in pack["macro_glance"]
    with pytest.raises(facts.RefError, match=r"pack\.macro\.vix does not exist today"):
        facts.resolve("pack.macro.vix", pack)
    assert "pack.macro.vix" not in {f.name for f in facts.available(pack)}
    assert "the VIX closed at" not in writer.facts_text(pack)
    row = {r["id"]: r for r in pack["display"]["glance"]["rows"]}["VIX"]
    assert row["stale"] is True and row["observed"] < pack["date"]
    assert display.glance_row(pack, "VIX") is None
    assert "display" not in writer.model_view(pack)
    assert not re.search(r"\bVIX \d", report(res))
