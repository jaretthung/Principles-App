"""The morning's rules one by one: typed numbers (numbers.py), freshness (fresh.py), leads (leads.py), the gate
(gate.decide_morning), the spend guards in the file store (cost.plan, store.morning_spend, total_month_spend), the
lock's rules in the file store, and the contract's refusal of [?]."""

from __future__ import annotations

import codecs
import io
from datetime import UTC, datetime

import pandas as pd
import pytest
import requests
import urllib3
from mca import gate
from mca import store as st
from mca.brief import cost as brief_cost
from mca.morning import contract as C
from mca.morning import cost, fresh, leads
from mca.morning import numbers as N

CUT = pd.Timestamp("2024-12-03T16:00:00-05:00")
WRITTEN = "2024-12-04T05:10:00-05:00"
STARTED = pd.Timestamp("2024-12-04T10:05:00Z")


# ------------------------------------------------------------------------------------------- numbers


def test_numbers_keep_sign_digits_and_class_without_rounding():
    assert N.tokens("Inflation rose 2.9% from 2.87 percent") == [("", "2.9", "%"), ("", "2.87", "%")]
    assert N.tokens("up 3 per cent and 4 pct") == [("", "3", "%"), ("", "4", "%")]
    assert N.tokens("1,000 jobs and 1000 more") == [("", "1000", ""), ("", "1000", "")]
    assert N.tokens("a 25 bp cut, 30 basis points") == [("", "25", "bp"), ("", "30", "bp")]
    assert N.tokens("$3.2 billion") == [("", "3.2", "$billion")]
    assert N.tokens("fell -1.5%") == [("-", "1.5", "%")]


def test_a_number_meets_only_its_own_class():
    assert N.unmatched("a 25 bp cut", ["cut by 25"]) == [("", "25", "bp")]
    assert N.unmatched("$3.2 billion", ["3.2%"]) == [("", "3.2", "$billion")]
    assert N.unmatched("rose 2.9%", ["rose 2.87%"]) == [("", "2.9", "%")]
    assert N.unmatched("1,000 jobs", ["1000 jobs were added"]) == []


def test_dates_are_one_token_years_are_exempt_and_clock_times_are_caught():
    assert N.tokens("on December 3, 2026") == [("date", 12, 3)]
    assert N.tokens("Dec. 3") == N.tokens("3 December") == [("date", 12, 3)]
    assert N.unmatched("on December 3", ["3 people on December 4"]) == [("date", 12, 3)]
    assert N.tokens("since 2019") == []
    assert N.clock_times("at 8:30 a.m. and 16:00") and N.tokens("at 8:30 a.m.") == []


# ------------------------------------------------------------------------------------------- freshness


def _cls(url, page_ages=(), leads_=None, gap=fresh._DEFAULT):
    sig = fresh.derive(url, list(page_ages), STARTED, leads_, WRITTEN)
    return fresh.classify(sig, CUT, gap) if gap is not fresh._DEFAULT else fresh.classify(sig, CUT)


def test_hours_ago_after_the_cut_is_fresh_to_the_hour():
    c = _cls("https://example.com/a", ["5 hours ago"])
    assert (c["status"], c["precision"]) == ("fresh", "hour")


def test_a_day_on_the_cuts_date_is_ambiguous_and_a_day_after_is_fresh():
    assert _cls("https://example.com/a", ["December 3, 2024"])["status"] == "ambiguous"
    assert _cls("https://example.com/a", ["December 4, 2024"])["status"] == "fresh"
    assert _cls("https://example.com/a", ["December 4, 2024"], gap=None)["status"] == "ambiguous"
    assert _cls("https://example.com/a")["precision"] is None


def test_stale_wins_over_a_vendor_lead_after_the_close():
    url = "https://example.com/2024/12/02/story"   # its link dates it two days before the edition
    lead = {"url": url + "/?utm_source=x", "at": "2024-12-04T01:00:00Z", "authoritative": False}
    c = _cls(url, leads_=[lead])
    assert c["status"] == "before" and c["precision"] == "day"


