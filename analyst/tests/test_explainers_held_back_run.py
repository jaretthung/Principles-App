"""The explainers' held-back days through the daily run itself (the planner, 2026-12-16), with only the providers
faked (gen_explainers_fixtures builds the days):

- the invariant: on the pack the run saves, every data_quality ticker is held back wherever the explainers would
  read it, and nothing else is. The page tells a pack written before this fix from one written after it by these
  fields, so a missed flag would mask a post-fix day more than it should and a flag without a row would be believed;
- a day with nothing held back is saved byte for byte as before the unit, with the same hash;
- a day stored complete before the unit with an affected item is refused, and left as stored; one stored partial is
  replaced.

The packs compared against were written by gen_explainers_fixtures on 7bf6265 (before the unit) and on the unit:
tests/golden/explainers_unaffected_day.json and web/fixtures/explainers-held-back-{prefix,postfix}-synthetic.json.
"""

import json
from pathlib import Path

import pytest
from gen_explainers_fixtures import panel, run  # noqa: F401 - panel: the fixture
from test_jobs import fake_sources  # noqa: F401 - the providers, faked

from mca import cli, jobs
from mca import explainers as ex
from mca.brief import nightly, pack_hash
from mca.config import Settings
from mca.store import ResaveRefused, pack_differences, same_pack

HERE = Path(__file__).parent
UNAFFECTED = HERE / "golden" / "explainers_unaffected_day.json"
FIXTURES = HERE.parents[1] / "web" / "fixtures"
PREFIX = FIXTURES / "explainers-held-back-prefix-synthetic.json"
POSTFIX = FIXTURES / "explainers-held-back-postfix-synthetic.json"
# The hashes the stores recorded when the packs were written (gen_explainers_fixtures).
UNAFFECTED_HASH = "sha256:8fe31de59538b4706d948fd7cb117da392046d62ae72bd2510977996c0cd2337"
PREFIX_HASH = "sha256:ce69df7e74e8908db9921eb875223cf7746047907e6f960e15fed53e1616c82b"
POSTFIX_HASH = "sha256:6d3881b4df0ea4e2a36bda7f4597b94ec400c677e5bf90977b48afef2a837144"


def assert_held_back_invariant(pack: dict) -> dict:
    """The planner's invariant, on any pack the unit builds. Returns what it saw, for the caller's own checks."""
    dq = {r["ticker"] for r in pack.get("data_quality") or []}
    G = ex.guard_settings()
    sec = pack["event_explainers"]
    seen = {"held_steps": set(), "unchecked": [], "pending": [], "reacted": []}
    for it in sec["items"]:
        for st in it["chain"]["steps"]:
            if st["instrument"] in dq:
                assert st.get("held_back") is True, (it["id"], st)
                assert st["observed"] is None and st["verdict"] == "not_judged", (it["id"], st)
                seen["held_steps"].add(st["instrument"])
            else:
                assert "held_back" not in st, (it["id"], st)      # never written as an empty default
        if str(it["event_key"]).startswith("EARNINGS:") and it["event_key"].split(":", 1)[1] in dq:
            tk = it["event_key"].split(":", 1)[1]           # a held-back company always has its stock step, flagged
            assert any(st["instrument"] == tk and st.get("held_back") for st in it["chain"]["steps"]), it["id"]
            seen["held_steps"].add(tk)
        pending = "pending" in it["chain"]
        seen["pending" if pending else "reacted"].append(it["id"])
        g = it.get("guard")
        if pending:
            assert g is None, it["id"]                         # no reacting session: no guard, whatever the index
        elif G["index"] in dq:
            assert g is not None and g.get("unchecked") is True and g["fired"] is True, it["id"]
            assert g["index_move"] is None and set(g) == {"index", "index_move", "index_swings_over", "fired",
                                                          "unchecked", "text"}
            seen["unchecked"].append(it["id"])
        else:
            assert g is None or "unchecked" not in g, it["id"]
    dm = sec["day_moves"]
    assert not dq & {r["instrument"] for r in dm["rows"]}
    want = sorted(dq & set(ex.DAY_MOVES))
    assert dm.get("held_back", []) == want and ("held_back" in dm) == bool(want)
    return seen


