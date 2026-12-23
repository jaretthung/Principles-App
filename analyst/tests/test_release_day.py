"""Plan 5 (the planner and the reviewer, 2026-12-07): the release-day brief, and the template's release sentences.

The packs are built by the real pipeline: run_day on the synthetic panel, then surprises.build on ALFRED-style vintages
passed in as its fetch, pipeline.rebuild_explainers and CacheStore.save_day. Nothing in that path is patched. The model
is the repo's FakeClient, which stands in for the paid API and nothing else. The synthetic panel ends in 2025, before
the library's principles were added (2026-12-02). A test that needs a principle in force passes the library's own
entries, with an earlier `added`, to pipeline.add_release_principles: the entries are input, not a patch.
"""

import copy
import datetime as dt
import json

import numpy as np
import pandas as pd
import pytest
from test_jobs import _booted, fake_sources  # noqa: F401 - the fixture, used by name
from test_send import FakeClient, _msg, _text

from mca import jobs, library, pipeline, surprises
from mca import store as st
from mca.brief import cost, facts, nightly, release_day, send, writer
from mca.brief.render import render
from mca.brief.sample_explainers import _alfred, _series
from mca.brief.validate import is_release_day, release_day_errors, validate
from mca.library_sample import (
    released_today,
    sample_entries,
    sample_first_prints,
    sample_panel,
)

EVENT = {"CPI": "Consumer price index", "JOBS": "Employment situation", "JOLTS": "Job openings (JOLTS)",
         "JOBLESS_CLAIMS": "Initial jobless claims"}
NOW = "2026-12-07T23:30:00Z"


def _quiet(day_results):
    res = next((r for r in day_results.values() if not r.data_pack()["cards"]), None)
    if res is None:
        pytest.skip("no fixture day without cards")
    return copy.deepcopy(res)


def _vintages(day, n, firsts, weekly=False):
    """ALFRED-style rows for n releases ending on `day` with these first prints (revised by a hair)."""
    rel = [day - (pd.Timedelta(weeks=n - 1 - k) if weekly else pd.DateOffset(months=n - 1 - k)) for k in range(n)]
    return _alfred(firsts, [round(f * 1.0001, 3) for f in firsts], rel)


def _firsts(kind, n=40, seed=3, last=None, start=100.0):
    f, _ = _series(np.random.default_rng(seed), n, start, 0.25 if kind == "mom" else 0.0,
                   0.06 if kind == "mom" else 2.0, 0.25 if last is None else last, kind)
    return f


def _release(day_results, panel, rows: dict, keys: list[str], entries=None):
    """A quiet day with `keys` released on it at 08:30, sized from `rows` (series -> ALFRED rows) by surprises.build,
    its explainers rebuilt by the pipeline. `entries`: the library entries the pack's principles are read from."""
    res = _quiet(day_results)
    day = res.date
    res.events_today = [*res.events_today, *({"event_key": k, "name": EVENT[k], "date": day, "time_et": "08:30"}
                                             for k in keys)]
    res.surprises = surprises.build(day, res.events_today, lambda sid, _d: rows[sid], log_fn=lambda _m: None)
    pipeline.rebuild_explainers(res, panel)
    if entries is not None:
        pipeline.add_release_principles(res.event_explainers, res.surprises, day, entries=entries)
    return res


def _early(entries):
    """The library's entries as if added before the synthetic panel's days (input to the pack's principles)."""
    return [{**e, "added": dt.date(2011, 1, 3)} for e in entries]


def _saved(tmp_path, res):
    res.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(res, "report")
    return s, str(res.date.date())


def _hot_cpi(day):
    core = _firsts("mom", last=0.9, start=310.0)       # a hot core print: far above the mean of the last three
    head = _firsts("mom", seed=4, last=0.3, start=300.0)
    return {"CPILFESL": _vintages(day, 40, core), "CPIAUCSL": _vintages(day, 40, head)}


def _weak_jobs(day):
    rng = np.random.default_rng(5)
    pay = list(np.round(158000 + np.cumsum(150 + rng.normal(0, 40, 40)), 3))
    pay[-1] = round(pay[-2] - 250.0, 3)                # payrolls fell: a weak month, far below the stand-in
    un = [4.0 + 0.1 * (k % 3) for k in range(40)]
    return {"PAYEMS": _vintages(day, 40, pay), "UNRATE": _vintages(day, 40, un)}


def _cpi_pack(day_results, panel):
    q = _quiet(day_results)
    return _release(day_results, panel, _hot_cpi(q.date), ["CPI"], entries=_early(library.load())).data_pack()


@pytest.fixture()
def crash_pack(day_results, plants):
    return copy.deepcopy(day_results[plants.chip_crash].data_pack())