def test_a_lead_matches_only_its_exact_url_and_the_fed_is_to_the_minute():
    url = "https://www.federalreserve.gov/newsevents/pressreleases/monetary20241204a.htm"
    fed = {"url": url.upper().replace("/NEWSEVENTS", "/newsevents").replace("HTTPS://WWW.FEDERALRESERVE.GOV",
                                                                              "https://WWW.federalreserve.gov"),
           "at": "2024-12-04T02:31:00Z", "authoritative": True}
    c = _cls(url, leads_=[fed])
    assert c["status"] == "ambiguous"     # the path's case differs: no match
    fed["url"] = "HTTPS://WWW.FEDERALRESERVE.GOV/newsevents/pressreleases/monetary20241204a.htm/"
    c = _cls(url, leads_=[fed])
    assert (c["status"], c["precision"]) == ("fresh", "minute")
    assert c["published_at"].startswith("2024-12-03T21:31")


def test_a_lead_before_the_cut_never_makes_a_page_stale():
    lead = {"url": "https://example.com/a", "at": "2024-12-03T15:00:00Z", "authoritative": True}
    assert _cls("https://example.com/a", ["2 hours ago"], [lead])["status"] == "fresh"


def test_a_signal_after_the_edition_is_ignored():
    lead = {"url": "https://example.com/a", "at": "2024-12-04T12:00:00Z", "authoritative": True}
    assert _cls("https://example.com/a", leads_=[lead])["status"] == "ambiguous"


# ------------------------------------------------------------------------------------------- leads

FED_XML = """<?xml version="1.0"?><rss version="2.0"><channel><title>Press</title>
<item><title>Federal Reserve issues FOMC statement</title>
<link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20241204a.htm</link>
<pubDate>Wed, 04 Dec 2024 02:31:00 GMT</pubDate></item>
<item><title>No date</title><link>https://www.federalreserve.gov/x.htm</link></item>
<item><title>Not a web link</title><link>javascript:alert(1)</link><pubDate>Wed, 04 Dec 2024 02:31:00 GMT</pubDate></item>
</channel></rss>"""


def test_fed_items_keep_dated_web_links_and_are_authoritative():
    got = leads.fed_items(FED_XML)
    assert [(x["url"].rsplit("/", 1)[-1], x["at"], x["authoritative"]) for x in got] == [
        ("monetary20241204a.htm", "2024-12-04T02:31:00+00:00", True)]


class _FedServer(requests.adapters.BaseAdapter):
    """The Fed's server as it answers: 200, type text/xml with no charset, UTF-8 with a byte-order mark. requests
    itself builds the response, so its choice of encoding is the real one."""

    def __init__(self, body: bytes):
        super().__init__()
        self.body = body

    def send(self, request, **kw):
        raw = urllib3.HTTPResponse(body=io.BytesIO(self.body), status=200, headers={"Content-Type": "text/xml"},
                                   preload_content=False)
        return requests.adapters.HTTPAdapter().build_response(request, raw)

    def close(self):
        pass


def test_the_fed_feeds_are_read_as_the_server_sends_them(monkeypatch):
    # Dry run 51721153456, 2026-12-25: both feeds gave none (ParseError). With no charset requests decodes text/* as
    # ISO-8859-1, so the byte-order mark became three letters before the XML and every title's quotes were garbled.
    xml = FED_XML.replace('version="1.0"?', 'version="1.0" encoding="utf-8"?').replace(
        "Federal Reserve issues FOMC statement", "The Board\u2019s \u201cstatement\u201d")
    s = requests.Session()
    s.mount("https://www.federalreserve.gov/", _FedServer(codecs.BOM_UTF8 + xml.encode("utf-8")))
    monkeypatch.setattr(leads.http, "_SESSION", s)
    said, counts = [], {}
    got = leads.fetch(type("S", (), {"finnhub_key": None, "eodhd_key": None})(), CUT, pd.Timestamp(WRITTEN),
                      said.append, counts)
    assert said == [] and counts == {"press_all.xml": 1, "speeches.xml": 1}
    assert [(x["title"], x["at"], x["authoritative"]) for x in got] == [
        ("The Board\u2019s \u201cstatement\u201d", "2024-12-04T02:31:00+00:00", True)]


def test_finnhub_items_and_gather_dedupe_keeping_the_fed():
    rows = [{"headline": "Fed statement", "source": "Wire", "datetime": 1733279460,
             "url": "https://www.federalreserve.gov/newsevents/pressreleases/monetary20241204a.htm"},
            {"headline": "Old", "source": "Wire", "datetime": 1733000000, "url": "https://example.com/old"},
            {"headline": "No time", "source": "Wire", "url": "https://example.com/x"}]
    fh = leads.finnhub_items(rows)
    assert len(fh) == 2 and not fh[0]["authoritative"]
    got = leads.gather({"finnhub": fh, "fed": leads.fed_items(FED_XML)}, CUT, pd.Timestamp(WRITTEN))
    assert [(x["url"].rsplit("/", 1)[-1], x["authoritative"]) for x in got] == [("monetary20241204a.htm", True)]


