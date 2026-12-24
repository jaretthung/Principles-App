"""Past-case research (casestudies.py) on a file store and a fake client: no network, no key."""

import json
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace as NS

import pandas as pd
import pytest
from test_send import FakeClient, _msg, _text

from mca import casestudies as cs
from mca import store as st
from mca.brief import cost
from mca.brief.sample import sample_draft

NOW = pd.Timestamp("2026-12-02T23:30:00Z")


@pytest.fixture
def saved(tmp_path, day_results, plants):
    res = day_results[plants.chip_crash]
    res.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(res, "report")
    pack = json.loads(json.dumps(res.data_pack()))
    day = str(res.date.date())
    keep_brief(s, day, pack)
    return s, day, pack


def keep_brief(s, day, pack):
    """The night's brief, kept: cases wait for it (a brief not kept may still be retried and spend)."""
    s.save_brief(day, sample_draft(pack), usage={"at": NOW.isoformat(), "written_by": "model", "run": "nightly",
                                                 "cost_usd": 0.73})


def _first(pack):
    return cs.pending(pack, set())[0]


def _page_age(day: str, plus: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=plus)).strftime("%B %d, %Y")


def _record(case, url="https://example.com/a", basis="reported", gist="The company cut its outlook for the year.",
            reported="The company cut its outlook before the open [1].", **kw):
    return {"ticker": case["ticker"], "date": case["date"], "basis": basis, "reported": reported,
            "reading": "Nothing else turned up.", "cause_type": kw.pop("cause_type", "own_results"), "via": [],
            "sources": [{"url": url, "title": "A story", "publisher": "Example News", "published": "",
                         "gist": gist}], **kw}


def _replies(case, record=None, plus=1, cited="Shares fell sharply after the maker of chips cut its outlook for "
                                                "the full year on weak demand from carmakers"):
    search = NS(type="server_tool_use", name="web_search", id="s1", input={"query": f"{case['ticker']} shares fall"})
    result = NS(type="web_search_tool_result", tool_use_id="s1",
                content=[NS(url="https://example.com/a", title="A story", page_age=_page_age(case["date"], plus))])
    notes = NS(type="text", text="The company cut its outlook.", citations=[NS(cited_text=cited)])
    rec = record if record is not None else _record(case)
    return [_msg([search, result, notes], server_tool_use={"web_search_requests": 1}),
            _msg([_text(json.dumps(rec))])]


def test_the_switch_is_off_unless_it_says_on():
    assert not cs.enabled({}) and not cs.enabled({"MCA_CASES": "true"}) and cs.enabled({"MCA_CASES": "on"})


def test_pending_cases_come_in_card_order_once_each_and_skip_researched_ones(saved):
    _, _, pack = saved
    items = [i for c in pack["cards"] for i in (c.get("past_cases") or {}).get("items") or []]
    todo = cs.pending(pack, set())
    keys = [cs.key(i["ticker"], i["date"]) for i in todo]
    assert len(keys) == len(set(keys)) == len({cs.key(i["ticker"], i["date"]) for i in items}) > 0
    assert cs.pending(pack, {keys[0]})[0] is not todo[0]
    assert [cs.key(i["ticker"], i["date"]) for i in cs.pending(pack, {keys[0]})] == keys[1:]


def test_the_model_is_never_told_what_followed(saved):
    _, _, pack = saved
    item = _first(pack)
    case = cs.case_input(item, "Some Corp")
    text = json.dumps(cs.requests(case))
    assert "outcome" not in json.dumps(case) and "window" not in json.dumps(case)
    for leak in ("swings_1", "swings_5", "swings_20", "give_back", "follow", "sessions_after", "benchmark_pct"):
        assert leak not in text
    assert case["move"]["return_pct"] == pytest.approx(round(item["move"]["return"] * 100, 2))