# ------------------------------------------------------------------ the shared definition

def test_fires_is_the_boards_test_and_principles_are_read_as_of_the_day():
    spec = {"conditions": [{"series": "surprise:CPILFESL", "op": ">=", "value": 1.0}]}
    assert library.fires(spec, [{"value": 1.0}], "2026-12-10")
    assert not library.fires(spec, [{"value": 0.99}], "2026-12-10")
    assert not library.fires(spec, [{"value": None}], "2026-12-10")
    assert not library.fires({**spec, "start": "2027-01-01"}, [{"value": 3.0}], "2026-12-10")
    base = {"id": "x", "kind": "forward", "statement": "S1.", "test_spec": spec}
    entries = [base | {"version": 1, "added": dt.date(2026, 12, 2)},
               base | {"version": 2, "added": dt.date(2026, 12, 2)},             # a method version: same added
               base | {"version": 3, "added": dt.date(2027, 3, 1), "statement": "S3."}]
    assert [e["version"] for e in library.principles_as_of(entries, "2026-12-01")] == []
    # the defining version, not a later method version (which would make plan 2 refuse every re-analysis)
    assert [e["version"] for e in library.principles_as_of(entries, "2026-12-10")] == [1]
    assert [e["statement"] for e in library.principles_as_of(entries, "2027-03-01")] == ["S3."]


def test_every_release_principle_reads_only_surprises():
    """The pack judges a release principle from its own surprise sizes (library.release_principles): a principle with
    another kind of condition would need the panel, and release_principles refuses it."""
    for e in library.current(library.load()):
        if e["kind"] == "forward" and any(c["series"].startswith("surprise:") for c in e["test_spec"]["conditions"]):
            assert library.surprise_only(e["test_spec"]), e["id"]


@pytest.mark.parametrize("print_", ["hot", "cool"])
def test_the_packs_fired_is_the_boards_release_links_fired_on_the_same_night(print_):
    """The guard (the planner, 2026-12-07): on the same night, each principle the pack lists for a release has the
    `fired` the library board's release_links gives it; both read library.fires on the pack's sizes."""
    p, entries = sample_panel(), sample_entries()
    fps = sample_first_prints(p)
    day = p.dates[-1]
    cpi = fps["CPILFESL"]
    last3 = float(cpi[cpi["released"] < day]["value"].tail(3).mean())
    fps = released_today(fps, p, "CPILFESL", last3 + (2.0 if print_ == "hot" else 0.0))
    stored = {(e["id"], e["version"]): json.loads(json.dumps(library.version_row(e, entries, p, fps)))
              for e in library.current(entries)}
    typical = 0.5
    surprise = float(fps["CPILFESL"]["value"].iloc[-1]) - last3
    section = {"items": [{"series": "CPILFESL", "event_key": "CPI", "released": str(day.date()),
                          "surprise": surprise, "typical": typical, "size": round(surprise / typical, 2)}]}
    pack = {"surprises": section}
    b = library.board(entries, p, "s" * 64, fps, stored=stored, releases=["CPI"],
                      today_sizes=library.pack_sizes_today(pack, day))
    mine = library.release_principles(entries, section, day, "CPI")
    links = {r["claim"]: r["fired"] for r in b["release_links"] if r["key"] == "CPI"}
    assert links and {r["id"] for r in mine} == set(links)
    assert {r["id"]: r["fired"] for r in mine} == links
    assert any(links.values()) == (print_ == "hot")


# ------------------------------------------------------------------ principles: written once, carried after

def _rebuilt(res, panel, stored_pack):
    """A re-build of a stored day as jobs.analyse does it: the stored surprises, the explainers rebuilt with the
    stored pack's principles carried (run_day's stored_pack)."""
    again = copy.deepcopy(res)
    again.principles_carried = pipeline.carried_principles(stored_pack)
    pipeline.rebuild_explainers(again, panel)
    return again


def test_a_re_build_carries_the_stored_principles_and_never_reads_the_library(tmp_path, day_results, panel,
                                                                              monkeypatch):
    """Principles are written at the day's first build and carried on every re-build: the re-build's explainers are
    byte for byte the stored ones. library.load is patched to raise: it stands in for a library file edited or broken
    since, which a re-build must never read."""
    q = _quiet(day_results)
    res = _release(day_results, panel, _hot_cpi(q.date), ["CPI"], entries=_early(library.load()))
    s, day = _saved(tmp_path, res)
    stored = s.load_pack(day)
    assert any(x.get("principles") for x in stored["event_explainers"]["items"])
    monkeypatch.setattr(library, "load", lambda *a, **k: pytest.fail("a re-build read the library"))
    again = _rebuilt(res, panel, stored)
    assert json.dumps(again.data_pack()["event_explainers"], sort_keys=True) == json.dumps(
        stored["event_explainers"], sort_keys=True)