def test_a_feed_that_fails_gives_no_leads_and_one_line(monkeypatch):
    def boom(*a, **k):
        raise ConnectionError("down")

    monkeypatch.setattr(leads.http, "get", boom)
    said = []
    got = leads.fetch(type("S", (), {"finnhub_key": "x", "eodhd_key": None})(), CUT, pd.Timestamp(WRITTEN), said.append)
    assert got == [] and len(said) == 3 and all("gave none (ConnectionError)" in s for s in said)
    assert not any("x" == w for s in said for w in s.split())


# ------------------------------------------------------------------------------------------- gate


@pytest.mark.parametrize(("utc", "go"), [("2024-12-04T09:29:00", False), ("2024-12-04T09:30:00", True),
                                          ("2024-12-04T14:29:00", True), ("2024-12-04T14:30:00", False),
                                          ("2024-07-10T08:30:00", True), ("2024-07-10T13:30:00", False)])
def test_a_scheduled_morning_goes_only_from_0430_to_0929_new_york(utc, go):
    d = gate.decide_morning(datetime.fromisoformat(utc).replace(tzinfo=UTC), "schedule")
    assert d.go is go
    assert d.args == (["morning", "--date", d.day, "--send"] if go else [])


def test_a_morning_by_hand_always_goes_and_checks_its_date():
    d = gate.decide_morning(datetime(2024, 12, 4, 23, 0, tzinfo=UTC), "workflow_dispatch", "2024-12-05")
    assert d.go and d.day == "2024-12-05" and d.args == ["morning", "--date", "2024-12-05", "--send"]
    assert not gate.decide_morning(datetime(2024, 12, 4, 10, 0, tzinfo=UTC), "push").go
    with pytest.raises(ValueError):
        gate.decide_morning(datetime(2024, 12, 4, 10, 0, tzinfo=UTC), "workflow_dispatch", "2024-11-31")


# ------------------------------------------------------------------------------------------- spend


def test_the_morning_ceiling_on_the_high_estimate():
    assert not cost.plan(1.38, 34.0, 34.0)["send"]
    assert cost.plan(1.38, 33.0, 33.0)["send"]
    assert not cost.plan(1.51, 0, 0)["send"]
    assert not cost.plan(1.38, brief_cost.MONTHLY_GUARD_USD - 1.0, 0)["send"]


NOW = pd.Timestamp("2024-12-20T10:10:00Z")


def _reserve(s, day, usd, at=NOW, second=False):
    return s.record_morning_usage({"date": day, "at": at, "kind": "reserved", "cost_usd": usd,
                                   "second_paid": second, "entry": {}})


def _close(s, rid, day, usd, at=NOW):
    s.record_morning_usage({"date": day, "at": at, "kind": "settled" if usd else "released", "reservation": rid,
                            "cost_usd": usd, "entry": {}})


def test_cache_store_morning_spend_counts_reservations_and_this_month_only(tmp_path):
    s = st.CacheStore(tmp_path)
    _close(s, _reserve(s, "2024-12-02", 1.4), "2024-12-02", 1.1)
    _reserve(s, "2024-12-03", 1.3)                                       # never closed: counts at 1.3
    _close(s, _reserve(s, "2024-11-29", 1.4, at=pd.Timestamp("2024-11-29T10:00Z")), "2024-11-29", 1.0,
           at=pd.Timestamp("2024-11-29T10:05Z"))                       # last month
    assert s.morning_spend(NOW) == pytest.approx(2.4)
    assert s.total_month_spend(NOW) == pytest.approx(2.4)


