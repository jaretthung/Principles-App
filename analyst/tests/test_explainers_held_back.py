"""The event explainers on a day with held-back prices (the planner's design, 2026-12-16): one skip set, the names
held back before scoring and the screen's suspects, blanked by explainers.build itself; a held-back step kept and
not judged; a company's results with nothing from the stock's price (option B); the size guard unchecked when the
index itself is held back; consensus._judge keeping both."""

import copy
import json

import pytest
from test_explainers import N, _day, _panel, _steps, _surprises

from mca import explainers as ex
from mca import pipeline
from mca.brief import consensus, writer

JUDGED = ("fits", "against", "flat")


def _cpi(p, skip=None, surprise=(0.4, 0.3, 0.1)):
    day = _day(p)
    sur = _surprises("CPI", [("CPIAUCSL", *surprise), ("CPILFESL", *surprise)])
    out = ex.build(p, day, [{"event_key": "CPI", "name": "Consumer Price Index", "date": day, "time_et": "08:30"}],
                   [], sur, skip=skip)
    return out, next(i for i in out["items"] if i["event_key"] == "CPI")


def _adi(p, skip=None):
    ev = [{"event_key": "EARNINGS:ADI", "name": "ADI earnings (Q4 2026)", "date": p.dates[N - 2], "time_et": "amc",
           "ticker": "ADI", "actual": 2.10, "expected": 1.95}]
    return ex.build(p, _day(p), [], ev, None, skip=skip)["items"][0]


def test_every_fired_type_guard_text_carries_the_not_judged_lead_in():
    G = ex.guard_settings()
    for k in ("fired", "fired_earnings", "unchecked"):
        assert G[k].startswith("not judged: "), k
    assert G["unchecked"] == ("not judged: the index's price is held back until confirmed, so the size check "
                              "could not be run")


def test_a_new_caller_of_build_cannot_get_a_move_for_a_skipped_name():
    """build blanks the day itself: the caller's panel is not blanked here, and the step still has no move."""
    p = _panel({"TLT": -0.02, "SPY": -0.015, "QQQ": 0.03}, dgs2_bp=12)
    _, free = _cpi(p)
    assert _steps(free)["TLT"]["observed"]["move"] == pytest.approx(-2.0, abs=0.01)     # the move is there
    out, cpi = _cpi(p, skip={"TLT": "move beyond 35% for a bond fund"})
    st = _steps(cpi)["TLT"]
    assert st["observed"] is None and st["verdict"] == "not_judged" and st["held_back"] is True
    assert st["verdict_reason"] == "move beyond 35% for a bond fund" and st["expected"] == "down"
    assert _steps(cpi)["DGS2"]["verdict"] == "fits"                       # the other steps are judged as usual
    # day_moves: the skipped name has no row and is named as held back.
    assert "TLT" not in {r["instrument"] for r in out["day_moves"]["rows"]}
    assert out["day_moves"]["held_back"] == ["TLT"]
    # No stored reason: the words name no cause.
    _, bare = _cpi(p, skip={"TLT": None})
    assert _steps(bare)["TLT"]["verdict_reason"] == ex.HELD_REASON == "price held back until confirmed"
    # Nothing skipped: no held_back key anywhere (a day with nothing held back builds as before).
    assert "held_back" not in json.dumps(_cpi(p)[0])


def test_a_held_back_companys_results_keep_the_eps_and_nothing_from_its_price():
    """Option B (replaces the B6 withholding): status pass, EPS kept, no withheld_reason; every $stock step held
    back, positioning None; the sector fund's step as usual (its move read; sign 0, so "no fixed direction")."""
    p = _panel({"ADI": 0.05, "XLK": 0.02, "SPY": 0.004})
    free = _adi(p)
    assert _steps(free)["ADI"]["observed"] is not None and free["positioning"] is not None
    it = _adi(p, skip={"ADI": "move beyond 45% for a stock"})
    assert it["status"] == "pass" and it["withheld_reason"] is None
    assert it["outcome"]["eps_actual"] == 2.10 and it["outcome"]["eps_estimate"] == 1.95
    st = _steps(it)
    assert st["ADI"] == st["ADI"] | {"observed": None, "verdict": "not_judged", "held_back": True,
                                     "verdict_reason": "move beyond 45% for a stock"}
    assert it["positioning"] is None and it["guard"] is None
    assert st["XLK"] == _steps(free)["XLK"] and st["XLK"]["observed"] is not None and "held_back" not in st["XLK"]
    # Every numeric field read from ADI's closes is null: the steps on ADI and positioning.
    for s in it["chain"]["steps"]:
        if s["instrument"] == "ADI":
            assert s["observed"] is None
    assert "ADI" not in {r["instrument"] for r in ex.build(p, _day(p), [], [], None, skip={"ADI": "x"})["day_moves"]
                         ["rows"]}