def test_a_re_analysis_after_a_library_edit_writes_nothing_new_end_to_end(tmp_path, fake_sources, panel,  # noqa: F811
                                                                         monkeypatch):
    """No collaborator in the re-analysis is patched. The day is saved by the daily run with its CPI release's
    principles (library.load is patched for that first build only: it stands in for a library file whose principles
    were added before the synthetic panel's days). library.load then returns an edited library (each statement
    reworded): jobs.analyse carries the stored principles, plan 2 does not refuse, and the pack's bytes and hash are
    as stored. A pack saved before plan 5 (no principles) re-analyses byte for byte too."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    real = library.load()
    with monkeypatch.context() as m:
        m.setattr(library, "load", lambda *a, **k: _early(real))
        assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    path = tmp_path / "cache" / "results"
    pack = store.load_pack(day)
    cpi = [x for x in pack["event_explainers"]["items"] if x.get("event_key") == "CPI" and x.get("status") == "pass"]
    assert cpi and all(isinstance(x.get("principles"), list) and x["principles"] for x in cpi)
    files = (f"{day}.json", f"{day}.pack_hash")
    before = {f: (path / f).read_bytes() for f in files}
    edited = [{**e, "statement": "Reworded. " + e["statement"], "added": dt.date(2011, 1, 3)} for e in real]
    monkeypatch.setattr(library, "load", lambda *a, **k: edited)
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert {f: (path / f).read_bytes() for f in files} == before
    # A pack saved before plan 5: no principles on any item. Re-analysed, it stays without them.
    old = json.loads((path / f"{day}.json").read_text())
    for x in old["event_explainers"]["items"]:
        x.pop("principles", None)
    old["event_explainers"].pop("principles_error", None)
    (path / f"{day}.json").write_text(json.dumps(old, indent=1))
    before = {f: (path / f).read_bytes() for f in files}
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert {f: (path / f).read_bytes() for f in files} == before
    assert not any("principles" in x for x in store.load_pack(day)["event_explainers"]["items"])


def test_a_day_saved_incomplete_computes_its_principles_again_when_it_is_recomputed_complete(
        tmp_path, fake_sources, panel, monkeypatch):  # noqa: F811
    """The reviewer's F1: an incomplete save is not the day's first build. The first schedule entry saves the CPI day
    incomplete (corporate actions failed) with core CPI's ALFRED read failing, so its size is null and no principle
    fires. The next entry recomputes it complete with the read working: the principles are computed again, and
    `fired` is library.fires on the pack's own sizes, as that night's board reads it
    (test_the_packs_fired_is_the_boards_release_links_fired_on_the_same_night). Patched: corporate_actions and
    surprises.alfred_fetch stand in for the two sources failing and then answering; library.load stands in for a
    library added before the synthetic panel's days."""
    from mca.data import eodhd
    from mca.data.http import SourceError

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    entries = _early(library.load())
    monkeypatch.setattr(library, "load", lambda *a, **k: entries)
    hot = _hot_cpi(pd.Timestamp(day))

    def fetch(fail):
        def alfred_fetch(key, years=surprises.YEARS):
            def get(sid, d):
                if sid == "CPILFESL" and fail:
                    raise SourceError("ALFRED: 503")
                return hot.get(sid, [])
            return get
        return alfred_fetch

    ok_actions = eodhd.corporate_actions
    monkeypatch.setattr(eodhd, "corporate_actions", lambda *a, **k: (_ for _ in ()).throw(SourceError("EODHD: 503")))
    monkeypatch.setattr(surprises, "alfred_fetch", fetch(True))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, skip_if_saved=True) == 0
    first = store.load_pack(day)
    assert store.day_status(day) == "incomplete"
    cpi = next(x for x in first["event_explainers"]["items"] if x.get("event_key") == "CPI")
    assert not any(p.get("fired") for p in cpi.get("principles") or [])

    monkeypatch.setattr(eodhd, "corporate_actions", ok_actions)
    monkeypatch.setattr(surprises, "alfred_fetch", fetch(False))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, skip_if_saved=True) == 0
    assert store.day_status(day) == "complete"
    pack = store.load_pack(day)
    cpi = next(x for x in pack["event_explainers"]["items"] if x.get("event_key") == "CPI")
    assert cpi["principles"] == library.release_principles(entries, pack["surprises"], day, "CPI")
    assert {p["id"] for p in cpi["principles"] if p["fired"]} == {"cpi_hot_2y_up", "cpi_hot_spx_down"}
    # this world's day has cards: its model brief covers the release, so the release-day trigger stays empty
    assert pack["cards"] and release_day.release_day_trigger(pack) == []


