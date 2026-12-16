"""web/fixtures/briefs.json is derived from the analyst by web/scripts/make_fixtures.py.

Where web/ exists (the reading view's branch, and main once it merges), rebuild
it and compare: structure and text exactly, floats within 1e-9 (computed floats
can differ in the last digit across runners). Elsewhere the test skips.
"""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest
from test_brief import same_up_to_float_noise

from mca import industries, library
from mca.brief.sample_explainers import GUIDE_SENTENCE

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "web" / "scripts" / "make_fixtures.py"
FIXTURE = ROOT / "web" / "fixtures" / "briefs.json"
ANALYST = ROOT / "analyst" / "fixtures" / "rendered-briefs.json"
HASH = re.compile(r"^sha256:[0-9a-f]{64}$")


def _mask_hashes(node, date=None, found=None):
    """Replace every pack_hash with a placeholder, collecting (date, hash) pairs.

    A pack hash is over raw floats, so a pack rebuilt on another runner can hash
    differently. It is checked for its form and for agreement with the committed
    analyst fixture, never against its recomputed value.
    """
    found = [] if found is None else found
    if isinstance(node, dict):
        date = node.get("date", date)
        for k, v in node.items():
            if k == "pack_hash" and isinstance(v, str):
                found.append((date, v))
                node[k] = "<hash>"
            else:
                _mask_hashes(v, date, found)
    elif isinstance(node, list):
        for v in node:
            _mask_hashes(v, date, found)
    return found