def _adi_shape(p, shape: str):
    """`p` with ADI's closes cut to `shape`: no column, a column with no close, or only the held-back day's close."""
    day = _day(p)
    q = copy.copy(p)
    q.close = p.close.drop(columns=["ADI"]) if shape == "no panel column" else p.close.copy()
    if shape == "a column with no close":
        q.close["ADI"] = float("nan")
    elif shape == "only the held-back day's close":
        q.close.loc[q.close.index < day, "ADI"] = float("nan")
    return q


@pytest.mark.parametrize("shape", ["no panel column", "a column with no close"])
def test_a_company_not_held_back_with_no_close_has_no_instrument_on_its_stock_step(shape):
    """Pinned (the planner, 2026-12-16): a company that is not held back and has no close in the panel has no
    $stock: the stock's step is the plain text with instrument None, no held_back flag, no verdict key. The results
    are still shown, and the sector fund's step is as usual."""
    p = _panel({"ADI": 0.05, "XLK": 0.02, "SPY": 0.004})
    it = _adi(_adi_shape(p, shape))
    stock = [s for s in it["chain"]["steps"] if "stock usually rises" in s["text"]]
    assert len(stock) == 1 and stock[0] == {"text": stock[0]["text"], "instrument": None}
    assert "ADI" not in it["chain"]["instruments"] and "held_back" not in json.dumps(it["chain"])
    assert it["status"] == "pass" and it["withheld_reason"] is None and it["outcome"]["eps_actual"] == 2.10
    assert _steps(it)["XLK"] == _steps(_adi(p))["XLK"]


@pytest.mark.parametrize("shape", ["no panel column", "a column with no close", "only the held-back day's close"])
def test_a_held_back_company_always_has_its_stock_step_held_back_whatever_closes_are_stored(shape):
    """The planner, 2026-12-16: a ticker in the skip set is always the item's $stock, whatever the panel holds, so
    every held-back company with a results item carries held_back on its stock step (observed null, not judged,
    the stored reason), and the page's invariant (each data_quality ticker that is an item's ticker is flagged)
    holds without exception. Before, the blank left instrument None with no flag.

    Tested here at build level. "Only the held-back day's close" cannot come from any real caller today: a screen
    suspect always has an earlier close, a name with no close that night has none on its day, and analyse and
    recompute blank recorded no-close names first (jobs.night_panel); so the run_daily invariant test cannot reach
    it without patching a collaborator. The no-history shape is covered through the run too
    (test_explainers_held_back_run)."""
    p = _panel({"ADI": 0.05, "XLK": 0.02, "SPY": 0.004})
    it = _adi(_adi_shape(p, shape), skip={"ADI": "no close today from the provider"})
    stock = [s for s in it["chain"]["steps"] if "stock usually rises" in s["text"]]
    assert len(stock) == 1 and stock[0]["instrument"] == "ADI"
    assert stock[0] == stock[0] | {"observed": None, "verdict": "not_judged", "held_back": True,
                                   "verdict_reason": "no close today from the provider"}
    assert "ADI" in it["chain"]["instruments"]
    assert it["status"] == "pass" and it["withheld_reason"] is None and it["outcome"]["eps_actual"] == 2.10
    assert it["positioning"] is None
    assert _steps(it)["XLK"] == _steps(_adi(p))["XLK"]


def test_an_empty_skip_builds_exactly_as_no_skip_and_adds_none_of_the_new_keys():
    """A day with nothing held back builds as before: skip={} equals skip omitted, and no held_back or unchecked
    key appears anywhere in the section."""
    p = _panel({"TLT": -0.02, "SPY": -0.015, "QQQ": 0.03, "ADI": 0.05, "XLK": 0.02}, dgs2_bp=12)
    for build in (lambda sk: _cpi(p, skip=sk)[0], lambda sk: _adi(p, skip=sk)):
        out = build({})
        assert out == build(None)
        text = json.dumps(out)
        assert '"held_back"' not in text and '"unchecked"' not in text