def test_a_pre_plan_5_pack_never_fires_the_principle_rule(day_results, panel):
    pack = _cpi_pack(day_results, panel)
    for x in pack["event_explainers"]["items"]:
        x.pop("principles", None)
    assert [e["rule"] for e in release_day.release_day_trigger(pack)] == ["size"]   # the size rule still reads it


# ------------------------------------------------------------------ the template (free, behind no switch)

def test_a_null_size_release_day_stays_on_the_template_which_says_why_end_to_end(tmp_path, day_results, panel):
    """No collaborator patched: the pipeline sizes job openings on 8 releases (too few), the nightly writer runs with
    MCA_RELEASE_DAY on and the model unreachable; the stored brief is the template, and its summary carries the
    pack's stored size_reason word for word."""
    q = _quiet(day_results)
    rows = {"JTSJOL": _vintages(q.date, 8, _firsts("level", 8, 9, 7400.0, 7600.0))}
    res = _release(day_results, panel, rows, ["JOLTS"])
    it = next(i for i in res.surprises["items"] if i["series"] == "JTSJOL")
    assert it["size"] is None and it["size_reason_key"] == "too_few_releases"
    s, day = _saved(tmp_path, res)
    out = nightly.run(s, day, lambda: pytest.fail("no model on a null-size day"), now=NOW, release_day_on=True)
    assert out["action"] == "template" and out["ok"], out.get("validator")
    b = json.loads((tmp_path / "results" / f"{day}.brief.json").read_text())
    summary = "".join(seg["text"] for seg in b["rendered"]["summary"])
    assert f"was released today; its surprise is not sized: {it['size_reason']}." in summary
    assert "reason_key" not in b["draft"] and "release_day" not in b["draft"]


@pytest.mark.parametrize("case", ["sized", "zero", "null"])
def test_the_template_names_each_release_with_stored_facts_only(day_results, panel, case):
    q = _quiet(day_results)
    day = q.date
    if case == "sized":
        res = _release(day_results, panel, _hot_cpi(day), ["CPI"])
    elif case == "zero":
        f = _firsts("level", 40, 6, None, 7400.0)
        f[-1] = f[-2]                                   # at the stand-in exactly (a level's previous first print)
        res = _release(day_results, panel, {"JTSJOL": _vintages(day, 40, f)}, ["JOLTS"])
    else:
        res = _release(day_results, panel, {"JTSJOL": _vintages(day, 8, _firsts("level", 8, 9, 7400.0, 7600.0))},
                       ["JOLTS"])
    pack = res.data_pack()
    d = writer.template_draft(pack)
    for _, it in facts.released_today(pack):
        assert f"{{{{fact:pack.surprise.{it['series']}}}}}." in d["summary"]
        text = facts.resolve(f"pack.surprise.{it['series']}", pack).text
        if case == "sized":
            assert "against a stand-in of" in text and "typical surprise" in text
        elif case == "zero":
            assert it["size"] == 0 and text.endswith(", at the stand-in") and "typical" not in text
        else:
            assert text.endswith(f"its surprise is not sized: {it['size_reason']}")
    assert validate(d, pack)["ok"]


@pytest.mark.parametrize(("size", "at"), [(0.004, True), (-0.004, True), (0.0, True), (0.006, False),
                                          (-0.006, False)])
def test_a_size_that_prints_as_0_00_reads_at_the_stand_in(day_results, panel, size, at):
    """The standing sign and zero rule (the planner, 18:19Z, the reviewer's nit 1): the words follow the figure at the
    precision it prints with, so a size that prints as 0.00 reads "at the stand-in", and one that prints as 0.01
    gives the size. The stored size is set on the pack: it is the input the fact reads."""
    pack = copy.deepcopy(_cpi_pack(day_results, panel))
    i = next(i for i, it in facts.released_today(pack) if it["series"] == "CPILFESL")
    pack["surprises"]["items"][i]["size"] = size
    text = facts.resolve("pack.surprise.CPILFESL", pack).text
    if at:
        assert text.endswith(", at the stand-in") and "typical" not in text
    else:
        # the figure prints with a true minus sign (U+2212)
        assert "against a stand-in of" in text and text.endswith(
            f"a surprise of {size:.2f} typical surprises".replace("-", "\u2212"))


