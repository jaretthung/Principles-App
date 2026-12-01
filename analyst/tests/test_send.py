"""The writer's send path (brief/send.py), against a fake client: no network, no key."""

import json
from types import SimpleNamespace as NS

import pytest

from mca.brief import cost, send, writer
from mca.brief.sample import sample_draft


@pytest.fixture(scope="module")
def pack(day_results, plants):
    return json.loads(json.dumps(day_results[plants.chip_crash].data_pack()))


class _Usage(NS):
    def model_dump(self, **_):
        return dict(self.__dict__)


def _msg(content, stop="end_turn", model="claude-opus-5-5", **usage):
    u = {"input_tokens": 1000, "output_tokens": 500, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0,
         **usage}
    return NS(content=content, stop_reason=stop, model=model, usage=_Usage(**u))


def _text(t):
    return NS(type="text", text=t)


class _Stream:
    def __init__(self, msg):
        self.msg = msg

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def get_final_message(self):
        return self.msg


class FakeClient:
    def __init__(self, replies, count_error=False):
        self.replies, self.sent, self.counted, self.count_error = list(replies), [], [], count_error
        self.beta = NS(messages=NS(stream=self._stream))
        self.messages = NS(count_tokens=self._count)

    def _stream(self, **kw):
        self.sent.append(kw)
        return _Stream(self.replies.pop(0))

    def _count(self, **kw):
        self.counted.append(kw)
        if self.count_error:
            raise RuntimeError("count failed")
        return NS(input_tokens=12345)


def _research_turns():
    search = NS(type="server_tool_use", name="web_search", id="s1", input={"query": "chip stocks fall export rules"})
    result = NS(type="web_search_tool_result", tool_use_id="s1",
                content=[NS(url="https://example.com/a", title="A story", page_age="2 hours ago")])
    paused = _msg([search, result], stop="pause_turn", server_tool_use={"web_search_requests": 1})
    done = _msg([_text("own-way-smh: a story about export rules, published 18:30 ET the evening before.")])
    return [paused, done]


def test_a_day_is_researched_then_written_and_a_rejected_draft_rewritten(pack):
    good = sample_draft(pack)
    bad = {**good, "summary": "Chips fell 7.8% today."}
    client = FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]), _msg([_text(json.dumps(good))])])
    res = send.run(client, pack)
    assert res["sent"] and res["ok"] and len(client.sent) == 4
    r1, r2, w1, w2 = client.sent
    # exactly the dry run's bodies: no stream flag (the helper streams), the fallback beta with `fallbacks`
    body = writer.build_requests(pack)["calls"]
    assert {k: v for k, v in body[0]["body"].items() if k != "stream"} == {k: v for k, v in r1.items() if k != "betas"}
    assert r1["betas"] == [writer.FALLBACK_BETA] and "stream" not in r1
    assert r1["tools"][0]["max_uses"] == writer.search_cap(len(pack["cards"]))
    # a paused research turn is resumed with its content as the assistant turn
    assert r2["messages"][-1]["role"] == "assistant" and len(r2["messages"]) == len(r1["messages"]) + 1
    # the notes replace the placeholder; the rewrite adds the problems after the cached prefix
    w_text = "".join(b["text"] for b in w1["messages"][0]["content"])
    assert writer.RESEARCH_NOTES not in w_text and "export rules" in w_text
    assert len(w2["messages"][0]["content"]) == len(w1["messages"][0]["content"]) + 1
    retry = w2["messages"][0]["content"][-1]["text"]
    assert "Problems:" in retry and "typed_number" in retry and "Chips fell 7.8% today." in retry
    # counted before sending, research and write
    assert len(client.counted) == 2 and res["research"]["count_tokens"] == {"input_tokens": 12345}
    # recorded: searches with page age, both attempts, spend priced per call
    assert res["research"]["searches"] == [{"query": "chip stocks fall export rules", "results": [
        {"url": "https://example.com/a", "title": "A story", "page_age": "2 hours ago"}]}]
    first, last = res["write"]["attempts"]
    assert first["problems"] and not last["problems"] and last["validator"]["ok"]
    calls = res["research"]["turns"] + res["write"]["attempts"]
    assert res["spent_usd"] == pytest.approx(sum(c["spend"]["total_usd"] for c in calls))
    assert res["spent_usd"] == pytest.approx(4 * (1000 * 4 + 500 * 20) / 1e6 + 10 / 1000)
    md = send.summary(res)
    assert "## The brief" in md and last["text"].splitlines()[0] in md
    assert "## Validator, first attempt" in md and "typed_number" in md.split("## Validator, first attempt")[1]
    assert "chip stocks fall export rules" in md and "Measured: **$" in md


def test_two_rejected_drafts_end_the_run_invalid_and_a_refusal_is_recorded(pack):
    bad = {**sample_draft(pack), "summary": "Chips fell 7.8% today."}
    client = FakeClient([*_research_turns(), _msg([_text(json.dumps(bad))]), _msg([], stop="refusal")])
    res = send.run(client, pack, count_tokens=False)
    assert res["sent"] and not res["ok"] and len(res["write"]["attempts"]) == send.MAX_WRITE_ATTEMPTS
    assert "declined" in res["write"]["attempts"][-1]["problems"][0]
    assert client.counted == [] and res["research"]["count_tokens"] is None
    assert "final draft valid: **False**" in send.summary(res)


