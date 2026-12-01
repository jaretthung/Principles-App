"""brief-draft/4: each source's gist, whenever the writer runs; /3 stays readable (gist=False)."""

import json
from types import SimpleNamespace as NS

import pytest
from test_send import FakeClient, _msg, _text

from mca import store as st
from mca.brief import nightly, send, writer
from mca.brief.render import render
from mca.brief.sample import EXAMPLE_SOURCE, sample_draft
from mca.brief.schema import GIST_RULE, VERSION, VERSION_GIST
from mca.brief.validate import validate

PASSAGE = "The commerce department said on Monday it would restrict exports of advanced chips to more countries"
GOOD = "New export rules for advanced chips were announced the evening before."


@pytest.fixture(scope="module")
def pack(day_results, plants):
    return json.loads(json.dumps(day_results[plants.chip_crash].data_pack()))


def _draft(pack, gist=None):
    d = sample_draft(pack, example_source=True)
    d["sources"] = [{k: v for k, v in s.items() if k != "synthetic"} | ({"gist": gist} if gist is not None else {})
                    for s in d["sources"]]
    return d


def test_off_the_request_is_brief_draft_3_and_on_it_asks_every_source_for_a_gist(pack):
    off, on = writer.build_requests(pack), writer.build_requests(pack, gist=True)
    assert off["version"] == VERSION and on["version"] == VERSION_GIST
    w_off, w_on = off["calls"][1]["body"], on["calls"][1]["body"]
    assert "gist" not in json.dumps(w_off) and GIST_RULE not in json.dumps(w_off)
    src = on["schema_pinned"]["properties"]["sources"]["items"]
    assert "gist" in src["required"] and src["properties"]["gist"]["maxLength"] == 200
    assert GIST_RULE in w_on["system"][0]["text"] and VERSION_GIST in w_on["messages"][0]["content"][-1]["text"]
    assert off["calls"][0]["body"] == on["calls"][0]["body"]                 # research is the same either way


def test_a_brief_draft_4_needs_a_gist_in_our_own_words(pack):
    def errors(d, **kw):
        v = validate(d, pack, render(d, pack), **kw)
        return [e["detail"] for e in v["errors"] if e["rule"] == "gist"]

    assert errors(_draft(pack)) == []                                        # /3: no gist asked
    assert errors({**_draft(pack), "version": VERSION_GIST})                 # /4 without one
    assert errors({**_draft(pack, GOOD), "version": VERSION_GIST}, passages=[PASSAGE]) == []
    assert errors({**_draft(pack, "Shares fell 7% after the rules."), "version": VERSION_GIST})
    assert errors({**_draft(pack, "x" * 201), "version": VERSION_GIST})
    copied = "It said it would restrict exports of advanced chips to more countries."
    assert errors({**_draft(pack, copied), "version": VERSION_GIST}, passages=[PASSAGE])
    assert errors({**_draft(pack, copied), "version": VERSION_GIST}) == []   # no passages given: not checked
    assert render({**_draft(pack, GOOD), "version": VERSION_GIST}, pack).to_dict()["version"] == VERSION_GIST
    assert render(_draft(pack), pack).to_dict()["version"] == VERSION


def _turns():
    search = NS(type="server_tool_use", name="web_search", id="s1", input={"query": "chip export rules"})
    result = NS(type="web_search_tool_result", tool_use_id="s1",
                content=[NS(url=EXAMPLE_SOURCE["url"], title=EXAMPLE_SOURCE["title"], page_age="2 hours ago")])
    notes = NS(type="text", text="New export rules, the evening before.", citations=[NS(cited_text=PASSAGE)])
    return [_msg([search, result, notes], server_tool_use={"web_search_requests": 1})]


def test_the_writer_rejects_a_copied_gist_and_the_rewrite_passes(pack):
    copied = _draft(pack, "It would restrict exports of advanced chips to more countries, the department said.")
    client = FakeClient([*_turns(), _msg([_text(json.dumps(copied))]), _msg([_text(json.dumps(_draft(pack, GOOD)))])])
    res = send.run(client, pack, gist=True, count_tokens=False)
    assert res["research"]["passages"] == [{"url": None, "text": PASSAGE}]
    first, last = res["write"]["attempts"]
    assert any("copies" in p for p in first["problems"]) and res["ok"]
    assert last["rendered"]["version"] == VERSION_GIST and last["rendered"]["sources"][0]["gist"] == GOOD


def test_the_nightly_brief_is_4_whatever_the_past_case_switch_says(tmp_path, day_results, plants, monkeypatch):
    res = day_results[plants.chip_crash]
    res.completeness = {"complete": True, "reasons": []}
    for switch in ("off", "on", None):
        s = st.CacheStore(tmp_path / str(switch))
        s.save_day(res, "report")
        day = str(res.date.date())
        p = s.load_pack(day)
        replies = [*_turns(), _msg([_text(json.dumps(_draft(p, GOOD)))])]
        if switch is None:
            monkeypatch.delenv("MCA_CASES", raising=False)          # the writer step's env: no switch at all
        else:
            monkeypatch.setenv("MCA_CASES", switch)
        out = nightly.run(s, day, lambda r=replies: FakeClient(r))
        assert out["action"] == "model" and out["ok"], out.get("validator")
        b = json.loads((s.root / "results" / f"{day}.brief.json").read_text())
        assert b["rendered"]["version"] == VERSION_GIST and b["draft"].get("version") == VERSION_GIST
    # Asked for /3 explicitly, it is /3 exactly as before.
    s = st.CacheStore(tmp_path / "three")
    s.save_day(res, "report")
    p = s.load_pack(day)
    replies = [*_turns(), _msg([_text(json.dumps(_draft(p, None)))])]
    out = nightly.run(s, day, lambda r=replies: FakeClient(r), gist=False)
    b = json.loads((s.root / "results" / f"{day}.brief.json").read_text())
    assert out["ok"] and b["rendered"]["version"] == VERSION and b["draft"].get("version") != VERSION_GIST


def test_each_cited_passage_keeps_its_page_and_a_quote_is_checked_against_its_own_source_only():
    from mca.brief.validate import copies, passages_for

    def cite(url, text):
        return NS(type="text", text="x", citations=[NS(url=url, cited_text=text)])

    got = send.cited_passages([cite("https://www.example.com/a?utm_source=x", "Economists expected 180,000 jobs."),
                               cite("https://example.com/b", "Payrolls rose by 250,000."),
                               NS(type="text", text="no citation", citations=None)])
    assert got == [{"url": "https://www.example.com/a?utm_source=x", "text": "Economists expected 180,000 jobs."},
                   {"url": "https://example.com/b", "text": "Payrolls rose by 250,000."}]
    # The same page with or without www, scheme or tracking: its own passage, never the other page's.
    assert passages_for(got, "http://example.com/a/") == ["Economists expected 180,000 jobs."]
    assert passages_for(got, "https://example.com/b") == ["Payrolls rose by 250,000."]
    assert passages_for(got, "https://example.com/c") == [] and passages_for([{"url": None, "text": "t"}], "x") == []
    # The gist check reads every passage, whatever its page; plain strings still work.
    assert copies("economists expected 180,000 jobs in the month", got, run=3)
    assert copies("economists expected 180,000 jobs", ["Economists expected 180,000 jobs."], run=3)