@pytest.mark.skipif(not (SCRIPT.exists() and FIXTURE.exists()), reason="no web/ on this branch")
def test_web_fixtures_are_current(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("make_fixtures", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = tmp_path / "briefs.json"
    monkeypatch.setattr(mod, "OUT", out)
    monkeypatch.setattr(mod, "EARNINGS_OUT", tmp_path / "past-case-earnings.json")
    monkeypatch.setattr(mod, "EXPLAINERS_OUT", tmp_path / "event-explainers.json")
    monkeypatch.setattr(mod, "V5_OUT", tmp_path / "rendered-briefs-v5.json")
    monkeypatch.setattr(mod, "LIBRARY_OUT", tmp_path / "library.json")
    monkeypatch.setattr(mod, "LIBRARY_NOTES_OUT", tmp_path / "library-notes-synthetic.json")
    monkeypatch.setattr(mod, "INDUSTRIES_OUT", tmp_path / "industries.json")
    monkeypatch.setattr(mod, "INDUSTRIES_V4_OUT", tmp_path / "industries-v4.json")
    monkeypatch.setattr(mod, "STALE_MISSING_OUT", tmp_path / "briefs-glance-stale-missing.json")
    monkeypatch.setattr(mod, "SPANS_OUT", tmp_path / "briefs-glance-spans-synthetic.json")
    monkeypatch.setattr(mod, "INDUSTRIES_SPANS_OUT", tmp_path / "industries-spans-synthetic.json")
    monkeypatch.setattr(mod, "VIX_SPANS_OUT", tmp_path / "briefs-vix-spans-synthetic.json")
    monkeypatch.setattr(mod, "VIX_SPANS_RENDERED_OUT", tmp_path / "rendered-briefs-vix-spans-synthetic.json")
    monkeypatch.setattr(mod, "LIBRARY_VIX_SPANS_OUT", tmp_path / "library-vix-spans-synthetic.json")
    monkeypatch.setattr(mod, "LIBRARY_LINKS_OUT", tmp_path / "library-links-synthetic.json")
    monkeypatch.setattr(mod, "LIBRARY_LINKS_ERROR_OUT", tmp_path / "library-links-error-synthetic.json")
    monkeypatch.setattr(mod, "LIBRARY_LINKS_SIDES_OUT", tmp_path / "library-links-sides-synthetic.json")
    monkeypatch.setattr(mod, "EVENTS_DAY_OUT", tmp_path / "events-day-synthetic.json")
    monkeypatch.setattr(mod, "EVENTS_LIBRARY_OUT", tmp_path / "events-day-library-synthetic.json")
    monkeypatch.setattr(mod, "CAUSES_OUT", tmp_path / "rendered-briefs-causes.json")
    monkeypatch.setattr(mod, "MORNING_OUT", tmp_path / "morning-briefs.json")
    monkeypatch.setattr(mod, "REBASED_OUT", tmp_path / "briefs-reactions-rebased-synthetic.json")
    monkeypatch.setattr(mod, "RELEASE_DAY_OUT", tmp_path / "rendered-briefs-release-day.json")
    # An input, read only: a copy, so the guard below holds for every path into web/fixtures.
    (tmp_path / "briefs-no-display.json").write_text((FIXTURE.parent / "briefs-no-display.json").read_text())
    monkeypatch.setattr(mod, "NO_DISPLAY", tmp_path / "briefs-no-display.json")
    retimes = FIXTURE.parent / "brief-retimes.json"
    (tmp_path / "brief-retimes.json").write_text(retimes.read_text())
    monkeypatch.setattr(mod, "RETIMES", tmp_path / "brief-retimes.json")
    # No file the script writes may land in the checkout: every module-level path into web/fixtures must have been
    # pointed at tmp_path above, so an output added later without that fails here (the planner, 2026-12-03).
    unpatched = [n for n, v in vars(mod).items()
                 if isinstance(v, Path) and FIXTURE.parent.resolve() in v.resolve().parents]
    assert not unpatched, f"make_fixtures outputs not redirected to tmp_path: {unpatched}"
    mod.main()
    _check_retimes(mod, retimes.read_text(), json.loads(FIXTURE.read_text()))
    _check_industries(json.loads((FIXTURE.parent / "industries.json").read_text()),
                      json.loads((tmp_path / "industries.json").read_text()), json.loads(FIXTURE.read_text()))
    _check_industries_v4(json.loads((FIXTURE.parent / "industries-v4.json").read_text()),
                         json.loads((tmp_path / "industries-v4.json").read_text()),
                         json.loads((FIXTURE.parent / "industries.json").read_text()))
    _check_library(json.loads((FIXTURE.parent / "library.json").read_text()),
                   json.loads((tmp_path / "library.json").read_text()), json.loads(FIXTURE.read_text()))
    _check_library_notes(mod, json.loads((FIXTURE.parent / "library-notes-synthetic.json").read_text()),
                         json.loads((tmp_path / "library-notes-synthetic.json").read_text()),
                         json.loads((FIXTURE.parent / "library.json").read_text()))
    _check_stale_missing(json.loads((FIXTURE.parent / "briefs-glance-stale-missing.json").read_text()),
                         json.loads((tmp_path / "briefs-glance-stale-missing.json").read_text()),
                         json.loads(FIXTURE.read_text()))
    _check_rebased_reactions(mod, json.loads((FIXTURE.parent / "briefs-reactions-rebased-synthetic.json").read_text()),
                             json.loads((tmp_path / "briefs-reactions-rebased-synthetic.json").read_text()),
                             json.loads(FIXTURE.read_text()))
    _check_spans(json.loads((FIXTURE.parent / "briefs-glance-spans-synthetic.json").read_text()),
                 json.loads((tmp_path / "briefs-glance-spans-synthetic.json").read_text()),
                 json.loads((FIXTURE.parent / "industries-spans-synthetic.json").read_text()),
                 json.loads((tmp_path / "industries-spans-synthetic.json").read_text()),
                 json.loads(FIXTURE.read_text()))
    _check_vix_spans(tmp_path, json.loads(FIXTURE.read_text()))
    _check_library_links(json.loads((FIXTURE.parent / "library-links-synthetic.json").read_text()),
                         json.loads((tmp_path / "library-links-synthetic.json").read_text()))
    _check_library_links_error(json.loads((FIXTURE.parent / "library-links-error-synthetic.json").read_text()),
                               json.loads((tmp_path / "library-links-error-synthetic.json").read_text()),
                               json.loads((FIXTURE.parent / "library-links-synthetic.json").read_text()))
    _check_library_links_sides(json.loads((FIXTURE.parent / "library-links-sides-synthetic.json").read_text()),
                               json.loads((tmp_path / "library-links-sides-synthetic.json").read_text()),
                               json.loads((FIXTURE.parent / "library-links-synthetic.json").read_text()))
    _check_events_day(json.loads((FIXTURE.parent / "events-day-synthetic.json").read_text()),
                      json.loads((tmp_path / "events-day-synthetic.json").read_text()))
    _check_events_library(json.loads((FIXTURE.parent / "events-day-library-synthetic.json").read_text()),
                          json.loads((tmp_path / "events-day-library-synthetic.json").read_text()),
                          json.loads((FIXTURE.parent / "events-day-synthetic.json").read_text()))
    _check_release_day(json.loads((FIXTURE.parent / "rendered-briefs-release-day.json").read_text()),
                       json.loads((tmp_path / "rendered-briefs-release-day.json").read_text()))
    _check_causes(json.loads((FIXTURE.parent / "rendered-briefs-causes.json").read_text()),
                  json.loads((tmp_path / "rendered-briefs-causes.json").read_text()),
                  json.loads((FIXTURE.parent / "briefs-no-display.json").read_text()))
    # The morning sample editions carry the fixture packs' glance rows (floats), so within float noise.
    morning_committed = json.loads((FIXTURE.parent / "morning-briefs.json").read_text())
    morning_fresh = json.loads((tmp_path / "morning-briefs.json").read_text())
    assert not same_up_to_float_noise(morning_committed, morning_fresh), "web/fixtures/morning-briefs.json is stale"
    v5_committed = json.loads((FIXTURE.parent / "rendered-briefs-v5.json").read_text())
    v5_fresh = json.loads((tmp_path / "rendered-briefs-v5.json").read_text())
    # Its pack hashes are over raw floats, like briefs.json's: each is checked for its form and against its own
    # rendered page (the same pack), never against the recomputed value (a CI runner can differ in a float's
    # last digit).
    for b in v5_committed["briefs"]:
        assert HASH.match(b["pack_hash"]) and b["rendered"]["pack_hash"] == b["pack_hash"], b["case"]
    _mask_hashes(v5_committed)
    _mask_hashes(v5_fresh)
    assert not same_up_to_float_noise(v5_committed, v5_fresh), "web/fixtures/rendered-briefs-v5.json is stale"
    _check_v5(v5_fresh)
    ex_committed = json.loads((FIXTURE.parent / "event-explainers.json").read_text())
    ex_fresh = json.loads((tmp_path / "event-explainers.json").read_text())
    assert not same_up_to_float_noise(ex_committed, ex_fresh), "web/fixtures/event-explainers.json is stale"
    sec = ex_fresh["event_explainers"]
    items = {i["event_key"]: i for i in sec["items"]}
    steps = [s for i in sec["items"] for s in (i.get("chain") or {}).get("steps", [])]
    # Every state the page draws, in one file (the front end's list, via the planner, 2026-12-01).
    assert items["CPI"]["direction"]["word"] == "above" and items["CPI"]["expectations"]["basis"] == "proxy"
    assert any(r["revision"] for r in items["CPI"]["outcome"]["rows"])
    assert items["JOBS"]["direction"]["word"] == "mixed" and items["FOMC"]["expectations"]["basis"] == "none"
    assert items["JOBLESS_CLAIMS"]["glossary"]["usually_small"] and items["NEW_SURVEY"]["status"] == "withheld"
    adi = items["EARNINGS:ADI"]
    assert adi["state"] == "reacted" and adi["positioning"] and adi["shared_with"]
    assert items["EARNINGS:TXN"]["state"] == "pending" and sec["more_earnings"] > 0
    assert {r["kind"] for r in sec["day_moves"]["rows"]} == {"price", "yield"}
    assert {"fits", "against", "flat", "not_judged"} <= {s.get("verdict") for s in steps}
    assert any(s["instrument"] is None for s in steps)
    earn_committed = json.loads((FIXTURE.parent / "past-case-earnings.json").read_text())
    earn_fresh = json.loads((tmp_path / "past-case-earnings.json").read_text())
    assert not same_up_to_float_noise(earn_committed, earn_fresh), "web/fixtures/past-case-earnings.json is stale"
    got = {(i["event"] or {}).get("earnings", {}).get("direction") for i in earn_fresh["card"]["past_cases"]["items"]
           if (i["event"] or {}).get("earnings")}
    assert got == {"beat", "missed"}      # each planted report reaches its case
    committed, fresh = json.loads(FIXTURE.read_text()), json.loads(out.read_text())
    hashes = _mask_hashes(committed)
    _mask_hashes(fresh)
    assert all(HASH.match(h) for _, h in hashes), [h for _, h in hashes if not HASH.match(h)]
    stored = {b["date"]: b["pack_hash"] for b in json.loads(ANALYST.read_text())["briefs"]}
    wrong = [(d, h) for d, h in hashes if d in stored and h != stored[d]]
    assert not wrong, f"pack_hash differs from analyst/fixtures/rendered-briefs.json for {wrong}"
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/briefs.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"


def _check_v5(f):
    """The /5 cases the front end asked for (via the planner, 2026-12-01), each where the page reads it."""
    rows = {b["case"]: b for b in f["briefs"]}
    assert f["version"] == "brief-draft/5" and set(rows) == {"ordinary", "guard"}
    for b in rows.values():
        assert b["validator"]["ok"] and b["rendered"]["version"] == "brief-draft/5" and not b["rendered"]["problems"]
        code = {e["event"].split("-20")[0]: e["code"] for e in b["rendered"]["explainers"]}
        assert all(e["what_happened"] and e["why_it_mattered"] for e in b["rendered"]["explainers"])
        assert all(s["about"] for s in b["rendered"]["sources"])
        assert code["jobs"]["basis"] == "proxy" and code["jobless-claims"]["basis"] == "proxy"      # proxy
        refused = [w for w in b["validator"]["warnings"] if w["rule"] == "consensus_refused"]
        assert [w["where"].split(".")[1].split("-20")[0] for w in refused] == ["jobless-claims"]   # refused
        assert code["earnings-adi"]["guidance"] == {"direction": "raised", "source": 4,            # guidance
                                                    "quote": GUIDE_SENTENCE}                       # whole sentence
        assert code["fomc"]["fomc_tone"]["direction"] == "hawkish" and code["fomc"]["fomc_tone"]["quote"]  # tone
        # Only accepted data is stored: no explainer keeps the writer's raw consensus, guidance or tone, and the
        # refused claims consensus (225,000) is nowhere in the render.
        assert not any({"consensus", "guidance", "fomc_tone"} & set(e) for e in b["rendered"]["explainers"])
        stored = json.dumps(b["rendered"]) + json.dumps(b["validator"])
        assert "225,000" not in stored and "225000" not in stored
        assert code["cpi"]["basis"] == "consensus" and code["cpi"]["direction"]["word"] == "above"  # consensus
    ordinary, guard = (rows[k]["rendered"]["explainers"][0]["code"] for k in ("ordinary", "guard"))
    assert {"fits", "against", "flat"} <= {s["verdict"] for s in ordinary["steps"]} and "guard" not in ordinary
    keys = {"instrument", "instrument_name", "expected", "observed", "verdict", "verdict_reason"}
    assert all(keys <= set(s) for s in ordinary["steps"] + guard["steps"])                    # as a pack step
    assert guard["guard"]["fired"] and {s["verdict"] for s in guard["steps"]} == {"not_judged"}    # guard fired
    fomc = next(i for i in rows["guard"]["data_pack"]["event_explainers"]["items"] if i["event_key"] == "FOMC")
    assert fomc["guard"]["fired"]
    # FOMC judged against its accepted tone (basis "tone"); in the guard row the pack's guard overrides.
    tones = {k: next(e["code"] for e in rows[k]["rendered"]["explainers"] if e["event"].startswith("fomc"))
             for k in ("ordinary", "guard")}
    for t in tones.values():
        assert t["basis"] == "tone" and t["direction"]["word"] == "hawkish" and t["steps"]
    assert {s["verdict"] for s in tones["ordinary"]["steps"]} - {"not_judged"}
    assert tones["guard"]["guard"]["fired"] and {s["verdict"] for s in tones["guard"]["steps"]} == {"not_judged"}


def test_mask_hashes_checks_form_and_dates():
    doc = {"briefs": [{"date": "2024-10-11", "pack_hash": "sha256:" + "a" * 64,
                       "rendered": {"pack_hash": "sha256:" + "a" * 64}}]}
    found = _mask_hashes(doc)
    assert found == [("2024-10-11", "sha256:" + "a" * 64)] * 2
    assert doc["briefs"][0]["pack_hash"] == doc["briefs"][0]["rendered"]["pack_hash"] == "<hash>"


def _check_retimes(mod, committed: str, briefs: dict):
    """web/fixtures/brief-retimes.json follows the pack: each row retimed against its day's pack carries that
    day's committed briefs.json pack_hash (the hash the page reads), the other-pack row keeps its own, and
    make_fixtures rewrites nothing else in the file."""
    hashes = {b["date"]: b["pack_hash"] for b in briefs["briefs"]}
    rows = json.loads(committed)["rows"]
    pinned = [r for r in rows if r["pack_hash"] != mod.OTHER_PACK]
    assert pinned and all(r["pack_hash"] == hashes[r["date"]] for r in pinned), "brief-retimes.json is stale"
    assert any(r["pack_hash"] == mod.OTHER_PACK for r in rows)
    assert mod.retimes_following(committed, hashes) == committed
    moved = mod.retimes_following(committed, {d: "sha256:" + "1" * 64 for d in hashes})
    assert [r["pack_hash"] for r in json.loads(moved)["rows"]] == [
        r["pack_hash"] if r["pack_hash"] == mod.OTHER_PACK else "sha256:" + "1" * 64 for r in rows]
    assert len(moved) == len(committed)


def _check_industries(committed, fresh, briefs):
    """web/fixtures/industries.json (the Industries & commodities page, analyst/schema/library_and_sectors.md C.2):
    current, keyed by the latest fixture brief's pack_hash, and drawing every state the page shows."""
    row = committed["industry_board"][0]
    latest = max(briefs["briefs"], key=lambda b: b["date"])
    assert row["date"] == latest["date"] and row["pack_hash"] == latest["pack_hash"] == row["board"]["pack_hash"]
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/industries.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    b = committed["industry_board"][0]["board"]
    assert {f["group"] for f in b["funds"]} == {"sector", "industry", "commodity"}
    sens = [s for f in b["funds"] for w in f["sens"].values() for s in w.values()]
    assert any(s["too_few"] for s in sens) and any(not s["too_few"] for s in sens)
    assert any(f["ret"]["ytd"] is None for f in b["funds"])
    assert {m.get("ticker") or m.get("ratio") for m in b["missing"]} >= {"CPER", "XOP", "CPER/GLD"}
    # The page's main fixture stays industries/3 until the front end's driver view reads /4 (the planner,
    # 2026-12-03): no /4 key, and per_typical for each cell's own fitted days.
    assert b["version"] == row["version"] == "industries/3" and not set(b) & industries.V4_BOARD
    assert not any(set(f) & industries.V4_FUND for f in b["funds"])
    assert all(b["units"][k] == v for k, v in industries.UNITS_V3.items())      # /3's own words


def _check_industries_v4(committed, fresh, v3):
    """web/fixtures/industries-v4.json: current, the same board as industries.json as industries/4 (the driver
    view's fields), and with the head line's three states, one driver each (the planner, 2026-12-03)."""
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/industries-v4.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    row, b, old = committed["industry_board"][0], committed["industry_board"][0]["board"], v3["industry_board"][0]
    assert (row["date"], b["version"], row["version"]) == (old["date"], "industries/4", "industries/4")
    assert set(b) - set(old["board"]) == industries.V4_BOARD and b["typical_text"] and b["closes_60_text"]
    assert [f["ticker"] for f in b["funds"]] == [f["ticker"] for f in old["board"]["funds"]]
    m = b["driver_moves"]
    assert m["y10"]["stale"] is True and m["y10"]["observed"] < row["date"] and m["y10"]["unit"] == "bp"
    assert (m["dollar"]["change"], m["dollar"]["stale"]) == (None, None)
    assert [x["driver"] for x in b["missing"] if "driver" in x] == ["dollar"]
    assert m["oil"]["stale"] is False and m["oil"]["observed"] == row["date"]
    # One too-few head-line typical: the 10-year yield over 250 sessions ("139 sessions, 150 needed"), and so every
    # fund's w250 y10 cell; every other typical has a value.
    assert m["y10"]["typical"]["w250"] == {"value": None, "n": 139, "min_n": 150, "too_few": True}
    assert all(v["value"] is not None and not v["too_few"] for d, x in m.items() for w, v in x["typical"].items()
               if (d, w) != ("y10", "w250"))
    assert all(f["sens"]["w250"]["y10"]["too_few"] for f in b["funds"])
    assert b["units"]["per_typical"] == industries.UNITS["per_typical"] and b["score_text"] == industries.SCORE_TEXT


def _check_stale_missing(committed, fresh, briefs):
    """web/fixtures/briefs-glance-stale-missing.json: current, and the latest fixture day with exactly three glance
    rows unlike briefs.json's: DGS10 and 2s10s stale (the prior day's value), RSP missing."""
    row = committed["briefs"][0]
    latest = max(briefs["briefs"], key=lambda b: b["date"])
    assert row["date"] == latest["date"] and HASH.match(row["pack_hash"]) and row["pack_hash"] != latest["pack_hash"]
    mine = {r["id"]: r for r in row["data_pack"]["display"]["glance"]["rows"]}
    theirs = {r["id"]: r for r in latest["data_pack"]["display"]["glance"]["rows"]}
    assert [i for i in mine if mine[i] != theirs[i]] == ["RSP", "DGS10", "2s10s"]
    assert mine["RSP"]["missing"] == f"no return for {row['date']}" and mine["RSP"]["change"] is None
    assert all(mine[i]["stale"] is True and mine[i]["observed"] < row["date"] for i in ("DGS10", "2s10s"))
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/briefs-glance-stale-missing.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"


def _check_rebased_reactions(mod, committed, fresh, briefs):
    """web/fixtures/briefs-reactions-rebased-synthetic.json: current, and the latest fixture day rerun as a run for
    a past day: REBASED_ID's reactions row has no 30-minute reaction, with r_30m_reason_key r_30m_rebased and its
    r_30m_reason, and keeps its close reaction; every other row has a 30-minute reaction and no reason keys (the
    front end, via the planner, 2026-12-08)."""
    from mca.stats import events

    row = committed["briefs"][0]
    latest = max(briefs["briefs"], key=lambda b: b["date"])
    assert row["date"] == latest["date"] and HASH.match(row["pack_hash"]) and row["pack_hash"] != latest["pack_hash"]
    t, rx = mod.REBASED_ID, row["data_pack"]["reactions"]
    assert {r["event_key"] for r in rx} == {mod.REBASED_EVENT["event_key"]}
    mine, others = [r for r in rx if r["ticker"] == t], [r for r in rx if r["ticker"] != t]
    assert mine and all(r["r_30m"] is None and r["r_close"] is not None and r["r_30m_reason_key"] == events.R30_REBASED
                        and r["r_30m_reason"].startswith(f"{t}: no 30-minute reaction on a run for a past day")
                        for r in mine)
    assert others and all(r["r_30m"] is not None and not {"r_30m_reason_key", "r_30m_reason"} & set(r) for r in others)
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, ("web/fixtures/briefs-reactions-rebased-synthetic.json is stale; run web/scripts/make_fixtures.py: "
                       f"{diffs[:10]}")


@pytest.mark.skipif(not FIXTURE.exists(), reason="no web/ on this branch")
def test_a_reactions_row_carries_the_r_30m_reason_keys_together_on_an_empty_30_minute_reaction():
    """The contract the page reads on a stored reactions row (schema README, item 2): r_30m_reason_key and
    r_30m_reason appear together or not at all; with them, the key is r_30m_rebased, r_30m is null and the reason
    names the row's ticker. Over every web fixture, and at least one row carries them."""
    from mca.stats import events

    def rows(node):
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "reactions" and isinstance(v, list):
                    yield from v
                else:
                    yield from rows(v)
        elif isinstance(node, list):
            for v in node:
                yield from rows(v)

    keyed = 0
    for path in sorted(FIXTURE.parent.glob("*.json")):
        for r in rows(json.loads(path.read_text())):
            has = {"r_30m_reason_key", "r_30m_reason"} & set(r)
            if not has:
                continue
            keyed += 1
            assert has == {"r_30m_reason_key", "r_30m_reason"}, (path.name, r)
            assert r["r_30m_reason_key"] == events.R30_REBASED and r["r_30m"] is None, (path.name, r)
            assert isinstance(r["r_30m_reason"], str) and r["r_30m_reason"].startswith(f"{r['ticker']}: "), (path.name, r)
    assert keyed, "no web fixture carries a reactions row with r_30m_reason_key"


def _check_spans(committed, fresh, board, fresh_board, briefs):
    """web/fixtures/briefs-glance-spans-synthetic.json and industries-spans-synthetic.json: current, the latest
    fixture day with no 10-year yield the session before, so exactly DGS10 and 2s10s cover 2 sessions with the
    reason and caveat and every other dated row 1; the board built from that pack carries the same on y10
    (the planner, 2026-12-03)."""
    from mca import display

    row = committed["briefs"][0]
    latest = max(briefs["briefs"], key=lambda b: b["date"])
    assert row["date"] == latest["date"] and HASH.match(row["pack_hash"]) and row["pack_hash"] != latest["pack_hash"]
    rows = {r["id"]: r for r in row["data_pack"]["display"]["glance"]["rows"]}
    assert sorted(i for i, r in rows.items() if r["spans"] != 1) == ["2s10s", "DGS10"]
    gap = "covers 2 sessions: no 10-year Treasury yield is stored for "
    for i in ("DGS10", "2s10s"):
        r = rows[i]
        assert (r["spans"], r["observed"], r["stale"]) == (2, row["date"], False)
        assert r["spans_reason"].startswith(gap) and r["spans_caveat"] == display.SPANS_CAVEAT.format(n=2)
    # A real move with a z, not a flat series (the planner, 2026-12-03): the page's caveat sits beside a number.
    assert rows["DGS10"]["change"] != 0 and rows["DGS10"]["z"] is not None
    assert rows["DGS2"]["spans"] == 1
    assert not {"spans_reason", "spans_caveat"} & set(rows["DGS2"])
    b = board["industry_board"][0]
    assert (b["date"], b["pack_hash"], b["version"]) == (row["date"], row["pack_hash"], "industries/4")
    keys = ("spans", "spans_reason", "spans_caveat")
    for entry in (b["board"]["drivers_today"]["y10"], b["board"]["driver_moves"]["y10"]):
        assert {k: entry[k] for k in keys} == {k: rows["DGS10"][k] for k in keys}
    # A non-zero multiple of typical beside the caveat: driver_moves is in bp, as the glance row is.
    y10 = b["board"]["driver_moves"]["y10"]
    assert y10["change"] == round(rows["DGS10"]["change"], 1) and y10["change"] > y10["typical"]["w60"]["value"] > 0
    assert all(x["spans"] == 1 for d, x in b["board"]["driver_moves"].items() if d != "y10")
    for name, mine, theirs in (("briefs-glance-spans-synthetic.json", committed, fresh),
                               ("industries-spans-synthetic.json", board, fresh_board)):
        _mask_hashes(mine)
        _mask_hashes(theirs)
        diffs = same_up_to_float_noise(mine, theirs)
        assert not diffs, f"web/fixtures/{name} is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"


def _check_vix_spans(tmp_path, briefs):
    """briefs-vix-spans-synthetic.json, rendered-briefs-vix-spans-synthetic.json and library-vix-spans-synthetic.json:
    current, for the latest fixture day with a planted VIX gap (their content is pinned in test_vix_spans.py)."""
    latest = max(briefs["briefs"], key=lambda b: b["date"])
    for name in ("briefs-vix-spans-synthetic.json", "rendered-briefs-vix-spans-synthetic.json",
                 "library-vix-spans-synthetic.json"):
        mine, theirs = json.loads((FIXTURE.parent / name).read_text()), json.loads((tmp_path / name).read_text())
        rows = mine.get("briefs") or mine.get("library_board")
        assert rows[0]["date"] == latest["date"] and rows[0]["pack_hash"] != latest["pack_hash"]
        _mask_hashes(mine)
        _mask_hashes(theirs)
        diffs = same_up_to_float_noise(mine, theirs)
        assert not diffs, f"web/fixtures/{name} is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"


def test_the_no_display_sample_is_a_stripped_day_with_its_own_hash():
    """web/fixtures/briefs-no-display.json is frozen on purpose (cut once, not regenerated): a fixture day without
    `display`, as every stored day before 2026-12-02 looks, hashed as such a day is."""
    from mca.brief import pack_hash

    f = ROOT / "web" / "fixtures" / "briefs-no-display.json"
    if not f.exists():
        pytest.skip("no web/ on this branch")
    d = json.loads(f.read_text())
    (row,) = d["briefs"]
    assert d["synthetic"] is True and "Frozen on purpose" in d["note"]
    assert "display" not in row["data_pack"] and row["data_pack"]["cards"]
    assert row["pack_hash"] == pack_hash(row["data_pack"])


def _check_library_links(committed, fresh):
    """web/fixtures/library-links-synthetic.json: current, and carrying every link state the page draws."""
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/library-links-synthetic.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    b = committed["library_board"]
    assert committed["synthetic"] is True and b["card_links_error"] is None and b["release_links_error"] is None
    cards = {(x["via"], x["fired"]) for x in b["card_links"]}
    assert {("target", True), ("target", False), ("condition", True)} <= cards
    rel = b["release_links"]
    assert any(x["fired"] and x["reason"] is None for x in rel) and any(not x["fired"] and x["reason"] for x in rel)


def _check_library_links_error(committed, fresh, links):
    """web/fixtures/library-links-error-synthetic.json: current, both link lists null with their errors, and
    otherwise the same board as library-links-synthetic.json."""
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/library-links-error-synthetic.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    b = committed["library_board"]
    assert committed["synthetic"] is True and committed["cards"] is None and committed["releases"] is None
    assert (b["card_links"], b["card_links_error"], b["release_links"], b["release_links_error"]) == (
        None, "AttributeError", None, "KeyError")
    assert b["entries"] == links["library_board"]["entries"]


def _check_library_links_sides(committed, fresh, links):
    """web/fixtures/library-links-sides-synthetic.json: current, and the page's one end-to-end case of sides_differ
    (the planner, 2026-12-03): the pack's core CPI size and the stored first prints' on opposite sides of the CPI
    claims' threshold, so they fire today, with sides_differ true on their release links and readings, and the
    reader sentence on the board. Where it differs from library-links-synthetic.json is the CPI claims only."""
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, ("web/fixtures/library-links-sides-synthetic.json is stale; run web/scripts/make_fixtures.py: "
                       f"{diffs[:10]}")
    b, plain = committed["library_board"], links["library_board"]
    cpi = {x["claim"]: x for x in b["release_links"] if x["key"] == "CPI"}
    assert set(cpi) == {"cpi_hot_2y_up", "cpi_hot_spx_down"}
    assert all(x["fired"] and x["sides_differ"] and x["reason"] is None for x in cpi.values())
    assert not any(x["sides_differ"] for x in plain["release_links"])
    for eid in cpi:
        (t,) = [t for t in next(e for e in b["entries"] if e["id"] == eid)["today_reading"]
                if t["series"] == "surprise:CPILFESL"]
        assert (t["source"], t["sides_differ"], t["label"]) == ("pack", True, "Core CPI, m/m surprise")
        assert t["value"] >= 1 > t["board_value"]
        assert eid in b["triggered"] and eid not in plain["triggered"]
    assert b["today_size_text"] and "sides_differ" not in b["today_size_text"]
    same = {e["id"]: e for e in plain["entries"]}
    assert [e["id"] for e in b["entries"] if e != same[e["id"]]] == ["cpi_hot_2y_up", "cpi_hot_spx_down"]


def _check_events_library(committed, fresh, events_day):
    """web/fixtures/events-day-library-synthetic.json: current, for the events day's date and pack_hash, and with
    every link state the day page's principle lines draw (the planner, 2026-12-03): CPI with two claims fired and one
    not (with its reason), jobless claims fired, a link whose key has no event that day, statements for every linked
    claim, and the error twin. Each release the board reads today is sized as the pack's surprises item: one release,
    one size on the page. The links_sides twin: two releases (CPI, JOBS) whose stored first prints fall on the other
    side of their claims' threshold from the pack's size, so they carry sides lines, and one (jobless claims) that
    does not."""
    (day,) = events_day["briefs"]
    rows = {r["case"]: r for r in committed["library_board"]}
    assert committed["synthetic"] is True and list(rows) == ["links", "links_error", "links_sides"]
    for r in rows.values():
        assert (r["date"], r["pack_hash"], r["version"]) == (day["date"], day["pack_hash"], "library/2")
        assert (r["board"]["asof"], r["board"]["pack_hash"]) == (day["date"], day["pack_hash"])
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, (f"web/fixtures/events-day-library-synthetic.json is stale; run web/scripts/make_fixtures.py: "
                       f"{diffs[:10]}")
    b, err = rows["links"]["board"], rows["links_error"]["board"]
    assert b["release_links_error"] is None and b["release_links"]
    by = {}
    for x in b["release_links"]:
        by.setdefault(x["key"], []).append(x)
        assert (x["reason"] is None) == x["fired"], x
    assert {x["fired"] for x in by["CPI"]} == {True, False}
    assert [x["fired"] for x in by["JOBLESS_CLAIMS"]] == [True]
    keys = {i["event_key"] for i in day["data_pack"]["event_explainers"]["items"]}
    assert set(by) - keys, "no link whose key has no event that day"
    assert set(committed["release_keys"]) == set(by) | {"JOLTS", "PPI", "FOMC", "NEW_SURVEY"}
    sizes = {i["series"]: i["size"] for i in day["data_pack"]["surprises"]["items"]}
    read = [(r["series"].partition(":")[2], r["value"]) for e in b["entries"] for r in e.get("today_reading") or []
            if r["series"].startswith("surprise:") and r["value"] is not None]
    assert {sid for sid, _ in read} == {"CPILFESL", "PAYEMS", "ICSA"}
    assert all(v == sizes[sid] for sid, v in read), read
    assert all(f"{sizes['CPILFESL']:+.2f} typical surprises" in x["reason"] for x in by["CPI"] if not x["fired"])
    versions = {(v["id"], v["version"]) for v in committed["library_versions"]}
    current = {e["id"]: e["version"] for e in b["entries"]}
    assert all((x["claim"], current[x["claim"]]) in versions for x in b["release_links"])
    assert (err["release_links"], err["release_links_error"]) == (None, "KeyError")
    # Names the page prints as stored, and the deliberate degenerate base rate (the plain synthetic market): a rate of
    # 0 with enough cases, no p, and the stored reason.
    assert all(x["name"] and x["name"] != x["key"] for x in b["release_links"])
    deg = next(e for e in b["entries"] if e["id"] == "claims_up_2y_down")["since_added"]
    assert (deg["base_rate"], deg["too_few"], deg["p_value_vs_base"]) == (0, False, None)
    assert deg["p_value_reason"] == library.P_BASE_NONE == ("the target never moved the way the principle expects on a "
                                                            "comparable day, so there is nothing to test the hit "
                                                            "rate against")
    assert {k: v for k, v in err.items() if not k.startswith("release_links")} == {
        k: v for k, v in b.items() if not k.startswith("release_links")}
    assert not any(x["sides_differ"] for x in b["release_links"])
    _check_events_library_sides(b, rows["links_sides"]["board"], sizes)


def _check_events_library_sides(b, sb, sizes):
    """The links_sides row (the planner, 2026-12-03): the same links as links except sides_differ, true on every fired
    CPI and JOBS link and false elsewhere; each of those claims' readings takes the pack's size as `value` with the
    stored first prints' size (0.5) as `board_value`, on opposite sides of 1; jobless claims reads the same from both.
    The page prints today_size_text with a sides line."""
    board_size = {"CPILFESL": 0.5, "PAYEMS": 0.5}        # make_fixtures.SIDES_DAY_BOARD_SIZE
    high_cpi = "cpi_very_hot_2y_up"                       # threshold 5: 4.19 and 0.5 are both below it
    strip = (lambda links: [{k: v for k, v in x.items() if k != "sides_differ"} for x in links])
    assert strip(sb["release_links"]) == strip(b["release_links"])
    sides = {(x["key"], x["claim"]) for x in sb["release_links"] if x["sides_differ"]}
    assert sides == {(x["key"], x["claim"]) for x in sb["release_links"] if x["fired"] and x["key"] in ("CPI", "JOBS")}
    assert {k for k, _ in sides} == {"CPI", "JOBS"}
    read = {(e["id"], r["series"]): r for e in sb["entries"] for r in e.get("today_reading") or []
            if r["series"].startswith("surprise:") and r.get("source") == "pack"}
    assert {s.partition(":")[2] for _, s in read} == {"CPILFESL", "PAYEMS", "ICSA"}
    assert not any(r.get("sides_differ") for e in sb["entries"] for r in e.get("today_reading") or []
                   if r.get("source") != "pack")
    for (eid, series), r in read.items():
        sid = series.partition(":")[2]
        assert r["value"] == sizes[sid], (eid, r)
        assert r["board_value"] == pytest.approx(board_size.get(sid, sizes[sid]), abs=1e-6), (eid, r)
        assert r["sides_differ"] == (sid in board_size and eid != high_cpi), (eid, r)
    assert sb["today_size_text"] and sb["today_size_text"] == b["today_size_text"]


def _cites(segs) -> bool:
    return isinstance(segs, list) and any(s.get("format") == "source" for s in segs)


def _check_release_day(committed, fresh):
    """web/fixtures/rendered-briefs-release-day.json (plan 5; the front end, 2026-12-07): current; case release_day is a
    model brief with no cards and no sources, stamped by code, with the triggering release's explainer, and passes
    validate; case release_day_withheld is the same brief with a cited [1] while sources is [], and fails it."""
    rows = {r["case"]: r for r in committed["briefs"]}
    assert committed["synthetic"] is True and list(rows) == ["release_day", "release_day_withheld"]
    for r in committed["briefs"]:
        assert HASH.match(r["pack_hash"]) and r["rendered"]["pack_hash"] == r["pack_hash"], r["case"]
        d, ren = r["draft"], r["rendered"]
        assert (ren["written_by"], ren["version"], ren["cards"], ren["sources"]) == ("model", "brief-draft/5", [], [])
        assert d["reason_key"] == "release_day" and d["release_day"]["events"], r["case"]
        assert not r["data_pack"]["cards"] and ren["headline"] and ren["day_cause"]
        assert [e["event"] for e in ren["explainers"]] and all(e["what_happened"] for e in ren["explainers"])
    ok, withheld = rows["release_day"], rows["release_day_withheld"]
    assert ok["validator"]["ok"] and ok["rendered"]["problems"] == []
    assert not withheld["validator"]["ok"] and any(e["rule"] == "release_day" for e in withheld["validator"]["errors"])
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/rendered-briefs-release-day.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"


def _check_causes(committed, fresh, no_display):
    """web/fixtures/rendered-briefs-causes.json: current, and the cases the page's hiding is tested on (the planner,
    2026-12-03): model-written briefs with a cited cause in every field the page hides (headline, summary,
    watch_next, a card's what_happened, and on /5 an explainer's why_it_mattered), one of them on the stored day with
    no `display`; and a day with no cards as code writes it (written_by code, no fallback reason, no citation). Each
    passes validate as a real brief does."""
    rows = {r["case"]: r for r in committed["briefs"]}
    assert committed["synthetic"] is True and list(rows) == ["causes", "causes_no_display", "code_no_cards"]
    for r in committed["briefs"]:
        assert HASH.match(r["pack_hash"]) and r["rendered"]["pack_hash"] == r["pack_hash"], r["case"]
        assert r["validator"]["ok"] and r["rendered"]["problems"] == [], r["case"]
    # The no-display row is rendered over the frozen day itself: the same pack, so the same stored hash.
    (nd,) = no_display["briefs"]
    assert rows["causes_no_display"]["pack_hash"] == nd["pack_hash"] and rows["causes_no_display"]["data_pack"] == nd[
        "data_pack"]
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/rendered-briefs-causes.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    for case, version in (("causes", "brief-draft/5"), ("causes_no_display", "brief-draft/4")):
        r = rows[case]
        ren = r["rendered"]
        assert r["draft"]["version"] == version and ren["written_by"] == "model" and ren["fallback_reason"] is None
        assert all(_cites(ren[f]) for f in ("headline", "summary", "watch_next")), case
        assert _cites(ren["cards"][0]["what_happened"]), case
    assert "display" not in rows["causes_no_display"]["data_pack"]
    assert "display" in rows["causes"]["data_pack"]
    assert any(_cites(e["why_it_mattered"]) for e in rows["causes"]["rendered"]["explainers"])
    code = rows["code_no_cards"]
    ren = code["rendered"]
    assert (ren["written_by"], ren["fallback_reason"], ren["cards"], ren["sources"]) == ("code", None, [], [])
    assert not code["data_pack"]["cards"] and not code["validator"]["warnings"]
    assert not any(_cites(ren[f]) for f in ("headline", "summary", "watch_next"))


def _check_events_day(committed, fresh):
    """web/fixtures/events-day-synthetic.json: current, and one served day with every case the events band draws
    (the planner, 2026-12-03): claims beyond 4 typical surprises, a release with no size, a fetch failure, a series
    in items with no history, CPI with both series, and a sourced consensus whose direction differs from the proxy's."""
    from mca import surprises

    (row,) = committed["briefs"]
    assert HASH.match(row["pack_hash"]) and row["rendered"]["pack_hash"] == row["pack_hash"]
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/events-day-synthetic.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    pack = row["data_pack"]
    sur, hist = pack["surprises"], pack["display"]["surprise_history"]["series"]
    items = {i["series"]: i for i in sur["items"]}
    assert sur["version"] == surprises.VERSION and all(i["surprise_units"] for i in sur["items"])
    assert items["ICSA"]["size"] > 4 and items["JTSJOL"]["size"] is None
    assert items["JTSJOL"]["n_history"] < pack["display"]["surprise_history"]["min_earlier"]
    assert items["JTSJOL"]["size_reason"] == f"{items['JTSJOL']['n_history']} earlier releases, 12 needed"
    assert all((i["size"] is None) == (i["size_reason"] is not None) for i in sur["items"])
    assert [(m["series"], m["kind"]) for m in sur["missing"]] == [("PPIFIS", "fetch_failed")]
    assert "UNRATE" not in hist and set(hist) == set(items) - {"UNRATE"}
    assert {"CPIAUCSL", "CPILFESL"} <= set(items)
    cpi = next(e for e in row["rendered"]["explainers"] if e["event"].startswith("cpi-"))
    proxy = next(e for e in pack["event_explainers"]["items"] if e["event_key"] == "CPI")
    assert cpi["code"]["basis"] == "consensus" and proxy["expectations"]["basis"] == "proxy"
    assert cpi["code"]["direction"]["word"] != proxy["direction"]["word"]
    assert not row["validator"].get("withheld_explainers")


def _check_library(committed, fresh, briefs):
    """web/fixtures/library.json (the Principles page, analyst/schema/library_and_sectors.md C.1): current, keyed
    by the latest fixture brief's pack_hash, and drawing every state the page shows."""
    board = committed["library_board"][0]
    latest = max(briefs["briefs"], key=lambda b: b["date"])
    assert board["date"] == latest["date"] and board["pack_hash"] == latest["pack_hash"] == board["board"]["pack_hash"]
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, f"web/fixtures/library.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
    rows = {r["id"]: r for r in committed["library_versions"]}
    entries = {e["id"]: e for e in committed["library_board"][0]["board"]["entries"]}
    assert {r["kind"] for r in rows.values()} == {"forward", "tracker", "slow"}
    hist = [r["history"] for r in rows.values() if r["history"]]
    assert any(h["too_few"] for h in hist) and any(not h["too_few"] for h in hist)
    assert any(b["too_few"] for h in hist for rws in h["by_regime"].values() for b in rws)
    assert any(not b["too_few"] for h in hist for rws in h["by_regime"].values() for b in rws)
    assert {r["units"] for r in rows.values() if r["units"]} == {"%", "pp", "bp"}
    assert any(e.get("open") for e in entries.values())
    assert all(r["claim"].startswith("Claim: ") for r in rows.values())
    # The 2-year yield has noise here (sample_panel(rates_noise=True)), so no base rate is exactly 0 or 1; that case
    # is events-day-library-synthetic.json's, on purpose.
    for e in entries.values():
        for sample in ("history", "since_added"):
            assert (e.get(sample) or {}).get("base_rate") not in (0, 1), (e["id"], sample)
        sa = e.get("since_added")
        if sa:
            assert (sa["p_value_vs_base"] is None) == (sa["p_value_reason"] is not None), e["id"]
        assert (e["expect_words"] is None) == (e["kind"] != "forward"), e["id"]


def _check_library_notes(mod, committed, fresh, plain):
    """web/fixtures/library-notes-synthetic.json: library.json's board with the two cases of the page's note
    precedence (the board entry's `note`, else the stored row's): a board note that differs from its stored row's,
    and a stored row's note with no board note. Every other entry is as in library.json."""
    _mask_hashes(committed)
    _mask_hashes(fresh)
    diffs = same_up_to_float_noise(committed, fresh)
    assert not diffs, ("web/fixtures/library-notes-synthetic.json is stale; run web/scripts/make_fixtures.py: "
                       f"{diffs[:10]}")
    rows = {r["id"]: r for r in committed["library_versions"]}
    entries = {e["id"]: e for e in committed["library_board"][0]["board"]["entries"]}
    reworded, dropped = rows[mod.NOTE_REWORDED], rows[mod.NOTE_DROPPED]
    # Differ: the board carries library.toml's wording, the stored row (and its frozen history) the older one.
    assert reworded["note"] == reworded["history"]["note"] == mod.OLDER_NOTE
    assert entries[mod.NOTE_REWORDED]["note"] != mod.OLDER_NOTE and "stand-in" in entries[mod.NOTE_REWORDED]["note"]
    # Absent: no board note, the stored row keeps its own.
    assert "note" not in entries[mod.NOTE_DROPPED] and dropped["note"] and dropped["history"]["note"] == dropped["note"]
    # Elsewhere the board note is present exactly when the stored row has one, and the two agree.
    for i, e in entries.items():
        if i in (mod.NOTE_REWORDED, mod.NOTE_DROPPED) or i not in rows:
            continue
        assert ("note" in e) == bool(rows[i]["note"]) and e.get("note", rows[i]["note"]) == rows[i]["note"], i
    # The same board as library.json otherwise: the same entries, rows and day.
    _mask_hashes(plain)
    assert [e["id"] for e in plain["library_board"][0]["board"]["entries"]] == list(entries)
    assert [r["id"] for r in plain["library_versions"]] == list(rows)
    assert plain["library_board"][0]["date"] == committed["library_board"][0]["date"]


def test_release_keys_raises_on_the_older_synthetic_packs():
    """boards.release_keys raises NoReleaseKeys on these synthetic packs (their explainers are for a day before the
    pack's events), and no served path passes them to it: a future caller on them meets this, not a silent [] (the
    reviewer, 2026-12-03)."""
    from mca import boards

    raised = set()
    for name in ("events-day-synthetic.json", "rendered-briefs-v5.json", "rendered-briefs-causes.json"):
        for r in json.loads((FIXTURE.parent / name).read_text())["briefs"]:
            try:
                boards.release_keys(r["data_pack"])
            except boards.NoReleaseKeys:
                raised.add((name, r["date"]))
    assert raised == {("events-day-synthetic.json", "2023-12-19"), ("rendered-briefs-v5.json", "2023-12-19"),
                      ("rendered-briefs-causes.json", "2023-12-19")}
