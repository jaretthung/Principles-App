import json
from pathlib import Path

import pytest

from mca import cli
from mca.brief import cost, draft_schema, evaluate, writer
from mca.brief.sample import sample_draft


@pytest.fixture(scope="module")
def pack(day_results, plants):
    return day_results[plants.chip_crash].data_pack()


def test_the_writer_module_has_no_way_to_send():
    import ast

    src = Path(writer.__file__).read_text()
    tree = ast.parse(src)
    mods = {n.name.split(".")[0] for x in ast.walk(tree) if isinstance(x, ast.Import) for n in x.names}
    mods |= {x.module.split(".")[0] for x in ast.walk(tree) if isinstance(x, ast.ImportFrom) and x.module}
    assert mods <= {"__future__", "copy", "json", "pathlib", "typing", "render", "schema"}
    assert "environ" not in src   # reads no key


def test_two_calls_research_then_write(pack):
    req = writer.build_requests(pack)
    assert req["dry_run"] and not req["sent"] and req["date"] == pack["date"]
    research, write = (c["body"] for c in req["calls"])
    assert [c["step"] for c in req["calls"]] == ["research", "write"]
    # step 1: the web-search tool, no output schema
    assert research["tools"] == [{"type": "web_search_20260209", "name": "web_search",
                                  "max_uses": min(2 * len(pack["cards"]) + 2, 20)}]
    assert "format" not in research["output_config"]
    # step 2: no tools (no forced tool choice either); the pinned schema through structured outputs
    assert "tools" not in write and "tool_choice" not in write and "tool_choice" not in research
    fmt = write["output_config"]["format"]
    assert fmt["type"] == "json_schema"
    assert fmt["schema"]["properties"]["cards"]["items"]["properties"]["id"]["enum"] == [c["id"] for c in pack["cards"]]
    assert write["messages"][0]["content"][1]["text"] == writer.facts_text(pack)
    assert writer.RESEARCH_NOTES in write["messages"][0]["content"][2]["text"]
    # research reads the cards' part of the pack; write the whole pack; both compact, both without the
    # page-only card keys (chart, past cases)
    first = lambda b: json.loads(b["messages"][0]["content"][0]["text"].split("\n", 1)[1])
    view = writer.model_view(pack)
    # (this pack has no VIX change over more than one session, so no card has the spans keys to strip)
    assert {k for c in pack["cards"] for k in c} - {k for c in view["cards"] for k in c} == {"chart", "past_cases"}
    assert not {k for c in view["cards"] for k in c} & set(writer.NOT_FOR_MODEL)
    assert set(pack) - set(view) == set(writer.NOT_FOR_MODEL_TOP) == {"conditions", "surprises", "event_explainers", "display"}   # the page's only
    assert {k: v for k, v in view.items() if k != "cards"} == {k: v for k, v in pack.items()
                                                               if k != "cards" and k not in writer.NOT_FOR_MODEL_TOP}
    assert first(write) == json.loads(json.dumps(view))
    assert first(research) == json.loads(json.dumps({k: view[k] for k in writer.RESEARCH_KEYS if k in view}))
    assert "glance" in pack and "glance" not in first(research) and first(research)["cards"] == first(write)["cards"]
    # no sampling parameters (refused on the current API version)
    for b in (research, write):
        assert not {"temperature", "top_p", "top_k", "budget_tokens"} & set(json.dumps(b).replace('"', " ").split())
        assert b["thinking"] == {"type": "adaptive"}
    assert all(c["headers"]["anthropic-version"] == "2026-10-21" for c in req["calls"])
    assert req["schema_pinned"] == draft_schema(pack)


def test_api_schema_strips_what_the_subset_refuses_and_lists_it(pack):
    pinned = draft_schema(pack)
    sent = writer.api_schema(pinned)
    text = json.dumps(sent)
    for k in ("minLength", "maxLength", "minItems", "maxItems", "minimum", "oneOf", "$schema", "$id"):
        assert f'"{k}"' not in text
    assert '"anyOf"' in text
    assert all(o.get("additionalProperties") is False for o in _objects(sent))
    kinds = {c["keyword"] for c in writer.client_checks(pinned)}
    assert {"maxLength", "minItems", "maxItems", "minimum", "oneOf"} <= kinds