def test_morning_spend_reaches_the_nightly_writers_month_guard(tmp_path):
    """The M-a case: morning spend in the store, plus the nightly's own high estimate, passes the shared guard, so
    the nightly writer's plan (send.plan_requests on store.total_month_spend, as nightly.run reads it) refuses."""
    import json
    from pathlib import Path

    from mca.brief import send

    root = Path(__file__).resolve().parents[2]
    pk = {b["date"]: b["data_pack"] for b in json.loads((root / "web/fixtures/briefs.json").read_text())["briefs"]}
    nightly_pack = pk["2024-12-03"]
    _, est, free = send.plan_requests(nightly_pack, st.CacheStore(tmp_path / "empty").total_month_spend(NOW))
    high = est["high"]["usd"]["total"]
    assert free["send"] and high > 0
    under, over = st.CacheStore(tmp_path / "under"), st.CacheStore(tmp_path / "over")
    for s, usd in ((under, brief_cost.MONTHLY_GUARD_USD - high - 0.5), (over, brief_cost.MONTHLY_GUARD_USD - high + 0.01)):
        _close(s, _reserve(s, "2024-12-02", usd, second=True), "2024-12-02", usd)
        assert s.total_month_spend(NOW) == pytest.approx(usd)
    assert send.plan_requests(nightly_pack, under.total_month_spend(NOW))[2]["send"]
    assert not send.plan_requests(nightly_pack, over.total_month_spend(NOW))[2]["send"]
    # an unclosed morning reservation counts the same way
    held = st.CacheStore(tmp_path / "held")
    _reserve(held, "2024-12-02", brief_cost.MONTHLY_GUARD_USD - high + 0.01)
    assert not send.plan_requests(nightly_pack, held.total_month_spend(NOW))[2]["send"]


def test_cache_store_lock_rules(tmp_path):
    s = st.CacheStore(tmp_path)
    r0 = _reserve(s, "2024-12-04", 1.2)
    with pytest.raises(st.MorningLockHeld):
        _reserve(s, "2024-12-04", 1.2)
    assert _reserve(s, "2024-12-04", 1.2, second=True)                 # --second-paid passes
    _close(s, r0, "2024-12-04", 0)                                       # released: the next try is free
    r1 = _reserve(s, "2024-12-04", 1.2)
    assert [x["gen"] for x in s.morning_state("2024-12-04")["usage"] if x["id"] == r1] == [1]
    with pytest.raises(ValueError):
        _close(s, r0, "2024-12-04", 0)                                   # closed once
    with pytest.raises(ValueError):
        s.record_morning_usage({"date": "2024-12-04", "kind": "released", "reservation": r1, "cost_usd": 0.5,
                                "entry": {}})                           # a release costs nothing
    with pytest.raises(ValueError):
        s.record_morning_usage({"date": "2024-12-04", "kind": "code", "cost_usd": 0, "second_paid": True,
                                "entry": {}})


def test_contract_check_refuses_question_mark_segments(request):
    eds = request.getfixturevalue("morning_eds")
    r = next(e for e in eds.values() if e["written_by"] == "model")
    seg = r["stories"][0]["what_happened"][0][0]
    seg["text"] = "Something [?] happened."
    assert any("[?]" in p for p in C.check(r))


@pytest.fixture()
def morning_eds():
    import copy
    import json
    from pathlib import Path

    from mca.morning import sample

    root = Path(__file__).resolve().parents[2]
    packs = {b["date"]: b["data_pack"] for b in json.loads((root / "web/fixtures/briefs.json").read_text())["briefs"]}
    return {e["date"]: copy.deepcopy(e) for e in sample.editions(packs)["editions"]}


def test_the_manual_morning_task_gets_the_key_and_the_override_only_with_their_boxes():
    from pathlib import Path

    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    env = {line.strip().split(":", 1)[0]: line.strip().split(":", 1)[1].strip() for line in wf.splitlines()
           if line.strip().startswith(("ANTHROPIC_API_KEY:", "MCA_WRITER_SEND:", "MCA_MORNING:", "MCA_SECOND_PAID:"))}
    assert "(inputs.task == 'morning' && inputs.send)" in env["ANTHROPIC_API_KEY"]
    assert env["MCA_WRITER_SEND"] == "${{ (inputs.task == 'write' || inputs.task == 'morning') && inputs.send && '1' || '' }}"
    assert env["MCA_MORNING"] == "${{ inputs.task == 'morning' && vars.MCA_MORNING || '' }}"
    assert env["MCA_SECOND_PAID"] == ("${{ inputs.task == 'morning' && inputs.send && inputs.second_paid && '1' "
                                      "|| '' }}")
    box = wf[wf.index("      second_paid:"):wf.index("# Shared with daily.yml")]
    assert "type: boolean" in box and "default: false" in box
    assert "morning.yml" not in wf and not (Path(__file__).resolve().parents[2] / ".github" / "workflows" /
                                            "morning.yml").exists()