def test_the_checks(saved):
    _, _, pack = saved
    case = cs.case_input(_first(pack))
    searched = {"https://example.com/a"}
    same = {"https://example.com/a": (date.fromisoformat(case["date"]) + timedelta(days=1)).isoformat()}
    late = {"https://example.com/a": (date.fromisoformat(case["date"]) + timedelta(days=30)).isoformat()}
    passage = ["Shares fell sharply after the maker of chips cut its outlook for the full year on weak demand"]
    ok = cs.validate(_record(case), case, searched, same, passage)
    assert ok["ok"], ok["errors"]
    assert ok["counts"] == {"in_window": 1, "later": 0, "undated": 0}

    def errors(rec, dates=same):
        return " | ".join(cs.validate(rec, case, searched, dates, passage)["errors"])

    assert "day+3" in errors(_record(case), late)                       # hindsight cannot confirm a cause
    assert cs.validate(_record(case), case, searched, late, passage)["sources"][0]["later"]
    assert "copies" in errors(_record(case, gist="the maker of chips cut its outlook for the full year"))
    assert "figure" in errors(_record(case, gist="Revenue fell 12% on the year."))
    assert "figure" in errors({**_record(case), "reading": "It fell $4 a share."})
    assert "not among the search results" in errors(_record(case, url="https://elsewhere.com/x"))
    assert "none_found" in errors(_record(case, basis="unexplained", reported=""))
    assert "must be empty" in errors(_record(case, basis="inferred"))
    assert "citing" in errors(_record(case, reported="The company cut its outlook."))
    assert "at most 200" in errors(_record(case, gist="x " * 120))
    assert "not " in errors({**_record(case), "date": "1999-01-04"})
    assert cs.validate(_record(case, basis="unexplained", reported="", cause_type="none_found"), case, searched,
                       same, passage)["ok"]


def test_slots_leave_the_day_within_its_cap_after_the_brief():
    assert cs.slots(3.27, 0.38) == 6                       # the design's worst brief: six cases still fit
    assert cs.slots(5.00, 0.38) == 2
    assert cs.slots(5.90, 0.38) == 0
    assert cs.slots(1.00, 0.38, done_today=5) == 1
    for spent in (0.0, 2.5, 4.4, 5.99):
        assert spent + cs.slots(spent, 0.38) * 0.38 <= cost.DAILY_CAP_USD + 1e-9


def test_a_night_researches_reserves_first_keeps_the_record_and_counts_the_cost(saved):
    s, day, pack = saved
    todo = cs.pending(pack, set())
    replies = []
    for item in todo:
        replies += _replies(cs.case_input(item))
    client = FakeClient(replies)
    out = cs.run(s, day, lambda: client, now=NOW)
    assert out["action"] == "researched" and out["ok"] and all(d["ok"] for d in out["done"])
    n = len(out["done"])
    assert 0 < n <= cs.MAX_SLOTS and len(client.sent) == 2 * n
    assert not client.sent[0]["output_config"].get("format") and client.sent[1]["output_config"]["format"]
    usage = [u for u in json.loads((s.root / "results" / f"{day}.brief.json").read_text())["usage"]
             if u.get("run") == "cases"]
    assert [u["written_by"] for u in usage[:2]] == ["reserved", "model"] and usage[1]["settles"] == usage[0]["reservation"]
    rows = s.case_research()
    assert len(rows) == n and all(r["hindsight"] for r in rows.values())
    spent = sum(d["cost_usd"] for d in out["done"])
    assert s.total_month_spend(NOW) == pytest.approx(spent + 0.73)        # counted once, not twice (+ the brief)
    again = cs.run(s, day, lambda: pytest.fail("nothing left to send"), now=NOW) if n == len(todo) else None
    assert again is None or again["action"] == "none"


def test_nothing_is_sent_past_the_month_limit_or_without_a_reservation(saved):
    s, day, _ = saved
    class Spent(st.CacheStore):          # spent on earlier days: this day's row still has room
        def total_month_spend(self, now=None):
            return cs.MONTH_LIMIT_USD - 0.05

    out = cs.run(Spent(s.root), day, lambda: pytest.fail("over the month limit"), now=NOW)
    assert out["action"] == "none" and "limit for cases" in out["skipped"][0]["why"]

    class NoLedger(st.CacheStore):
        def record_usage(self, *_a, **_k):
            raise OSError("read-only")

    s2 = NoLedger(s.root)
    out = cs.run(s2, day, lambda: pytest.fail("no reservation, no call"), now=NOW)
    assert out["action"] == "blocked"