def _objects(x):
    if isinstance(x, dict):
        if x.get("type") == "object":
            yield x
        for v in x.values():
            yield from _objects(v)
    elif isinstance(x, list):
        for v in x:
            yield from _objects(v)


def test_check_stripped_catches_what_the_api_no_longer_enforces(pack):
    pinned = draft_schema(pack)
    good = sample_draft(pack)
    assert writer.check_stripped(good, pinned) == []
    bad = json.loads(json.dumps(good))
    bad["headline"] = "x" * 241
    bad["cards"] = bad["cards"][:-1]
    bad["cards"][0]["cause_time"] = {"event": "E", "source": 1, "at": "2024-01-01", "precision": "day"}
    probs = writer.check_stripped(bad, pinned)
    assert any("headline" in p and "241 characters" in p for p in probs)
    assert any(p.startswith("$.cards:") and "fewer than" in p for p in probs)
    assert any("cause_time" in p and "not exactly one" in p for p in probs)


def test_dry_run_command_writes_requests_and_cost(tmp_path, pack, capsys):
    pf = tmp_path / "pack.json"
    pf.write_text(json.dumps(pack))
    assert cli.main(["write", pack["date"], "--pack", str(pf)]) == 2           # no --dry-run: refused
    assert cli.main(["write", pack["date"], "--dry-run", "--pack", str(pf), "--reports", str(tmp_path)]) == 0
    req = json.loads((tmp_path / f"writer-request-{pack['date']}.json").read_text())
    assert req["sent"] is False
    out = capsys.readouterr().out
    assert "sent nothing" in out and "WRITER COST PER DAY" in out
    rep = json.loads((tmp_path / "writer-cost.json").read_text())
    assert {r["model"] for r in rep["rows"]} == {"claude-opus-5-5", "claude-sonnet-5-5"}
    assert len(rep["table"]) == 12 and "BY CARD COUNT" in out
    pf.write_text(json.dumps({**pack, "cards": []}))                           # a day with no cards
    assert cli.main(["write", pack["date"], "--dry-run", "--pack", str(pf), "--reports", str(tmp_path)]) == 0
    assert "the template draft, no model call" in capsys.readouterr().out


def test_cost_ranges_are_ordered_and_follow_prices(pack):
    req = writer.build_requests(pack)
    o, s = cost.estimate(req, "claude-opus-5-5"), cost.estimate(req, "claude-sonnet-5-5")
    for r in (o, s):
        assert 0 < r["low"]["usd"]["total"] < r["high"]["usd"]["total"]
        assert r["high"]["tokens_in"] > r["low"]["tokens_in"]
    # same tokens, half the token price; searches cost the same
    assert o["low"]["usd"]["input"] == pytest.approx(2 * s["low"]["usd"]["input"], rel=5e-3)   # 4-decimal rounding
    assert o["high"]["usd"]["web_search"] == s["high"]["usd"]["web_search"] == pytest.approx(o["max_uses"] / 100)


def test_harness_scores_cards_and_lists_missing_days(pack):
    good = sample_draft(pack, example_source=True)
    typed = sample_draft(pack)
    typed["cards"][0]["what_happened"] = "It fell 7.8% on the day."
    d = pack["date"]
    rep = evaluate.run({d: good}, {d: pack}, {d: {"https://example.com/other"}}, days=[d, "2099-01-02"])
    assert rep["days_missing"] == ["2099-01-02"] and rep["briefs_ok"] == 1
    assert sum(rep["basis_mix"].values()) == rep["cards"] == len(pack["cards"])
    assert rep["sources_not_in_search"] == 1   # the example source was never in the search results
    assert rep["unverified_names"] == 0
    odd = sample_draft(pack)
    odd["summary"] = "Acme Widgets slipped, and {{fact:pack.glance.SPY.move}}. " + odd["summary"]
    assert evaluate.score(odd, pack)["unverified_names"] == 1
    bad = evaluate.score(typed, pack)
    first = bad["cards"][pack["cards"][0]["id"]]
    assert not bad["ok"] and sum(first["rejected_spans"].values()) >= 1 and first["errors"]["typed_number"] >= 1
    text = evaluate.render_report(evaluate.report([bad]))
    assert "WRITER EVALUATION" in text and pack["cards"][0]["id"][:26] in text
    assert len(evaluate.DAYS) == len({d for d, _ in evaluate.DAYS}) == 12