@pytest.mark.parametrize("panel", ["tlt-stock"], indirect=True)
def test_the_run_holds_back_every_data_quality_name_in_the_explainers_and_nothing_else(
        tmp_path, panel, monkeypatch, fake_sources):  # noqa: F811
    """TLT (a macro chain step) and a reporting company's stock jumped beyond the screen: both are data_quality
    rows, both are held back wherever a step reads them, both listed in day_moves.held_back where they are day
    moves, and nothing else carries the flag."""
    store, _, day, tk, tk2 = run(tmp_path, panel, monkeypatch)
    pack = store.load_pack(day)
    dq = {r["ticker"] for r in pack["data_quality"]}
    assert {"TLT", tk} <= dq and "SPY" not in dq
    seen = assert_held_back_invariant(pack)
    assert {"TLT", tk} <= seen["held_steps"]                     # both reached a step: the test is not vacuous
    items = {i["event_key"]: i for i in pack["event_explainers"]["items"]}
    res = items[f"EARNINGS:{tk}"]
    assert res["status"] == "pass" and res["outcome"]["eps_actual"] == 2.10 and res["positioning"] is None
    assert "pending" in items[f"EARNINGS:{tk2}"]["chain"]
    assert "CPI" in items and "pending" not in items["CPI"]["chain"]
    assert not seen["unchecked"]


@pytest.mark.parametrize("panel", ["index"], indirect=True)
def test_the_run_leaves_no_reacted_item_unguarded_when_the_index_is_held_back(
        tmp_path, panel, monkeypatch, fake_sources):  # noqa: F811
    """The guard's index jumped beyond the screen: every reacted item carries the unchecked guard (never None),
    every pending item keeps None, and no step is judged on a reacted item."""
    store, _, day, _, _ = run(tmp_path, panel, monkeypatch)
    pack = store.load_pack(day)
    assert "SPY" in {r["ticker"] for r in pack["data_quality"]}
    seen = assert_held_back_invariant(pack)
    assert seen["reacted"] and seen["pending"] and sorted(seen["unchecked"]) == sorted(seen["reacted"])
    G = ex.guard_settings()
    rewritten = 0
    for it in pack["event_explainers"]["items"]:
        if "pending" not in it["chain"]:
            # A step that would have been judged reads the unchecked text; one never judged (in line, no fixed
            # direction) keeps its own reason.
            assert not [s for s in it["chain"]["steps"] if s.get("verdict") in ("fits", "against", "flat")], it["id"]
            rewritten += sum(s.get("verdict_reason") == G["unchecked"] for s in it["chain"]["steps"])
    assert rewritten   # some reacted step would have been judged: the check is not vacuous


@pytest.mark.parametrize("panel", ["held"], indirect=True)
def test_a_company_with_no_close_that_night_keeps_its_results_and_the_pack_is_the_web_fixture(
        tmp_path, panel, monkeypatch, fake_sources):  # noqa: F811
    """The reacting company has no close that night (held back before scoring), TLT and the index are screen
    suspects: the results are shown (status pass, EPS kept; before the unit they were withheld, the reviewer's B6),
    every step on the stock is held back, and the run saves exactly the web's fixture
    (web/fixtures/explainers-held-back-postfix-synthetic.json), so the page's fixture is what this code writes."""
    store, _, day, tk, _ = run(tmp_path, panel, monkeypatch)
    pack = store.load_pack(day)
    assert pack["completeness"]["complete"] is True and pack["completeness"]["held_back"]["names"] == [tk]
    assert {"TLT", "SPY", tk} == {r["ticker"] for r in pack["data_quality"]}
    seen = assert_held_back_invariant(pack)
    assert {"TLT", tk} <= seen["held_steps"] and sorted(seen["unchecked"]) == sorted(seen["reacted"])
    res = next(i for i in pack["event_explainers"]["items"] if i["event_key"] == f"EARNINGS:{tk}")
    assert res["status"] == "pass" and res["withheld_reason"] is None and res["outcome"]["eps_actual"] == 2.10
    assert res["positioning"] is None
    assert (store.root / "results" / f"{day}.json").read_bytes() == POSTFIX.read_bytes()
    assert store.stored_pack_hash(day) == POSTFIX_HASH == pack_hash(json.loads(POSTFIX.read_text()))