def test_a_day_with_no_release_is_byte_identical_with_the_switch_on_or_off(tmp_path, day_results):
    """A quiet day with no release: the template has no release sentence, and the stored brief is the same bytes with
    MCA_RELEASE_DAY on or off (the template's release sentences are behind no switch, and there are none)."""
    q = _quiet(day_results)
    pack = q.data_pack()
    assert not facts.released_today(pack) and release_day.release_day_trigger(pack) == []
    d = writer.template_draft(pack)
    assert "released today" not in d["summary"]
    assert d["summary"].endswith("No check flagged anything beyond what chance alone would produce.")
    briefs = []
    for on in (False, True):
        s, day = _saved(tmp_path / str(on), copy.deepcopy(q))
        out = nightly.run(s, day, lambda: pytest.fail("no model"), now=NOW, release_day_on=on)
        assert out["action"] == "template"
        b = json.loads((tmp_path / str(on) / "results" / f"{day}.brief.json").read_text())
        briefs.append(json.dumps({k: b[k] for k in ("draft", "rendered", "validator")}, sort_keys=True))
    assert briefs[0] == briefs[1]


# ------------------------------------------------------------------ the trigger

def test_the_principle_rule_fires_on_a_principles_whole_condition(day_results, panel):
    pack = _cpi_pack(day_results, panel)
    ex = next(x for x in pack["event_explainers"]["items"] if x["event_key"] == "CPI")
    assert {p["id"] for p in ex["principles"] if p["fired"]} == {"cpi_hot_2y_up", "cpi_hot_spx_down"}
    by_id = {e["id"]: e for e in library.current(library.load())}
    assert all(p["statement"] == by_id[p["id"]]["statement"] for p in ex["principles"])   # word for word
    assert release_day.release_day_trigger(pack) == [
        {"event_key": "CPI", "rule": "principle", "principles_fired": ["cpi_hot_2y_up", "cpi_hot_spx_down"]}]


def test_a_release_no_principle_in_force_tests_has_no_principles_key(day_results, panel):
    """The third state (the planner, 17:44Z): in force and fired -> `fired: true`; in force and not fired ->
    `fired: false`; not in force -> no key, never an empty list. The library as stored is added 2026-12-02, after
    the synthetic day, so nothing is in force: the item has no key and the pack's bytes are those of a pack built
    without principles at all."""
    q = _quiet(day_results)
    rows = _hot_cpi(q.date)
    pack = _release(day_results, panel, rows, ["CPI"], entries=library.load()).data_pack()
    ex = next(x for x in pack["event_explainers"]["items"] if x["event_key"] == "CPI")
    assert "principles" not in ex
    assert "principles_error" not in pack["event_explainers"]
    bare = _release(day_results, panel, rows, ["CPI"]).data_pack()
    assert json.dumps(pack, sort_keys=True, default=str) == json.dumps(bare, sort_keys=True, default=str)
    assert [e["rule"] for e in release_day.release_day_trigger(pack)] == ["size"]


def test_the_size_rule_a_weak_payrolls_day_with_principles_not_met(day_results, panel):
    q = _quiet(day_results)
    pack = _release(day_results, panel, _weak_jobs(q.date), ["JOBS"], entries=_early(library.load())).data_pack()
    pay = next(i for i in pack["surprises"]["items"] if i["series"] == "PAYEMS")
    assert pay["size"] is not None and pay["size"] <= -1.0
    ex = next(x for x in pack["event_explainers"]["items"] if x["event_key"] == "JOBS")
    assert ex["principles"] and not any(p["fired"] for p in ex["principles"])
    assert release_day.release_day_trigger(pack) == [{"event_key": "JOBS", "rule": "size", "principles_fired": []}]


def test_a_usually_small_release_writes_only_under_the_principle_rule(day_results, panel):
    q = _quiet(day_results)
    f = _firsts("level", 40, 8, None, 220000.0)
    f[-1] = f[-2] + 40000.0                             # claims far above the stand-in: a large size
    rows = {"ICSA": _vintages(q.date, 40, f, weekly=True)}
    pack = _release(day_results, panel, rows, ["JOBLESS_CLAIMS"]).data_pack()      # no principle in force
    it = next(i for i in pack["surprises"]["items"] if i["series"] == "ICSA")
    assert it["size"] >= 1.0
    assert release_day.release_day_trigger(pack) == []
    pack = _release(day_results, panel, rows, ["JOBLESS_CLAIMS"], entries=_early(library.load())).data_pack()
    assert [e["rule"] for e in release_day.release_day_trigger(pack)] == ["principle"]   # claims_up_2y_down met