def test_a_failed_call_records_what_was_paid_and_stops(saved):
    s, day, pack = saved
    case = cs.case_input(_first(pack))
    client = FakeClient([_replies(case)[0]])            # the write call finds no reply: an error after paying
    out = cs.run(s, day, lambda: client, now=NOW)
    assert out["action"] == "unreachable" and not out["done"]
    usage = json.loads((s.root / "results" / f"{day}.brief.json").read_text())["usage"]
    assert usage[-1]["settles"] == usage[-2]["reservation"] and usage[-1]["cost_usd"] > 0
    assert s.total_month_spend(NOW) == pytest.approx(usage[-1]["cost_usd"] + 0.73)   # the kept brief's too
    assert not s.case_research()


def test_a_record_that_fails_its_checks_is_kept_and_shown_as_not_passed(saved):
    s, day, pack = saved
    item = _first(pack)
    case = cs.case_input(item)
    bad = _record(case, gist="Revenue fell 12%.")
    out = cs.run(s, day, lambda: FakeClient([*_replies(case, bad), _msg([_text(json.dumps(bad))])]), now=NOW)
    assert out["done"][0]["ok"] is False
    stored = s.case_research()[cs.key(item["ticker"], item["date"])]
    assert stored["validator"]["ok"] is False
    cards = json.loads(json.dumps(pack["cards"]))
    cs.attach_research(cards, s.case_research())
    hit = [i for c in cards for i in c["past_cases"]["items"] if (i["ticker"], i["date"]) == (item["ticker"], item["date"])]
    assert hit and all(i["cause"] is None and i["cause_status"] == cs.FAILED for i in hit)


def test_a_passed_record_reaches_the_page_with_its_label_and_gists(saved):
    s, day, pack = saved
    item = _first(pack)
    cs.run(s, day, lambda: FakeClient(_replies(cs.case_input(item))), now=NOW)
    cards = json.loads(json.dumps(pack["cards"]))
    cs.attach_research(cards, s.case_research())
    i = next(i for c in cards for i in c["past_cases"]["items"] if (i["ticker"], i["date"]) == (item["ticker"], item["date"]))
    assert i["cause_status"] == cs.RESEARCHED and i["cause"]["label"].startswith("Past case")
    assert i["cause"]["basis"] == "reported" and i["cause"]["sources"][0]["gist"] and not i["cause"]["sources"][0]["later"]


def test_research_cost_is_counted_once_whichever_record_holds_it():
    assert st.total_spend(10.0, 2.0, 2.0) == 10.0          # ledger and table agree
    assert st.total_spend(10.0, 2.0, 3.5) == 11.5          # a row whose ledger entry was lost still counts
    assert st.total_spend(10.0, 2.0, 0.0) == 10.0          # a held reservation counts though no row exists


def test_only_the_research_and_the_store_name_the_table():
    src = Path(cs.__file__).parent
    named = sorted(str(p.relative_to(src)) for p in src.rglob("*.py") if "case_studies" in p.read_text())
    assert named == ["casestudies.py", "store.py"], named
    assert "case_studies" not in (src / "stats" / "causes.py").read_text()