@pytest.mark.parametrize("panel", ["nohist"], indirect=True)
def test_a_company_with_no_stored_history_and_no_close_that_night_has_its_stock_step_held_back(
        tmp_path, panel, monkeypatch, fake_sources):  # noqa: F811
    """A universe name with no stored history that the bulk file misses is held back as no close (jobs.update_day)
    and is a data_quality row; its results item still has its stock step, with the ticker and held_back, though
    the panel holds no close for it (the planner, 2026-12-16: a skip ticker is always the item's $stock)."""
    store, _, day, tk, _ = run(tmp_path, panel, monkeypatch)
    pack = store.load_pack(day)
    assert tk in {r["ticker"] for r in pack["data_quality"]}
    seen = assert_held_back_invariant(pack)
    assert tk in seen["held_steps"]
    res = next(i for i in pack["event_explainers"]["items"] if i["event_key"] == f"EARNINGS:{tk}")
    stock = [s for s in res["chain"]["steps"] if s["instrument"] == tk]
    assert stock and all(s["held_back"] is True and s["observed"] is None for s in stock)
    assert res["status"] == "pass" and res["outcome"]["eps_actual"] == 2.10 and res["positioning"] is None


@pytest.mark.parametrize("panel", ["none"], indirect=True)
def test_an_unaffected_day_is_saved_byte_for_byte_as_before_the_unit(
        tmp_path, panel, monkeypatch, fake_sources):  # noqa: F811
    """Nothing held back: the run saves the very bytes 7bf6265 saved for the same panel (tests/golden/
    explainers_unaffected_day.json), with the same hash, and a re-analysis keeps them. No held_back or unchecked
    key anywhere in the section."""
    store, s, day, _, _ = run(tmp_path, panel, monkeypatch)
    pj = store.root / "results" / f"{day}.json"
    assert pj.read_bytes() == UNAFFECTED.read_bytes()
    assert store.stored_pack_hash(day) == UNAFFECTED_HASH
    pack = store.load_pack(day)
    assert not pack["data_quality"]
    assert_held_back_invariant(pack)
    sec = json.dumps(pack["event_explainers"])
    assert '"held_back"' not in sec and '"unchecked"' not in sec
    logs: list[str] = []
    jobs.analyse(s, store, day, None, log_fn=logs.append)
    assert f"{day}: pack unchanged by value; stored hash kept ({UNAFFECTED_HASH})" in logs
    assert pj.read_bytes() == UNAFFECTED.read_bytes() and store.stored_pack_hash(day) == UNAFFECTED_HASH


def _stored_before_the_unit(store, day, complete: bool) -> dict[str, bytes]:
    """The day as 7bf6265 saved it (web/fixtures/explainers-held-back-prefix-synthetic.json, its hash), marked
    partial when `complete` is False, with a brief rendered from it. Returns the day's files as stored."""
    res = store.root / "results"
    raw = PREFIX.read_bytes()
    pack = json.loads(raw)
    assert pack_hash(pack) == PREFIX_HASH
    if not complete:
        pack["completeness"]["complete"] = False
        raw = json.dumps(pack, indent=1).encode()
    (res / f"{day}.json").write_bytes(raw)
    (res / f"{day}.pack_hash").write_text(pack_hash(pack) + "\n")
    store.save_brief(day, nightly.fallback_draft(pack, "failed"))
    assert store.brief_state(day)["rendered"] is True
    return {p: (res / p).read_bytes() for p in (f"{day}.json", f"{day}.pack_hash", f"{day}.brief.json")}