def test_the_guard_fires_on_a_big_index_day_for_a_held_back_companys_results():
    p = _panel({"SPY": -0.06, "ADI": 0.05, "XLK": -0.06})
    assert _adi(p)["guard"]["fired"] is False                    # its own move would have been judged
    it = _adi(p, skip={"ADI": "move beyond 45% for a stock"})
    G = ex.guard_settings()
    g = it["guard"]
    assert g["fired"] is True and g["value"] is None and g["text"] == G["fired_earnings"]
    st = _steps(it)
    assert st["XLK"]["verdict_reason"] == "no fixed direction"               # never judged: sign 0
    assert st["ADI"]["verdict_reason"] == "move beyond 45% for a stock"      # a held-back step keeps its own


def test_the_index_held_back_leaves_the_guard_unchecked_with_the_same_text_on_every_step():
    p = _panel({"TLT": -0.02, "SPY": -0.015, "QQQ": 0.03}, dgs2_bp=12)
    G = ex.guard_settings()
    _, cpi = _cpi(p, skip={"SPY": None})
    g = cpi["guard"]
    assert g == {"index": "SPY", "index_move": None, "index_swings_over": G["index_swings"], "fired": True,
                 "unchecked": True, "text": G["unchecked"]}
    judged = [s for s in cpi["chain"]["steps"] if s["instrument"] and not s.get("held_back")]
    assert judged and {s["verdict"] for s in judged} == {"not_judged"}
    assert {s["verdict_reason"] for s in judged if s["sign"]} == {g["text"]}
    assert _steps(cpi)["SPY"]["held_back"] is True and _steps(cpi)["SPY"]["observed"] is None
    # Company results the same day: the same unchecked guard.
    adi = _adi(p, skip={"SPY": None})
    assert adi["guard"]["unchecked"] is True and adi["guard"]["text"] == G["unchecked"]
    assert {s["verdict_reason"] for s in adi["chain"]["steps"] if s["instrument"] and s["sign"]} == {G["unchecked"]}


def test_the_writers_view_of_an_unchecked_guard_has_no_index_number():
    """brief-draft/5 shows the model the guard whole: an unchecked one carries no index move."""
    p = _panel({"SPY": -0.015}, dgs2_bp=12)
    out, _ = _cpi(p, skip={"SPY": None})
    pack = {"cards": [], "event_explainers": out}
    body = writer.model_view(pack, explainers=True)["event_explainers"]
    for it in body["items"]:
        assert it["guard"]["index_move"] is None and set(it["guard"]) == {"index", "index_move", "index_swings_over",
                                                                          "fired", "unchecked", "text"}
    assert "SPY" not in {r["instrument"] for r in body["day_moves"]["rows"]}


def _code(pack: dict, value: float) -> dict:
    eid = pack["event_explainers"]["items"][0]["id"]
    rendered = {"explainers": [{"event": eid, "consensus": {"source": 1}}]}
    sourced = {eid: {"consensus": {"value": value, "units": "percent", "source": 1, "quote": "q"}}}
    return consensus.recompute(rendered, pack, sourced)["explainers"][0]["code"]


def test_consensus_keeps_an_unchecked_guard_and_every_step_not_judged_with_its_text():
    """Consensus on, the index held back, a large surprise against the consensus: code.guard stays fired and
    unchecked, with no measure or value written over it, and every step's reason is code.guard.text."""
    p = _panel({"TLT": -0.02, "SPY": -0.015, "QQQ": 0.03}, dgs2_bp=12)
    out, cpi = _cpi(p, skip={"SPY": None})
    code = _code({"event_explainers": out}, 0.0)                 # 0.4 against 0.0: a large surprise
    assert code["basis"] == "consensus" and code["guard"] == cpi["guard"]
    assert "measure" not in code["guard"] and "value" not in code["guard"]
    judged = [s for s in code["steps"] if not s.get("held_back")]
    assert judged and {s["verdict"] for s in judged} == {"not_judged"}
    assert {s["verdict_reason"] for s in judged if s["sign"]} == {code["guard"]["text"]}
    # The same day with the index's price in: a large surprise is judged, the guard not fired.
    free_out, _ = _cpi(p)
    free = _code({"event_explainers": free_out}, 0.0)
    assert free.get("guard") is None or free["guard"]["fired"] is False
    assert {s["verdict"] for s in free["steps"]} & set(JUDGED)