def test_the_postgres_store_keeps_cases_and_counts_their_cost_once(pg_url):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into instruments (ticker, asset_class) values ('TXN', 'stock')")
        c.execute("insert into briefs (date, data_pack, text_plain, pack_hash) values ('2026-12-02', '{}', 'x', 'h')")
    s = st.PgStore(pg_url)
    try:
        assert s.has_case_table() and s.cases_done() == set() and s.total_month_spend(NOW) == 0
        rid = "r1"
        s.record_usage("2026-12-02", {"at": NOW.isoformat(), "run": "cases", "case": ["TXN", "2018-01-24"],
                                      "written_by": "reserved", "reservation": rid, "cost_usd": 0.5})
        assert s.total_month_spend(NOW) == pytest.approx(0.5)                # held before paying
        s.save_case({"ticker": "TXN", "day": "2018-01-24", "research": {"basis": "unexplained"}, "sources": [],
                     "model": "m", "usage": {}, "cost_usd": 0.2, "validator": {"ok": True},
                     "research_version": cs.VERSION, "researched_at": NOW.isoformat()})
        s.record_usage("2026-12-02", {"at": NOW.isoformat(), "run": "cases", "case": ["TXN", "2018-01-24"],
                                      "written_by": "model", "settles": rid, "cost_usd": 0.2})
        assert s.cases_done() == {("TXN", "2018-01-24")}
        assert s.case_research()[("TXN", "2018-01-24")]["validator"] == {"ok": True}
        assert s.research_spend(NOW) == pytest.approx(0.2) and s.total_month_spend(NOW) == pytest.approx(0.2)
        assert s.total_month_spend(pd.Timestamp("2027-01-05T00:00:00Z")) == 0
        with pytest.raises(psycopg.errors.UniqueViolation):                 # written once, never replaced
            s.save_case({"ticker": "TXN", "day": "2018-01-24", "research": {"basis": "inferred"}, "sources": [],
                         "model": "m", "usage": {}, "cost_usd": 0.3, "validator": {"ok": False},
                         "research_version": cs.VERSION, "researched_at": NOW.isoformat()})
        assert s.case_research()[("TXN", "2018-01-24")]["research"] == {"basis": "unexplained"}
        s.save_case({"ticker": "TXN", "day": "2018-01-25", "research": {}, "sources": [], "model": "m", "usage": {},
                     "cost_usd": 0.3, "validator": {"ok": False}, "research_version": cs.VERSION,
                     "researched_at": NOW.isoformat()})                       # a row with no ledger entry
        assert s.total_month_spend(NOW) == pytest.approx(0.5)               # the table holds more: it counts
        with psycopg.connect(pg_url, autocommit=True) as c, pytest.raises(psycopg.errors.CheckViolation):
            c.execute("update case_studies set cost_usd = 0")               # 0800: not even the table owner
    finally:
        s.close()


def test_a_case_paid_for_twice_is_not_sent_again(saved):
    s, day, pack = saved
    item = _first(pack)
    k = list(cs.key(item["ticker"], item["date"]))
    for _ in range(cs.MAX_PAID_PER_CASE):
        s.record_usage(day, {"at": NOW.isoformat(), "run": "cases", "case": k, "written_by": "model",
                             "cost_usd": 0.01, "error": "unreachable"})
    rest = cs.pending(pack, {tuple(k)})
    client = FakeClient([r for i in rest for r in _replies(cs.case_input(i))])
    out = cs.run(s, day, lambda: client, now=NOW)
    assert {"case": tuple(k), "why": f"{cs.MAX_PAID_PER_CASE} paid attempts already (at most "
                                     f"{cs.MAX_PAID_PER_CASE}, ever)"} in out["skipped"]
    assert tuple(k) not in {d["case"] for d in out["done"]}


def test_a_case_is_written_once(tmp_path):
    s = st.CacheStore(tmp_path)
    r = {"ticker": "TXN", "day": "2018-01-24", "research": {}, "sources": [], "cost_usd": 0.1}
    s.save_case(r)
    with pytest.raises(ValueError, match="never rewritten"):
        s.save_case(r)


def test_the_manual_cases_task_gets_the_key_only_with_the_send_box_and_the_switch_on():
    from pathlib import Path

    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    assert "alfred, cases, earnprobe, earnbackfill, gkg" in wf
    key = next(line.strip() for line in wf.splitlines() if line.strip().startswith("ANTHROPIC_API_KEY:"))
    # Exactly three ways to the key: write with the box, cases with the box while MCA_CASES is "on", or morning
    # with the box.
    assert key == ("ANTHROPIC_API_KEY: ${{ ((inputs.task == 'write' && inputs.send) || (inputs.task == 'cases' && "
                   "inputs.send && vars.MCA_CASES == 'on') || (inputs.task == 'morning' && inputs.send)) && "
                   "secrets.ANTHROPIC_API_KEY || '' }}")
    assert "MCA_CASES: ${{ inputs.task == 'cases' && vars.MCA_CASES || '' }}" in wf