@pytest.mark.parametrize("panel", ["held"], indirect=True)
def test_a_day_stored_complete_before_the_unit_with_an_affected_item_is_refused_and_left_as_stored(
        tmp_path, panel, monkeypatch, fake_sources, capsys):  # noqa: F811
    """The planner's case (a), end to end: a day saved complete by the code before this unit, with the reacting
    company held back for no close (its results withheld then, the reviewer's B6) and TLT and the index screen
    suspects (judged on their suspect moves then). Re-analysed after the unit, the pack differs only in
    event_explainers, so the save is refused: the pack, its hash and the brief are byte for byte as stored, and
    `mca analyse` exits 1 with the refusal. The cause is known and expected: this unit changed what the section
    says on a day with a held-back name (a step on it held back, the results shown, the size guard unchecked when
    the index is held back), and a day stored complete is write-once; whether its brief is marked is the owner's
    decision, not this code's."""
    store, s, day, tk, _ = run(tmp_path, panel, monkeypatch)
    res = store.root / "results"
    stored = _stored_before_the_unit(store, day, complete=True)
    with pytest.raises(ResaveRefused) as err:
        jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    said = str(err.value)
    assert said.startswith(f"{day}: refused: the day is stored complete")
    assert "nothing was written (the pack, its hash, the brief and the day's other rows are as stored)" in said
    assert "the differences trace to: a release or first print. What differs: event_explainers." in said
    assert {k.split(".")[0].split("[")[0] for k in pack_differences(err.value.stored, err.value.new)} == {
        "event_explainers"}
    old = {i["event_key"]: i for i in err.value.stored["event_explainers"]["items"]}
    new = {i["event_key"]: i for i in err.value.new["event_explainers"]["items"]}
    assert old[f"EARNINGS:{tk}"]["status"] == "withheld" and new[f"EARNINGS:{tk}"]["status"] == "pass"
    assert {p: (res / p).read_bytes() for p in stored} == stored
    # The command a person runs: the refusal printed, exit 1, nothing written.
    by_hand = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=store.root, database_url=None)
    capsys.readouterr()
    assert cli.cmd_analyse(type("A", (), {"date": str(day), "reports": str(tmp_path / "reports")})(), by_hand) == 1
    assert capsys.readouterr().out.startswith(f"::error::{day}: refused: the day is stored complete")
    assert {p: (res / p).read_bytes() for p in stored} == stored
    # The schedule's entries skip a day saved complete; a run by hand without --skip-if-saved fetches nothing.
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, skip_if_saved=True) == 0
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 1
    assert {p: (res / p).read_bytes() for p in stored} == stored


@pytest.mark.parametrize("panel", ["held"], indirect=True)
def test_a_day_stored_partial_before_the_unit_is_replaced(tmp_path, panel, monkeypatch, fake_sources):  # noqa: F811
    """The planner's case (b): the same day stored partial (completeness.complete false) is replaced by the
    re-analysis: the section as this unit builds it, a new hash, and the stored brief no longer rendered from the
    pack in force."""
    store, s, day, tk, _ = run(tmp_path, panel, monkeypatch)
    stored = _stored_before_the_unit(store, day, complete=False)
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    pack = store.load_pack(day)
    post = json.loads(POSTFIX.read_text())
    assert same_pack(pack["event_explainers"], post["event_explainers"])
    assert pack["completeness"]["complete"] is False      # as stored: nothing is fetched by a re-analysis
    assert store.stored_pack_hash(day) == pack_hash(pack) != stored[f"{day}.pack_hash"].decode().strip()
    assert next(i for i in pack["event_explainers"]["items"] if i["event_key"] == f"EARNINGS:{tk}")["status"] == "pass"
    assert store.brief_state(day)["rendered"] is False