@pytest.mark.parametrize("why", ["too_few_releases", "typical_zero"])
def test_a_null_size_never_triggers(day_results, panel, why):
    q = _quiet(day_results)
    if why == "too_few_releases":
        rows = {"JTSJOL": _vintages(q.date, 8, _firsts("level", 8, 9, 7400.0, 7600.0))}
    else:
        rows = {"JTSJOL": _vintages(q.date, 40, [7400.0] * 39 + [7500.0])}   # every earlier surprise 0: typical 0
    pack = _release(day_results, panel, rows, ["JOLTS"]).data_pack()
    it = next(i for i in pack["surprises"]["items"] if i["series"] == "JTSJOL")
    assert it["size"] is None and it["size_reason_key"] == why
    assert release_day.release_day_trigger(pack) == []


# ------------------------------------------------------------------ the model path

WORDS = {"CPI": (("The consumer price index measures the prices households pay for goods and services, and the core "
                  "measure leaves out food and energy."),
                 "Markets follow it because prices feed into the path of interest rates."),
         "JOBS": ("The employment report counts the jobs employers added and the share of people out of work.",
                  "Markets follow it because hiring feeds into spending and the path of interest rates.")}


def _reply(pack, events):
    """A reply as the model would write it from the release-day request: facts only for numbers, each principle by
    its statement's fact, the same-day caveat, and words-only explainers."""
    have = {f.name for f in facts.available(pack)}
    lines = []
    for ev in events:
        ex = next(x for _, x in facts.release_items(pack) if x["event_key"] == ev["event_key"])
        chain = sorted(n for n in have if n.startswith(f"pack.chain.{ev['event_key']}."))
        sid = next(it["series"] for _, it in facts.released_today(pack) if it["event_key"] == ev["event_key"])
        lines += [f"{{{{fact:pack.surprise.{sid}}}}}.", f"{{{{fact:{chain[0]}}}}}."]
        lines += [f"{{{{fact:pack.principle.{p['id']}}}}}: {{{{fact:pack.principle.{p['id']}.met}}}}."
                  for p in ex.get("principles") or []]
        if not ev["principles_fired"]:
            lines.append("The release met no principle's condition.")
    lines.append("These moves happened on the same day, and that alone does not show the release caused them.")
    exs = [{"event": eid, "consensus": None, "guidance": None, "fomc_tone": None,
            "what_happened": WORDS[ev["event_key"]][0], "why_it_mattered": WORDS[ev["event_key"]][1]}
           for ev, eid in zip(events, writer.release_explainer_ids(pack, events), strict=True)]
    return {"date": pack["date"], "headline": "{{fact:pack.verdict}}.", "summary": " ".join(lines),
            "explainers": exs,
            "watch_next": "{{fact:pack.next}}." if "pack.next" in have else "Nothing scheduled stands out."}


@pytest.mark.parametrize("rule", ["principle", "size"])
def test_the_release_day_brief_is_written_from_the_pack_alone_and_stamped(tmp_path, day_results, panel, rule):
    """End to end on a saved day: nightly.run with MCA_RELEASE_DAY on and MCA_EXPLAINERS off makes one write call,
    with no search tool and no research step; the request holds the pack's values and the principles' statements
    word for word; the stored draft carries the stamp, which equals release_day_trigger(pack): routing, stamping and
    the validator agree."""
    q = _quiet(day_results)
    rows = _hot_cpi(q.date) if rule == "principle" else _weak_jobs(q.date)
    res = _release(day_results, panel, rows, ["CPI"] if rule == "principle" else ["JOBS"],
                   entries=_early(library.load()))
    s, day = _saved(tmp_path, res)
    pack = s.load_pack(day)
    events = release_day.release_day_trigger(pack)
    assert [e["rule"] for e in events] == [rule]
    client = FakeClient([_msg([_text(json.dumps(_reply(pack, events)))])])
    out = nightly.run(s, day, lambda: client, now=NOW, explainers=False, release_day_on=True)
    assert out["action"] == "model" and out["ok"], out.get("validator") or out.get("result", {}).get("write")
    assert len(client.sent) == 1 and "tools" not in client.sent[0]
    sent = json.dumps(client.sent[0], ensure_ascii=False)
    ids = writer.release_explainer_ids(pack, events)
    for _, x in facts.release_items(pack):
        for p in x.get("principles") or []:
            if x["id"] in ids:
                assert json.dumps(p["statement"], ensure_ascii=False)[1:-1] in sent
    assert "web_search" not in sent
    schema = client.sent[0]["output_config"]["format"]["schema"]
    item = schema["properties"]["explainers"]["items"]["properties"]
    assert item["event"]["enum"] == ids and all(item[k] == {"type": "null", "description": item[k]["description"]}
                                                for k in ("consensus", "guidance", "fomc_tone"))
    assert "sources" not in schema["properties"] and "cards" not in schema["properties"]
    saved = s.stored_draft(day)
    assert saved["validator"]["ok"] and saved["status"] != "withheld", saved
    stored = saved["draft"]
    assert stored["reason_key"] == "release_day" and stored["release_day"] == {"events": events}
    assert stored["cards"] == [] and stored["sources"] == [] and [e["event"] for e in stored["explainers"]] == ids
    assert stored["written_by"] == "model" and stored["day_cause"] == writer.unresearched_day_cause(
        writer.UNRESEARCHED_RELEASE_DAY)
    assert stored["version"] == writer.VERSION_EXPLAINERS
    assert is_release_day(stored, pack) and validate(stored, pack)["ok"]
    assert [u["written_by"] for u in s.brief_state(day)["usage"]] == ["reserved", "model"]
    # the planner's request and the stored stamp read the same trigger
    req, _, _ = send.plan_requests(pack, 0.0, release_day=events)
    assert req["release_day"] == events