@pytest.mark.parametrize("probe", evaluate.PROBES)
def test_the_reviewers_probes_are_listed_beside_a_fact_and_only_there(pack, probe):
    """F2. A sentence of the writer's own that denies or re-dates the fact beside it passes the validator (it
    has no fact and no number), so the harness lists it: a draft must not produce one."""
    d = sample_draft(pack)
    d["summary"] = "{{fact:pack.glance.SPY.move}}. " + probe
    sc = evaluate.score(d, pack)
    assert sc["undercuts"] == [probe], sc["undercuts"]
    d["summary"] = probe + " {{fact:pack.glance.SPY.move}}."
    assert evaluate.score(d, pack)["undercuts"] == [probe]
    # two sentences away from any fact: not beside one
    d["summary"] = "{{fact:pack.glance.SPY.move}}. Chips led the day. " + probe + " Defensive funds held up."
    assert evaluate.score(d, pack)["undercuts"] == []
    rep = evaluate.report([sc])
    assert rep["undercuts"] == 1 and "deny or re-date it: 1" in evaluate.render_report(rep)


def test_ordinary_sentences_beside_a_fact_are_not_undercuts(pack):
    d = sample_draft(pack, watch_next=True)
    assert evaluate.score(d, pack)["undercuts"] == []
    for text in ("Nothing scheduled stands out.", "Notably, chips led.", "Nonetheless, bonds held.",
                 "Defensive funds held up, and bonds slipped."):
        d["summary"] = "{{fact:pack.glance.SPY.move}}. " + text
        assert evaluate.score(d, pack)["undercuts"] == [], text


def test_over_rejection_is_counted_every_run(pack):
    """F6. A brief rejected by the strict rules alone (fact_frame, size words, record words) is listed by date,
    with the count of strict errors, so the cost of those rules is read on every run."""
    good = sample_draft(pack)
    strict = sample_draft(pack)
    strict["summary"] = "Chips led: {{fact:pack.glance.SPY.move}}. It was a record day."   # fact_frame + record
    mixed = sample_draft(pack)
    mixed["summary"] = "Chips led: {{fact:pack.glance.SPY.move}}."
    mixed["cards"][0]["what_happened"] = "It fell 7.8% on the day."                   # a typed digit too
    s_good, s_strict, s_mixed = (evaluate.score(x, pack) for x in (good, strict, mixed))
    assert s_good["ok"] and not s_good["rejected_only_by_strict"] and s_good["strict_errors"] == 0
    assert not s_strict["ok"] and s_strict["rejected_only_by_strict"] and s_strict["strict_errors"] == 2
    assert not s_mixed["ok"] and not s_mixed["rejected_only_by_strict"] and s_mixed["strict_errors"] == 1
    rep = evaluate.report([s_good, s_strict, s_mixed])
    assert rep["over_rejected"] == [pack["date"]] and rep["strict_errors"] == 3
    assert "over-rejection: 1 of 3 briefs rejected only by the strict rules" in evaluate.render_report(rep)


def test_the_search_cap_and_the_card_cap(pack):
    assert [writer.search_cap(n) for n in (0, 1, 5, 8, 9, 12)] == [2, 4, 12, 18, 20, 20]
    assert writer.research_request(pack, max_searches=50)["tools"][0]["max_uses"] == 20
    big = {**pack, "cards": [dict(pack["cards"][0], id=f"x{i}") for i in range(9)]}
    with pytest.raises(ValueError, match="at most 8"):
        writer.build_requests(big)


def test_cache_breakpoints_end_the_shared_prefix(pack):
    research, write = (c["body"] for c in writer.build_requests(pack)["calls"])
    marked = lambda b: [i for i, blk in enumerate(b["messages"][0]["content"]) if "cache_control" in blk]
    assert marked(research) == [0]                    # the pack: re-read after each search
    assert marked(write) == [2]                       # through the notes: a rewrite appends after it
    assert write["messages"][0]["content"][2]["cache_control"] == {"type": "ephemeral"}
    assert sum("cache_control" in json.dumps(b) for b in (research, write)) == 2   # at most 4 per request
    sz = writer.build_requests(pack)["sizes"]["write"]
    assert sz["pack"] < sz["cached"] < sz["total"]