def test_a_held_back_step_stays_not_judged_through_consensus_and_tone():
    p = _panel({"TLT": -0.02, "SPY": -0.015, "QQQ": 0.03}, dgs2_bp=12)
    out, cpi = _cpi(p, skip={"TLT": "move beyond 35% for a bond fund"})
    code = _code({"event_explainers": out}, 0.0)
    tlt = next(s for s in code["steps"] if s["instrument"] == "TLT")
    assert tlt == _steps(cpi)["TLT"]                               # kept as the pack has it
    assert next(s for s in code["steps"] if s["instrument"] == "DGS2")["verdict"] in JUDGED
    # Tone (FOMC): the same held-back step is kept.
    day = _day(p)
    fomc = ex.build(p, day, [{"event_key": "FOMC", "date": day, "time_et": "14:00"}], [], None,
                    skip={"TLT": "move beyond 35% for a bond fund"})
    item = fomc["items"][0]
    item["guard"] = None
    pack = {"event_explainers": fomc}
    rendered = {"explainers": [{"event": item["id"], "fomc_tone": {"source": 1}}]}
    sourced = {item["id"]: {"fomc_tone": {"direction": "hawkish", "source": 1, "quote": "q"}}}
    tone = consensus.recompute(rendered, pack, sourced)["explainers"][0]["code"]
    held = [s for s in tone["steps"] if s["instrument"] == "TLT"]
    assert held and all(s["verdict"] == "not_judged" and s["held_back"] for s in held)
    assert any(s["verdict"] in JUDGED for s in tone["steps"] if s["instrument"] != "TLT")


def test_a_fired_guards_text_is_each_rewritten_steps_reason_on_both_paths():
    """The page prints a step whose reason equals the fired guard's text once: the two are the same string."""
    p = _panel({"SPY": -0.0585, "QQQ": -0.06, "TLT": 0.01}, dgs2_bp=-10)
    day = _day(p)
    out = ex.build(p, day, [{"event_key": "JOBS", "date": day, "time_et": "08:30"}], [],
                   _surprises("JOBS", [("PAYEMS", 228, 183.3, 60), ("UNRATE", 4.0, 4.1, 0.1)]))
    it = out["items"][0]
    assert it["guard"]["fired"] and {s["verdict_reason"] for s in it["chain"]["steps"]
                                     if s["instrument"] and s["sign"]} == {it["guard"]["text"]}
    code = _code({"event_explainers": out}, 228.0 - 30)          # a small surprise against the consensus
    assert code["guard"]["fired"] and {s["verdict_reason"] for s in code["steps"] if s["sign"]} == \
        {code["guard"]["text"]}
    e = _panel({"SPY": -0.06, "ADI": -0.065, "XLK": -0.06})
    adi = _adi(e)
    assert adi["guard"]["fired"] and {s["verdict_reason"] for s in adi["chain"]["steps"]
                                      if s["instrument"] and s["sign"]} == {adi["guard"]["text"]}


def test_end_to_end_a_screen_suspect_has_no_move_in_the_explainers_on_any_panel(panel):
    """Through run_day and pipeline.rebuild_explainers with the panel unblanked (as jobs.attach_alfred and
    jobs.analyse pass it), nothing patched: a stock the screen flags (a 60% jump) keeps its results' EPS, and its
    step has no move; the run's held-back names are held back too."""
    d = panel.dates[-3]
    stocks = [t for t in panel.meta.index if panel.meta.at[t, "asset_class"] == "stock"
              and ex._sector_fund(panel, t) and t in panel.close.columns]
    tk = stocks[0]
    q = copy.copy(panel)
    q.close = panel.close.copy()
    q.close.loc[d, tk] = q.close.loc[d, tk] * 1.6
    res = pipeline.run_day(q, d, held_back={"TLT": "history not re-fetched after a split or dividend"}
                           if "TLT" in q.close.columns else None)
    sus = dict(zip(res.suspects["ticker"], res.suspects["reason"], strict=True))
    assert tk in sus
    prev = q.dates[q.dates.get_loc(d) - 1]
    ev = [{"event_key": f"EARNINGS:{tk}", "ticker": tk, "date": prev, "time_et": "amc", "actual": 2.1,
           "expected": 1.9, "name": f"{tk} results (Q4 2026)"}]
    free = ex.build(q, d, [], ev, None)["items"][0]
    assert _steps(free)[tk]["observed"]["move"] > 55                     # unblanked and no skip: the jump is read
    res.events_prior, res.events_today = ev, []
    pipeline.rebuild_explainers(res, q)
    it = res.data_pack()["event_explainers"]["items"][0]
    assert it["status"] == "pass" and it["outcome"]["eps_actual"] == 2.1 and it["positioning"] is None
    st = _steps(it)[tk]
    assert st["observed"] is None and st["held_back"] is True and st["verdict_reason"] == sus[tk]
    if "TLT" in q.close.columns:
        assert "TLT" in res.data_pack()["event_explainers"]["day_moves"].get("held_back", []) or \
            "TLT" not in ex.DAY_MOVES