def test_no_case_is_researched_while_the_brief_is_not_kept(tmp_path, day_results, plants):
    res = day_results[plants.chip_crash]
    res.completeness = {"complete": True, "reasons": []}
    s = st.CacheStore(tmp_path)
    s.save_day(res, "report")
    day = str(res.date.date())
    def send():
        pytest.fail("no call while the brief may still be retried")

    out = cs.run(s, day, send, now=NOW)                       # no brief yet
    assert out["action"] == "none" and "not kept" in out["note"]
    pack = json.loads(json.dumps(res.data_pack()))
    s.save_brief(day, sample_draft(pack), usage={"at": NOW.isoformat(), "written_by": "code", "run": "nightly",
                                                 "fallback_reason": "unreachable", "cost_usd": 0.4})
    out = cs.run(s, day, send, now=NOW)                       # an unreachable brief is retried by a later entry
    assert out["action"] == "none" and "not kept" in out["note"]


def test_the_high_estimate_covers_research_ones_real_bounds(saved):
    _, _, pack = saved
    case = cs.case_input(_first(pack))
    reqs = cs.requests(case)
    est = cs.estimate(reqs)
    p = cost.PRICES[cs.MODEL]
    # Output alone at every call's max_tokens: (1 + MAX_RESUMES) research calls and WRITE_ATTEMPTS writes.
    out_usd = ((1 + cs.MAX_RESUMES) * cs.RESEARCH_MAX_TOKENS + cs.WRITE_ATTEMPTS * cs.WRITE_MAX_TOKENS) * p["output"] / 1e6
    assert est["high"] > out_usd and est["low"] < est["high"]
    assert reqs["research"]["max_tokens"] == cs.RESEARCH_MAX_TOKENS and reqs["write"]["max_tokens"] == cs.WRITE_MAX_TOKENS


def test_a_case_resumes_a_paused_research_turn_at_most_once(saved):
    _, _, pack = saved
    case = cs.case_input(_first(pack))
    paused = [_msg([_text("still searching")], stop="pause_turn") for _ in range(6)]
    client = FakeClient(paused)
    res = cs.research_one(client, case)              # the writes get the same unusable reply: not kept
    assert sum(1 for b in client.sent if not b["output_config"].get("format")) == 1 + cs.MAX_RESUMES
    assert len(client.sent) == 1 + cs.MAX_RESUMES + cs.WRITE_ATTEMPTS and not res["validator"]["ok"]


def test_paid_attempts_count_for_life_not_per_month(saved):
    s, day, pack = saved
    k = list(cs.key(_first(pack)["ticker"], _first(pack)["date"]))
    for _ in range(cs.MAX_PAID_PER_CASE):                   # two months ago
        s.record_usage(day, {"at": "2026-10-03T23:30:00+00:00", "run": "cases", "case": k, "written_by": "model",
                             "cost_usd": 0.01, "error": "unreachable"})
    assert cs._paid_ever(s)[tuple(k)] == cs.MAX_PAID_PER_CASE
    rest = cs.pending(pack, {tuple(k)})
    out = cs.run(s, day, lambda: FakeClient([r for i in rest for r in _replies(cs.case_input(i))]), now=NOW)
    assert tuple(k) not in {d["case"] for d in out["done"]}
    assert any(x["case"] == tuple(k) and "ever" in x["why"] for x in out["skipped"])