def test_count_tokens_is_one_switch(pack):
    off, on = writer.build_requests(pack), writer.build_requests(pack, count_tokens=True)
    assert all("count_tokens" not in c for c in off["calls"])
    for c in on["calls"]:
        ct = c["count_tokens"]
        assert ct["endpoint"] == "POST /v1/messages/count_tokens"
        assert {k: c["body"][k] for k in ct["body"]} == ct["body"] and "max_tokens" not in ct["body"]


def test_a_day_with_no_cards_needs_no_model(pack):
    from mca.brief import render, validate

    quiet = {**pack, "cards": []}
    req = writer.build_requests(quiet)
    assert req["calls"] == [] and req["template"]["cards"] == []
    r = render(req["template"], quiet)
    head = "".join(seg["text"] for seg in r.fields["headline"])
    assert r.problems == [] and "expected by chance" in head and "{{" not in head, r.problems
    assert validate(req["template"], quiet)["ok"]
    assert cost.estimate(req, "claude-opus-5-5")["high"]["usd"]["total"] == 0
    assert cost.plan(req, "claude-opus-5-5", 0.0) == {"send": False, "template": True, "high_usd": 0.0, "note": None}
    # the template names what is scheduled next with the grouped fact, when there is anything
    busy = {**quiet, "events_next": [{"event_key": "GDP", "name": "GDP", "date": "2026-12-02", "time_et": "08:30"}]}
    t = writer.build_requests(busy)["template"]
    assert t["watch_next"] == "{{fact:pack.next}}." and validate(t, busy)["ok"]
    assert "GDP is due on Wednesday, December 2, 2026" in render(t, busy).text()


def test_the_daily_cap_and_the_monthly_guard(pack, monkeypatch):
    req = writer.build_requests(pack)
    high = cost.estimate(req, "claude-opus-5-5")["high"]["usd"]["total"]
    assert high < cost.DAILY_CAP_USD
    assert cost.plan(req, "claude-opus-5-5", 0.0)["send"]
    assert cost.plan(req, "claude-opus-5-5", cost.MONTHLY_GUARD_USD - high + 0.01)["send"] is False
    p = cost.plan(req, "claude-opus-5-5", cost.MONTHLY_GUARD_USD - high + 0.01)
    assert "monthly guard" in p["note"] and not p["template"]
    assert cost.plan(req, "claude-opus-5-5", cost.MONTHLY_GUARD_USD - high - 0.01)["send"]
    monkeypatch.setattr(cost, "DAILY_CAP_USD", high - 0.01)
    p = cost.plan(req, "claude-opus-5-5", 0.0)
    assert p["send"] is False and "over the daily cap" in p["note"]


def test_spend_is_priced_at_the_model_that_served(pack):
    usage = {"input_tokens": 1_000_000, "output_tokens": 100_000, "cache_creation_input_tokens": 200_000,
             "cache_read_input_tokens": 500_000, "server_tool_use": {"web_search_requests": 7}}
    o = cost.spend(usage, "claude-opus-5-5")
    assert o["usd"] == {"input": 4.0, "cache_write": 1.0, "cache_read": 0.1, "output": 2.0, "web_search": 0.07}
    s = cost.spend(usage, "claude-sonnet-5-5")
    assert s["usd"]["input"] == 2.0 and s["priced_as"] == "claude-sonnet-5-5"
    u = cost.spend(usage, "claude-some-fallback")           # a fallback with no price here: dearest known rates
    assert u["total_usd"] == o["total_usd"] and u["priced_as"].startswith("dearest")
    assert cost.spend(usage, "claude-opus-5-5", batch=True)["usd"]["input"] == 2.0


def test_the_cost_table_caps_cards_and_halves_token_prices_in_batch(pack):
    rows = cost.table(pack)
    assert {(r["cards_flagged"], r["cards_written"]) for r in rows} == {(5, 5), (10, 8), (15, 8)}
    by = {(r["cards_flagged"], r["model"], r["batch"]): r for r in rows}
    assert by[(10, "claude-opus-5-5", False)] == {**by[(15, "claude-opus-5-5", False)], "cards_flagged": 10}
    for m in ("claude-opus-5-5", "claude-sonnet-5-5"):
        std, bat = by[(5, m, False)], by[(5, m, True)]
        assert bat["high_usd"] < std["high_usd"] and std["searches_cap"] == 12   # 2 x 5 cards + 2
    # the owner's target: an 8-card day on Opus 5.5 is under the daily cap at the high end
    assert by[(10, "claude-opus-5-5", False)]["high_share_of_cap"] < 1