def test_over_the_cap_the_release_day_keeps_the_template_with_no_4_fallback(day_results, panel):
    """No /4 fallback on this path: when the high estimate passes a stop, the plan says no, and nightly's code brief
    for a day with no cards is the template."""
    pack = _cpi_pack(day_results, panel)
    req, _, pl = send.plan_requests(pack, cost.MONTHLY_GUARD_USD, release_day=release_day.release_day_trigger(pack))
    assert not pl["send"] and req["release_day"] and req["version"] == writer.VERSION_EXPLAINERS
    assert [c["step"] for c in req["calls"]] == ["write"] and req["explainers_plan"]["used"]
    fb = nightly.fallback_draft(pack, "guard")
    assert {k: fb[k] for k in ("headline", "summary")} == {k: writer.template_draft(pack)[k]
                                                            for k in ("headline", "summary")}


def test_the_switch_off_keeps_the_template_and_card_days_are_unchanged(tmp_path, day_results, panel, crash_pack):
    res = _release(day_results, panel, _hot_cpi(_quiet(day_results).date), ["CPI"], entries=_early(library.load()))
    s, day = _saved(tmp_path, res)
    out = nightly.run(s, day, lambda: pytest.fail("off: no model"), now=NOW, release_day_on=False)
    assert out["action"] == "template"
    assert not release_day.enabled({}) and release_day.enabled({"MCA_RELEASE_DAY": "on"})
    # a card day: the release-day facts are never listed, and the trigger is empty
    assert release_day.release_day_trigger(crash_pack) == []
    assert "pack.surprise." not in writer.facts_text(crash_pack)


def test_every_fact_the_prompt_asks_for_exists_on_the_pack(day_results, panel):
    """Each value the release-day prompt asks for (the first print, the stand-in, the surprise, its size, the typical
    surprise and its count, each chain move, each principle's statement and whether it was met) is read by a fact in
    facts.available, and each such fact is in the request's facts list."""
    pack = _cpi_pack(day_results, panel)
    avail = {f.name: f for f in facts.available(pack)}
    ex_j, ex = next((j, x) for j, x in facts.release_items(pack) if x["event_key"] == "CPI")
    names = [n for n in avail if n.startswith(("pack.surprise.", "pack.chain.CPI.", "pack.principle."))]
    read = {r["path"] for n in names for r in avail[n].facts}
    for i, it in facts.released_today(pack):
        base = f"pack.surprises.items[{i}]"
        for k in ("first_print", "proxy", "surprise", "size", "typical", "n_history"):
            assert f"{base}.{k}" in read, (it["series"], k)
    for k, step in enumerate(ex["chain"]["steps"]):
        if step.get("instrument") and step.get("observed"):
            assert f"pack.event_explainers.items[{ex_j}].chain.steps[{k}].observed.move" in read
    for k, p in enumerate(ex["principles"]):
        assert f"pack.event_explainers.items[{ex_j}].principles[{k}].statement" in read
        assert f"pack.event_explainers.items[{ex_j}].principles[{k}].fired" in read
        # the statement as the reader sees it: the stored one, word for word, rendered by code
        assert avail[f"pack.principle.{p['id']}"].text == f"the principle “{p['statement']}”"
    listed = writer.facts_text(pack, release_day=True)
    assert all(f"{{{{fact:{n}}}}}" in listed for n in names)