def test_a_reply_that_is_not_json_is_a_problem_not_a_crash(pack):
    client = FakeClient([*_research_turns(), _msg([_text("not json")]), _msg([_text("{")])])
    res = send.run(client, pack, count_tokens=False)
    assert not res["ok"] and all("not JSON" in a["problems"][0] for a in res["write"]["attempts"])
    send.summary(res)


def test_a_count_tokens_failure_is_recorded_and_the_run_goes_on(pack):
    good = sample_draft(pack)
    client = FakeClient([*_research_turns(), _msg([_text(json.dumps(good))])], count_error=True)
    res = send.run(client, pack)
    assert res["ok"] and res["research"]["count_tokens"]["error"].startswith("RuntimeError")


def test_nothing_is_sent_on_a_day_with_no_cards_or_over_the_cap(pack, monkeypatch):
    client = FakeClient([])
    res = send.run(client, {**pack, "cards": []})
    assert not res["sent"] and client.sent == [] and res["template"]["cards"] == []
    assert "Nothing sent" in send.summary(res)
    monkeypatch.setattr(cost, "DAILY_CAP_USD", 0.01)
    res = send.run(client, pack)
    assert not res["sent"] and client.sent == [] and "over the daily cap" in res["note"]
    monkeypatch.setattr(cost, "DAILY_CAP_USD", 100.0)
    res = send.run(client, pack, month_to_date_usd=cost.MONTHLY_GUARD_USD)
    assert not res["sent"] and client.sent == [] and "monthly guard" in res["note"]


def _paused(n):
    return _msg([_text("searching")], stop="pause_turn", server_tool_use={"web_search_requests": n})


def test_a_paused_research_turn_resumes_with_the_searches_left_and_stops_when_none_are(pack):
    body = writer.build_requests(pack)["calls"][0]["body"]
    cap = body["tools"][0]["max_uses"]
    # Billed 3, then 2: each resume gets max_uses less what was billed; the third call finishes.
    client = FakeClient([_paused(3), _paused(2), _msg([_text("notes")], server_tool_use={"web_search_requests": 1})])
    res = send.research(client, body, count_tokens=False)
    assert [c["tools"][0]["max_uses"] for c in client.sent] == [cap, cap - 3, cap - 5]
    assert res["searches_billed"] == 6 and "budget_stop" not in res and res["notes"].endswith("notes")
    # The whole budget billed in the first call: the paused turn is not resumed, nothing more is sent.
    client = FakeClient([_paused(cap)])
    res = send.research(client, body, count_tokens=False)
    assert len(client.sent) == 1 and res["searches_billed"] == cap and "not resumed" in res["budget_stop"]
    # Dynamic filtering can pass max_uses within one call: still no resume, and the billed count is kept as is.
    client = FakeClient([_paused(cap + 4)])
    assert send.research(client, body, count_tokens=False)["searches_billed"] == cap + 4 and len(client.sent) == 1
    # MAX_RESUMES still bounds the calls when each bills nothing.
    client = FakeClient([_paused(0)] * (1 + send.MAX_RESUMES))
    send.research(client, body, count_tokens=False)
    assert len(client.sent) == 1 + send.MAX_RESUMES and {c["tools"][0]["max_uses"] for c in client.sent} == {cap}


def test_the_high_estimate_counts_max_uses_once_for_the_whole_turn(pack):
    req = writer.build_requests(pack)
    est = cost.estimate(req, writer.MODEL)
    assert est["high"]["searches"] == req["calls"][0]["body"]["tools"][0]["max_uses"]
    assert "for the whole research turn" in cost.ASSUMPTIONS["searches"]["high"]


def test_a_run_is_checked_with_the_days_spend_so_far_against_the_daily_cap(pack):
    high = cost.plan(writer.build_requests(pack), writer.MODEL, 0.0)["high_usd"]
    assert high < cost.DAILY_CAP_USD
    client = FakeClient([])
    # Spent earlier on the day, so that this run's high estimate would pass the cap: nothing sent.
    res = send.run(client, pack, day_spent_usd=cost.DAILY_CAP_USD - high + 0.01)
    assert not res["sent"] and client.sent == [] and "already spent on this day" in res["note"]
    ok = cost.plan(writer.build_requests(pack), writer.MODEL, 0.0, day_spent_usd=cost.DAILY_CAP_USD - high - 0.01)
    assert ok["send"]


def test_the_daily_cap_is_six_dollars():
    assert cost.DAILY_CAP_USD == 6.00 and cost.MONTHLY_GUARD_USD == 90.00