def test_the_search_cap_is_lowered_until_the_high_estimate_fits_the_daily_cap(pack, monkeypatch):
    big = cost.scaled_pack(pack, 8)
    full = writer.build_requests(big)
    assert full["search_cap"] == {"formula": 18, "used": 18, "why": None}   # the full cap fits today's prices
    high = cost.estimate(full, writer.MODEL)["high"]["usd"]["total"]
    monkeypatch.setattr(cost, "DAILY_CAP_USD", high - 0.2)                  # a cap the full cap does not fit
    req = writer.build_requests(big)
    sc = req["search_cap"]
    assert sc["formula"] == 18 and 10 <= sc["used"] < 18 and "daily cap" in sc["why"]
    assert req["calls"][0]["body"]["tools"][0]["max_uses"] == sc["used"]
    assert cost.estimate(req, writer.MODEL)["high"]["usd"]["total"] <= cost.DAILY_CAP_USD
    req["calls"][0]["body"]["tools"][0]["max_uses"] += 1     # one more would not fit
    assert cost.estimate(req, writer.MODEL)["high"]["usd"]["total"] > cost.DAILY_CAP_USD


def test_the_high_case_prices_rereads_as_cache_reads_with_a_margin(pack):
    req = writer.build_requests(pack)
    e = cost.estimate(req, writer.MODEL)
    s, r = e["high"]["searches"], cost.ASSUMPTIONS["tokens_per_search"]["high"]
    base = req["sizes"]["research"]["total"] / cost.ASSUMPTIONS["chars_per_token"]["high"] + cost.TOOL_SYSTEM_TOKENS
    first = base + s * r
    reread = sum(base + i * r for i in range(s + 1)) - first
    p = cost.PRICES[writer.MODEL]
    research_usd = (2 * first * p["input"] + reread * p["cache_read"]) / 1e6   # first reads and one miss, fresh
    write_usd = e["high"]["usd"]["input"] - research_usd
    assert 0 < write_usd < 1.0, write_usd     # what is left is the write step's uncached input
    assert "cache-read rate" in cost.ASSUMPTIONS["rereads"]["high"]
    small = writer.build_requests(pack)
    assert small["search_cap"]["why"] is None and small["search_cap"]["used"] == writer.search_cap(len(pack["cards"]))


def test_cause_candidates_reach_the_research_step_as_leads_never_as_causes(pack):
    """The planner, 2026-11-30: the writer gets each card's cause_candidates as leads to search, never as facts;
    the validator still requires a cited source for anything in `reported` (test_brief)."""
    research, write = (c["body"] for c in writer.build_requests(pack)["calls"])
    text = research["messages"][0]["content"][0]["text"]
    assert text.count('"cause_candidates"') >= len(pack["cards"])            # every card's list is in the prompt
    assert '"Same-day candidate, not confirmed"' in text or not any(c["cause_candidates"]["items"] for c in pack["cards"])
    assert "leads to search" in writer.RESEARCH_SYSTEM and "is not a cause" in writer.RESEARCH_SYSTEM
    system = write["system"][0]["text"] if isinstance(write["system"], list) else write["system"]
    assert "never state one in `reported` unless a source in the research notes states it" in system


def test_reason_keys_are_for_the_page_and_no_request_body_changes(pack):
    """The planner (2026-12-05): data_quality rows carry reason_keys for the page; the model's view, and so every
    request body, is what it was without them."""
    rows = [{"ticker": "AAA", "return": 0.5, "reason": "move beyond 45% for a stock"},
            {"ticker": "BBB", "return": None, "reason": "no close today from the provider (x; y)"}]
    plain = {**pack, "data_quality": rows}
    keyed = {**pack, "data_quality": [r | {"reason_keys": ["suspect_move_size"]} if r["ticker"] == "AAA"
                                      else r | {"reason_keys": ["no_close"]} for r in rows]}
    assert writer.model_view(keyed) == writer.model_view(plain)
    assert "reason_keys" not in json.dumps(writer.model_view(keyed))
    assert json.dumps(writer.write_request(keyed)) == json.dumps(writer.write_request(plain))
    assert json.dumps(writer.research_request(keyed)) == json.dumps(writer.research_request(plain))
    assert keyed["data_quality"][0]["reason_keys"] == ["suspect_move_size"]     # the pack itself is not changed