def test_a_resave_after_research_keeps_the_pack_and_its_brief(tmp_path, day_results, plants, panel):
    """A by-hand re-save of a day whose past cases were researched since must not change the stored pack:
    a new hash would clear the kept brief and let the next entry pay for another. The page reads the research
    from the table (past_cases.md), so the pack never carries it."""
    import copy

    from mca import jobs

    def save():
        res = copy.deepcopy(day_results[plants.chip_crash])
        res.completeness = {"complete": True, "reasons": []}
        jobs.finish(None, s, res, panel, log_fn=lambda *_: None)
        return str(res.date.date())

    s = st.CacheStore(tmp_path)
    day = save()
    pack = s.load_pack(day)
    keep_brief(s, day, pack)
    item = _first(pack)
    s.save_case({"ticker": item["ticker"], "day": item["date"], "research": {"basis": "reported"}, "sources": [],
                 "model": "m", "usage": {}, "cost_usd": 0.5, "validator": {"ok": True}, "research_version": cs.VERSION,
                 "researched_at": NOW.isoformat()})
    before = s.stored_pack_hash(day)
    assert s.brief_state(day)["rendered"]
    save()
    assert s.stored_pack_hash(day) == before and s.brief_state(day)["rendered"]
    i = next(i for c in s.load_pack(day)["cards"] for i in (c.get("past_cases") or {}).get("items", [])
             if (i["ticker"], i["date"]) == (item["ticker"], item["date"]))
    assert i["cause"] is None and i["cause_status"] == cs.NOT_RESEARCHED


def _cli_cases(monkeypatch, tmp_path, writer, key):
    from mca import cli

    monkeypatch.setenv("MCA_CASES", "on")
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    for name, value in (("MCA_WRITER", writer), ("ANTHROPIC_API_KEY", key)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    monkeypatch.setattr(cs, "run", lambda *a, **k: pytest.fail("nothing may be reserved or sent"))
    return cli.main(["cases", "2026-12-02", "--nightly", "--reports", str(tmp_path / "reports")])


def test_the_cases_step_says_so_and_reserves_nothing_with_the_writer_off_or_no_key(saved, tmp_path, monkeypatch,
                                                                                   capsys):
    s, day, _ = saved
    before = json.dumps(s.brief_state(day), sort_keys=True, default=str)
    # The writer off: no brief is ever kept, so cases would never run. The log says so in plain words.
    assert _cli_cases(monkeypatch, tmp_path, writer=None, key="k") == 0
    assert "MCA_WRITER is not 'on'" in capsys.readouterr().out
    # MCA_CASES on, the send box unticked (no key): exit before any reservation, not a reservation and a $0 settle.
    assert _cli_cases(monkeypatch, tmp_path, writer="on", key=None) == 0
    out = capsys.readouterr().out
    assert "no model key reached this step" in out and "Nothing reserved" in out
    assert json.dumps(s.brief_state(day), sort_keys=True, default=str) == before


def test_both_cases_steps_see_the_writer_switch():
    wf = Path(__file__).resolve().parents[2] / ".github" / "workflows"
    # A write task gets the switch only with the send box ticked: `write <day> --nightly --force` re-writes a stored
    # code-written brief by hand; without the box no key reaches the job and nothing is sent.
    assert ("MCA_WRITER: ${{ (inputs.task == 'cases' || inputs.task == 'morning' || (inputs.task == 'write' && "
            "inputs.send)) && vars.MCA_WRITER || '' }}") in (wf / "manual.yml").read_text()
    daily = (wf / "daily.yml").read_text()
    step = daily[daily.index("- name: Research past cases"):daily.index("- name: Score views")]
    assert "MCA_WRITER: ${{ vars.MCA_WRITER }}" in step


def test_a_case_that_costs_more_than_its_high_stops_the_night(saved, monkeypatch):
    s, day, pack = saved
    todo = cs.pending(pack, set())
    assert len(todo) >= 2
    replies = []
    for item in todo:
        replies += _replies(cs.case_input(item))
    client = FakeClient(replies)
    real = cs.research_one

    def dear(*a, **k):        # code-run searches can pass max_uses: the settled cost beats the high estimate
        res = real(*a, **k)
        return {**res, "spent_usd": 5.0}

    monkeypatch.setattr(cs, "research_one", dear)
    out = cs.run(s, day, lambda: client, now=NOW)
    assert len(out["done"]) == 1 and out["overrun"]["spent_usd"] == 5.0 and out["overrun"]["high_usd"] < 5.0
    assert "no further case tonight" in out["note"]
    assert len(client.sent) == 2                       # the second case was never sent