def test_the_validator_takes_the_trigger_for_every_writer(day_results, panel, crash_pack):
    pack = _cpi_pack(day_results, panel)
    events = release_day.release_day_trigger(pack)
    good = release_day.draft(_reply(pack, events), events)            # as send.write checks the model's reply
    assert release_day_errors(good, pack, model_draft=True) == []
    assert validate(good, pack, render({**good, "version": writer.VERSION_EXPLAINERS}, pack), model_draft=True)["ok"]
    stored = {**good, "written_by": "model", "version": writer.VERSION_EXPLAINERS}
    assert validate(stored, pack)["ok"]                                    # the stored draft, as the store checks it

    def rules(d, p=pack, model=True):
        return [e["rule"] for e in release_day_errors(d, p, model_draft=model)]

    unstamped = {k: v for k, v in good.items() if k not in release_day.STAMPED}
    # not the release-day brief: refused, and its release-day facts with it
    assert rules(unstamped) == ["empty_cards", "release_fact"]
    assert rules({**unstamped, "written_by": "model"}, model=False) == ["empty_cards", "release_fact"]   # stored too
    # a stamp that is not the trigger: refused, and the release-day facts with it (it is not the release-day brief)
    assert rules({**good, "release_day": {"events": [{**events[0], "rule": "size"}]}}) == ["release_day", "release_fact"]
    assert rules({**good, "release_day": {"events": [{**events[0], "principles_fired": []}]}}) == [
        "release_day", "release_fact"]
    quiet = _quiet(day_results).data_pack()                  # a pack that calls for no release-day brief
    assert "release_day" in rules({**good, "date": quiet["date"]}, quiet)
    # the template stays code's: an unstamped code draft with no cards is not refused, a stamped one is
    tpl = writer.template_draft(pack)
    assert rules(tpl, model=False) == []
    assert rules({**tpl, "reason_key": "release_day", "release_day": {"events": events}}, model=False) == [
        "release_day"]
    # the front end's withheld row: a cited source with sources []
    cited = copy.deepcopy(good)
    cited["explainers"][0]["what_happened"] += " A report said so {{source:1}}."
    assert "release_day" in rules(cited) and not validate({**cited, "written_by": "model",
                                                           "version": writer.VERSION_EXPLAINERS}, pack)["ok"]
    tone = copy.deepcopy(good)
    tone["explainers"][0]["consensus"] = {"value": 0.3, "units": "%", "source": 1, "quote": "0.3%"}
    assert "release_day" in rules(tone)
    other = copy.deepcopy(good)
    other["explainers"].append({**other["explainers"][0], "event": "not-a-trigger"})
    assert "release_day" in rules(other)
    unnamed = {**good, "summary": good["summary"].replace(
        "{{fact:pack.principle.cpi_hot_2y_up}}: {{fact:pack.principle.cpi_hot_2y_up.met}}.", "")}
    assert rules(unnamed) == ["release_principle"]
    # a card day's model draft may not cite the release-day facts
    assert "release_fact" in [e["rule"] for e in release_day_errors(
        {"cards": [{"id": "x"}], "summary": "{{fact:pack.surprise.CPILFESL}}."}, crash_pack, model_draft=True)]


def test_the_request_shape_and_its_cost(day_results, panel):
    pack = _cpi_pack(day_results, panel)
    events = release_day.release_day_trigger(pack)
    req = writer.build_requests(pack, release_day=events)
    assert [c["step"] for c in req["calls"]] == ["write"] and "tools" not in req["calls"][0]["body"]
    assert list(req["schema_pinned"]["properties"]) == list(writer.RELEASE_DAY_FIELDS)
    assert req["explainers"] == writer.release_explainer_ids(pack, events)
    est = cost.estimate(req, writer.MODEL)
    assert est["release_day"] and est["low"]["searches"] == 0 and est["explainers"] == 1
    assert 0 < est["low"]["usd"]["total"] < est["high"]["usd"]["total"]
    view = writer.release_day_view(pack, req["explainers"])
    assert [x["id"] for x in view["event_explainers"]["items"]] == req["explainers"]


def test_the_release_day_request_never_carries_the_nightly_re_fetch_record(day_results, panel):
    """U-B1c: the release-day brief's one call reads model_view too, so a basis record in the pack changes nothing
    in its body; the pack keeps the record."""
    from test_writer import BASIS, BASIS_TEXT

    pack = _cpi_pack(day_results, panel)
    events = release_day.release_day_trigger(pack)
    with_ = {**pack, "completeness": {**(pack.get("completeness") or {}), "basis": BASIS}}
    body = json.dumps(writer.release_day_request(with_, events))
    plain = json.dumps(writer.release_day_request(pack, events))
    assert body == plain and not any(text in plain for text in BASIS_TEXT)   # the text check cannot pass by accident
    assert json.dumps(writer.build_requests(with_, release_day=events)["calls"]) == json.dumps(
        writer.build_requests(pack, release_day=events)["calls"])
    for text in BASIS_TEXT:
        assert text not in body, text
    assert with_["completeness"]["basis"] == BASIS