# One entry of each kind the nightly re-fetch's record (completeness.basis, mca.refetch.Book.record) can hold, each
# with text or numbers of its own that must not reach the model (U-B1c, the planner and the reviewer, 2026-12-23).
BASIS = {
    "held": {"ZQHLD": {"2026-12-22": {"kind": "split not shown in the closes", "since": "2026-12-22", "nights": 2,
                                    "why": "listed split 2: raw return -0.4% (z -1.1), after the write +100.0% "
                                           "(z +285.7); the closes contradict it"}}},
    "pending": {"ZQPND": {"2026-12-21": {"why": "no close on the ex-date", "since": "2026-12-21", "nights": 3,
                                       "actions": [{"kind": "dividend", "amount": 0.6789}]}}},
    "applied": {"ZQAPL": {"2026-12-18": {"kind": "split", "how": "kept rows, prices from the history",
                                       "ratio": 0.5, "rows": 9753186}}},
    "history_differs": {"ZQHDF": [{"date": "2026-11-03", "stored": 0.98765, "history": 0.97654}],
                        "ZQLPY": [{"kind": "late payout", "date": "2026-11-05", "rows": 7, "ratio": 1.004321,
                                   "amount": 0.4321}]},    # U-B2c: a late payout's kind and amount
    "missing_rows": {"ZQMSR": 17},
    "withdrawn": {"ZQWDN": {"2026-12-15": {"actions": [{"kind": "split", "amount": 3.0}], "since": "2026-12-15",
                                         "nights": 4, "moved_to": "2026-12-01"}}},
    "within_rounding": {"ZQWRD": {"count": 5, "product": 0.99987}},
    "late_rows": {"ZQLTR": ["2026-12-19"]},
}
BASIS_TEXT = ("raw return -0.4%", "285.7", "0.6789", "9753186", "0.98765", "0.97654", "0.99987", "moved_to",
              "within_rounding", "ZQHLD", "ZQPND", "ZQAPL", "ZQHDF", "ZQMSR", "ZQWDN", "ZQWRD", "ZQLTR",
              "late payout", "0.4321", "ZQLPY")


def _with_basis(pack, basis):
    return {**pack, "completeness": {**(pack.get("completeness") or {}), "basis": basis}}


def _bodies(p):
    return (json.dumps(writer.model_view(p)), writer._pack_text(p), json.dumps(writer.write_request(p)),
            json.dumps(writer.research_request(p)), json.dumps(writer.build_requests(p)["calls"]))


@pytest.mark.parametrize("kind", sorted(BASIS))
def test_the_model_is_never_shown_the_nightly_re_fetch_record(pack, kind):
    """U-B1c: a pack whose completeness.basis has an entry of any kind gives a model view with no basis key, and
    every request body is byte-equal to the same pack's with the basis key removed: nothing of the record, a held
    name's returns among it, reaches the model by any route."""
    assert "basis" not in (pack.get("completeness") or {})
    with_ = _with_basis(pack, {kind: BASIS[kind]})
    view = writer.model_view(with_)
    assert "basis" not in view["completeness"] and view["completeness"] == pack["completeness"]
    assert _bodies(with_) == _bodies(pack)
    for text in BASIS_TEXT:
        assert all(text not in b for b in _bodies(with_)), text
    every = _with_basis(pack, BASIS)
    assert _bodies(every) == _bodies(pack)


def test_the_basis_texts_searched_for_are_in_the_record_and_not_in_the_pack(pack):
    """The text check above can neither pass nor fail by accident: each string is in the record and in no body of
    the pack without it."""
    rec = json.dumps(BASIS)
    assert all(text in rec for text in BASIS_TEXT)
    assert not any(text in b for b in _bodies(pack) for text in BASIS_TEXT)


def test_a_pack_with_no_basis_record_is_shown_exactly_as_before(pack, monkeypatch):
    """U-B1c: no basis entry (the record is written only when it has one), no completeness section, or one that is
    not a dict: the model view and every request body are byte for byte what they were before the strip."""
    odd = {**pack, "completeness": ["basis", "not a dict"]}
    packs = (pack, {k: v for k, v in pack.items() if k != "completeness"}, odd)
    now = [_bodies(p) for p in packs]
    monkeypatch.setattr(writer, "NOT_FOR_MODEL_COMPLETENESS", ())
    assert now == [_bodies(p) for p in packs]
    assert writer.model_view(odd)["completeness"] == ["basis", "not a dict"]