@pytest.mark.parametrize("env,args,msg", [
    ({}, ["2026-11-24"], "needs MCA_WRITER_SEND=1"),
    ({"MCA_WRITER_SEND": "1"}, ["2026-11-24", "2026-11-27"], "exactly one date"),
    ({"MCA_WRITER_SEND": "1"}, ["2026-11-24"], "ANTHROPIC_API_KEY is empty"),
])
def test_the_send_command_refuses_without_the_switch_one_date_and_the_key(tmp_path, monkeypatch, capsys, env, args, msg):
    from mca import cli

    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    for k in ("MCA_WRITER_SEND", "ANTHROPIC_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    assert cli.main(["write", *args, "--send", "--reports", str(tmp_path)]) == 2
    assert msg in capsys.readouterr().out
    assert not list(tmp_path.glob("writer-run-*"))


def test_the_send_command_runs_one_day_and_writes_the_artifact(tmp_path, monkeypatch, capsys, pack):
    import anthropic

    from mca import cli

    good = sample_draft(pack)
    fake = FakeClient([*_research_turns(), _msg([_text(json.dumps(good))])])
    monkeypatch.setattr(anthropic, "Anthropic", lambda **kw: fake)
    monkeypatch.setenv("MCA_WRITER_SEND", "1")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-a-key")
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    # The day held by a store (the cache directory): its record of the day's spend is what the daily cap counts.
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    (tmp_path / "results").mkdir()
    (tmp_path / "results" / f"{pack['date']}.json").write_text(json.dumps(pack))
    assert cli.main(["write", pack["date"], "--send", "--reports", str(tmp_path)]) == 0
    saved = json.loads((tmp_path / f"writer-run-{pack['date']}.json").read_text())
    assert saved["ok"] and saved["sent"] and len(fake.sent) == 3
    assert "## The brief" in summary.read_text() == (tmp_path / f"writer-run-{pack['date']}.md").read_text()
    assert "sk-test-not-a-key" not in capsys.readouterr().out + summary.read_text() + json.dumps(saved)


def test_a_paid_run_with_no_store_is_refused_before_anything_is_sent(tmp_path, monkeypatch, capsys, pack):
    # D (the reviewer, 2026-12-01): with --pack there is no record of the day's spend, so the daily cap would
    # count $0 spent however many runs came before.
    import anthropic

    from mca import cli

    fake = FakeClient([])
    monkeypatch.setattr(anthropic, "Anthropic", lambda **kw: fake)
    monkeypatch.setenv("MCA_WRITER_SEND", "1")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-not-a-key")
    p = tmp_path / "pack.json"
    p.write_text(json.dumps(pack))
    assert cli.main(["write", pack["date"], "--send", "--pack", str(p), "--reports", str(tmp_path)]) == 2
    assert "needs the store's record of the day's spend" in capsys.readouterr().out
    assert fake.sent == [] and not list(tmp_path.glob("writer-run-*"))


def test_send_and_dry_run_are_exclusive(capsys):
    from mca import cli

    with pytest.raises(SystemExit):
        cli.main(["write", "2026-11-24", "--send", "--dry-run"])


def test_the_report_names_the_pack_and_the_card_facts_with_no_value(pack):
    from mca.brief import facts
    from mca.cli import _no_facts

    gone = _no_facts(pack)
    for cid, items in gone.items():
        assert items == facts.missing(pack, cid) and all(": " in x for x in items)
    bare = {**pack, "cards": [{**pack["cards"][0], "timing": {"status": "unavailable"}}]}
    assert any(".timing" in x or "timing" in x for x in facts.missing(bare, pack["cards"][0]["id"]))
    good = sample_draft(pack)
    res = send.run(FakeClient([*_research_turns(), _msg([_text(json.dumps(good))])]), pack, count_tokens=False)
    res.update(pack_source="recomputed in memory", no_facts={"c": ["c.x: why"]})
    md = send.summary(res)
    assert "Pack: recomputed in memory" in md and "- c.x: why" in md


@pytest.mark.parametrize("age,want", [
    ("November 24, 2026", "2026-11-24"), ("Nov 24, 2026", "2026-11-24"), ("24 November 2026", "2026-11-24"),
    ("2026-11-24T21:05:00Z", "2026-11-24"), ("5 days ago", None), ("2 hours ago", None), (None, None),
    ("Nov 31, 2026", None), ("yesterday", None),
])
def test_a_page_age_is_a_date_only_when_it_says_one(age, want):
    assert send.page_date(age) == want


def test_a_source_shows_the_date_the_search_gave_or_none(pack):
    good = sample_draft(pack, example_source=True)
    url = good["sources"][0]["url"]
    search = NS(type="server_tool_use", name="web_search", id="s1", input={"query": "chip export rules"})
    for age, want in (("November 23, 2026", ("2026-11-23", "confirmed")), ("5 days ago", (None, "not confirmed"))):
        result = NS(type="web_search_tool_result", tool_use_id="s1",
                    content=[NS(url=url, title="Example", page_age=age)])
        turns = [_msg([search, result, _text("notes")]), _msg([_text(json.dumps(good))])]
        res = send.run(FakeClient(turns), pack, count_tokens=False)
        src = res["write"]["attempts"][-1]["rendered"]["sources"][0]
        assert (src["date"], src["date_status"]) == want
        md = send.summary(res)
        assert "Sources, numbered as rendered" in md and (want[0] or "date not confirmed") in md
        assert "  - reported: In this synthetic example" in md and "  - reading: (empty)" in md