def test_hiding_the_basis_record_does_not_change_the_pack_it_is_given(pack):
    """U-B1c: the strip is on a copy: the stored pack keeps its basis record and its hash is the same."""
    import copy

    from mca.brief.render import pack_hash

    with_ = copy.deepcopy(_with_basis(pack, BASIS))
    kept, h = copy.deepcopy(with_), pack_hash(with_)
    writer.model_view(with_)
    writer.write_request(with_)
    writer.research_request(with_)
    writer.build_requests(with_)
    assert with_ == kept and pack_hash(with_) == h and with_["completeness"]["basis"] == BASIS


HELD_ROWS = [{"ticker": "AAA", "return": 0.4567, "reason": "move beyond 45% for a stock",
              "reason_keys": ["suspect_move_size"]},
             {"ticker": "BBB", "return": None, "reason": "no close today from the provider (x; y)",
              "reason_keys": ["no_close"]}]


def test_the_model_is_never_shown_a_held_back_names_return(pack):
    """The planner (2026-12-16): each data_quality row the model sees has its ticker and its reason, nothing
    else; the held name's move is in no request body."""
    held = {**pack, "data_quality": [dict(r) for r in HELD_ROWS]}
    view = writer.model_view(held)
    assert [sorted(r) for r in view["data_quality"]] == [["reason", "ticker"], ["reason", "ticker"]]
    assert view["data_quality"] == [{"ticker": "AAA", "reason": "move beyond 45% for a stock"},
                                    {"ticker": "BBB", "reason": "no close today from the provider (x; y)"}]
    for body in (writer.write_request(held), writer.research_request(held)):
        assert "0.4567" not in json.dumps(body)
    assert '"data_quality":[{"ticker":"AAA","reason":"move beyond 45% for a stock"},' in writer._pack_text(held)


def test_a_pack_with_no_held_back_rows_is_shown_exactly_as_before(pack, monkeypatch):
    """No data_quality rows (or no section): the model view and the pack message are byte for byte what they were
    when only reason_keys was hidden."""
    assert pack["data_quality"] == []
    packs = (pack, {k: v for k, v in pack.items() if k != "data_quality"})
    now = [(json.dumps(writer.model_view(p)), writer._pack_text(p), json.dumps(writer.write_request(p)),
            json.dumps(writer.research_request(p))) for p in packs]
    monkeypatch.setattr(writer, "NOT_FOR_MODEL_DATA_QUALITY", ("reason_keys",))
    before = [(json.dumps(writer.model_view(p)), writer._pack_text(p), json.dumps(writer.write_request(p)),
               json.dumps(writer.research_request(p))) for p in packs]
    assert now == before


def test_the_model_view_does_not_change_the_pack_it_is_given(pack):
    """Hiding the return is a copy: the pack still holds every row's return afterwards, and its hash is the same."""
    import copy

    from mca.brief.render import pack_hash

    held = copy.deepcopy({**pack, "data_quality": HELD_ROWS})
    kept, h = copy.deepcopy(held), pack_hash(held)
    writer.model_view(held)
    writer.write_request(held)
    writer.research_request(held)
    assert held == kept and pack_hash(held) == h
    assert [r["return"] for r in held["data_quality"]] == [0.4567, None]


def test_the_text_report_of_a_day_with_held_back_rows_is_unchanged(panel, plants):
    """The planner (2026-12-16): report.py is untouched by hiding the return from the model; pinned on a day whose
    data_quality has a row (an unadjusted 4-for-1 split held back by the screen)."""
    from mca.pipeline import run_day
    from mca.report import render

    p = panel.asof(panel.dates[-1])
    p.close = panel.close.copy()
    d = plants.quiet[2]
    p.close.loc[d:, "AAPL"] = p.close.loc[d:, "AAPL"] / 4
    r = run_day(p, d)
    assert [row["ticker"] for row in r.data_pack()["data_quality"]] == ["AAPL"]
    text = render(r)
    assert "\n  AAPL -74.53%: move beyond 45% for a stock; price ratio matches a common split\n" in text
    writer.model_view(r.data_pack())
    assert render(r) == text
