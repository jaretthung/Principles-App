import json

import pytest

from mca.brief import DRAFT_SCHEMA, FORMATS, RefError, draft_schema, parse, render, resolve
from mca.brief.refs import MINUS


@pytest.fixture(scope="module")
def pack(day_results, plants):
    return day_results[plants.chip_crash].data_pack()


def _draft(pack):
    from mca.brief.facts import lead_name

    lead = pack["cards"][0]
    return {
        "date": pack["date"],
        "headline": "{{fact:%s.move}}." % lead["id"],
        "summary": "{{fact:pack.glance.SPY.move}}. {{fact:pack.verdict}}.",
        "cards": [{"id": c["id"], "title": "{{card:%s.display}}: {{card:%s.label}}" % (c["id"], c["id"]),
                   "what_happened": "{{fact:%s}}; {{fact:%s.rarity}}." % (lead_name(c), c["id"]),
                   "reported": "" if i else "Export rules were reported {{source:1}}.",
                   "reading": "No report found." if i else "",
                   "basis": "unexplained" if i else "reported",
                   "cause_type": "none_found" if i else "government_policy",
                   "channel": "" if i else "Export rules cut what the company can sell abroad.",
                   "channel_sourced": False, "via": [], "relation_to_day": "no_day_driver",
                   **({} if i else {"cause_time": {"source": 1, "at": pack["date"], "precision": "day"}})}
                  for i, c in enumerate(pack["cards"])],
        "day_cause": {"reported": "", "reading": "Nothing drove the day.", "basis": "unexplained",
                      "cause_type": "none_found", "channel": "", "channel_sourced": False},
        "watch_next": "",
        "sources": [{"url": "https://example.com/a", "title": "A", "publisher": "Example"}],
    }


def test_a_full_draft_renders_with_code_written_numbers(pack):
    r = render(_draft(pack), pack)
    assert r.ok, r.problems
    head = r.fields["headline"]
    lead = pack["cards"][0]
    act = lead["lead"]["detail"]["actual"]
    fact = next(s for s in head if "facts" in s)
    assert fact["text"] == f"{lead['ticker']} {'fell' if act < 0 else 'rose'} {abs(act) * 100:.2f}%"
    assert fact["facts"] == [{"path": f"pack.cards[id={lead['id']}].lead.detail.actual", "value": act, "format": "move"}]
    # A fact at the start of a sentence is capitalised; inside one it is not.
    spy, verdict = [s for s in r.fields["summary"] if "facts" in s]
    assert spy["text"].startswith("SPY ") and verdict["text"][0].isdigit() and MINUS not in spy["text"]
    d = _draft(pack)
    d["summary"] = "{{fact:pack.macro.vix}}; {{fact:pack.macro.vix}}."
    a, b = [s["text"] for s in render(d, pack).fields["summary"] if "facts" in s]
    assert a.startswith("The VIX closed at ") and b.startswith("the VIX closed at ")
    assert [c["id"] for c in r.cards] == [c["id"] for c in pack["cards"]]
    text = r.text()
    assert "{{" not in text and "[1] Example" in text and "[Cause reported by a cited source]" in text
    json.dumps(r.to_dict())  # the reading view's form is JSON-safe


def test_problems_are_collected_not_raised(pack):
    d = _draft(pack)
    d["summary"] = "{{pack.chance.nope}} and {{card:not-a-card.z}} and {{card:%s.lead.value}}" % pack["cards"][0]["id"]
    d["cards"] = d["cards"][1:] + [{**d["cards"][1]}]   # first card missing, second twice
    d["cards"][-1]["basis"] = "guess"
    r = render(d, pack)
    reasons = " | ".join(p["reason"] for p in r.problems)
    assert not r.ok
    assert "no field 'nope'" in reasons and "no card 'not-a-card'" in reasons
    assert "no default format" in reasons  # a lead's value is a return for one check, a ratio for another
    assert "card not written" in reasons and "card written twice" in reasons and "basis must be" in reasons
    assert sum(s["text"] == "[?]" for s in r.fields["summary"]) == 3


def test_selectors_and_positions(pack):
    spy = next(g for g in pack["glance"] if g["ticker"] == "SPY")
    assert resolve(parse("{{pack.glance[ticker=SPY].z}}"), pack).value == spy["z"]
    assert resolve(parse("{{pack.glance[0].ticker}}"), pack).display == pack["glance"][0]["ticker"]
    with pytest.raises(RefError, match="0 entries"):
        resolve(parse("{{pack.glance[ticker=NOPE].z}}"), pack)
    with pytest.raises(RefError, match="use \\[0\\]"):
        resolve(parse("{{pack.glance.0.z}}"), pack)
    with pytest.raises(RefError, match="not a value"):
        resolve(parse("{{pack.chance}}"), pack)
    with pytest.raises(RefError, match="no source 2"):
        resolve(parse("{{source:2}}"), pack, [{"url": "u"}])


@pytest.mark.parametrize("fmt,value,want", [
    ("pct", -0.0072, f"{MINUS}0.72%"), ("pct", 0.0123, "+1.23%"), ("pct", 0.00001, "0.00%"),
    ("abs_pct", -0.0072, "0.72%"), ("share", 0.9996, "100.0%"), ("bp", -3.4, f"{MINUS}3 bp"),
    ("yield", 4.256, "4.26%"), ("int", 2520, "2,520"), ("num1", -11.06, f"{MINUS}11.1"),
    ("times", 3.21, "3.2×"), ("one_in", 0.000397, "1 in 2,519"), ("dir", -0.1, "fell"),
    ("abovebelow", 0.2, "above"), ("date", "2026-06-26", "June 26, 2026"), ("year", "2014-04-22", "2014"),
    ("portion", 0.6234, "62%"), ("portion", -0.2, f"{MINUS}20%"),
    ("about", 5.16, "about 5"), ("about", 4.6, "about 5"), ("about", 0.3, "fewer than 1"),
    ("time", "2026-03-09T10:35:00-04:00", "10:35 a.m. ET"), ("time", "2026-11-27T13:00:00-05:00", "1:00 p.m. ET"),
    ("time", "2026-03-09T12:00:00-04:00", "noon ET"), ("time", "overnight", "overnight"),
    ("time", "2026-03-09T14:05:00+00:00", "10:05 a.m. ET"),
])
def test_formats(fmt, value, want):
    assert FORMATS[fmt](value, fmt) == want


def test_number_formats_refuse_text():
    with pytest.raises(RefError, match="needs a number"):
        FORMATS["pct"]("SPY", "pct")


def test_time_needs_a_zone():
    with pytest.raises(RefError, match="with its zone"):
        FORMATS["time"]("2026-03-09T10:35:00", "time")
    with pytest.raises(RefError, match="needs a time"):
        FORMATS["time"]("soon", "time")


def test_timing_fields_render_by_default(pack):
    import copy

    from mca.brief.refs import default_format

    p = copy.deepcopy(pack)
    cid = p["cards"][0]["id"]
    p["cards"][0]["timing"] = {"applicable": True, "status": "ok", "move": -0.05,
                               "reached": {"p50": "2026-03-09T14:05:00-04:00", "p25": "overnight"},
                               "shares": {"overnight": 0.4, "afternoon": -0.1}, "path": {"against": 0.3}}
    assert default_format("card.timing.reached.p50", "x") == "time"
    assert default_format("card.timing.shares.afternoon", 0.1) == "portion"
    d = {"date": p["date"], "headline": "x", "summary": "x", "watch_next": "", "sources": [],
         "cards": [{"id": c["id"], "title": "t", "what_happened": "w", "reported": "", "reading": "e",
                    "basis": "unexplained", "cause_type": "none_found", "channel": "", "channel_sourced": False}
                   for c in p["cards"]]}
    d["cards"][0]["what_happened"] = (f"Half the fall was in place by {{{{card:{cid}.timing.reached.p50}}}}, "
                                      f"a quarter {{{{card:{cid}.timing.reached.p25}}}}; "
                                      f"{{{{card:{cid}.timing.shares.overnight}}}} came before the open and the "
                                      f"afternoon accounted for {{{{card:{cid}.timing.shares.afternoon}}}}.")
    r = render(d, p)
    assert r.ok, r.problems
    text = "".join(s["text"] for s in r.cards[0]["what_happened"])
    assert text == ("Half the fall was in place by 2:05 p.m. ET, a quarter overnight; 40% came before the open "
                    f"and the afternoon accounted for {MINUS}10%.")
    # They render, but a value in prose is a fact's job now: each reference is a bare value.
    v = validate(d, p, r)
    assert [e["rule"] for e in v["errors"] if e["where"] == f"cards.{cid}.what_happened"].count("bare_value") == 4


def test_day_schema_pins_the_date_and_card_ids(pack):
    s = draft_schema(pack)
    ids = [c["id"] for c in pack["cards"]]
    assert s["properties"]["date"]["const"] == pack["date"]
    assert s["properties"]["cards"]["items"]["properties"]["id"]["enum"] == ids
    assert s["properties"]["cards"]["minItems"] == len(ids)
    assert "enum" not in DRAFT_SCHEMA["properties"]["cards"]["items"]["properties"]["id"]  # the generic schema is untouched
    d = _draft(pack)
    assert set(d) == set(s["required"]) and all(set(c) <= set(s["properties"]["cards"]["items"]["properties"]) for c in d["cards"])


def test_checked_in_schema_matches_the_code():
    """analyst/schema/brief-draft.schema.json is what the reading view reads; regenerate it when the schema changes."""
    from pathlib import Path

    path = Path(__file__).parents[1] / "schema" / "brief-draft.schema.json"
    assert json.loads(path.read_text()) == DRAFT_SCHEMA, (
        "regenerate: python -c \"import json; from mca.brief import DRAFT_SCHEMA; "
        "open('schema/brief-draft.schema.json','w').write(json.dumps(DRAFT_SCHEMA, indent=2, ensure_ascii=False)+'\\n')\"")


# ------------------------------------------------------------------ validator
from mca.brief import validate  # noqa: E402


def test_a_clean_draft_validates(pack):
    v = validate(_draft(pack), pack)
    assert v["ok"], v["errors"]
    assert v["checked"]["cards"] == len(pack["cards"]) and v["checked"]["references"] > 0


def test_typed_numbers_are_rejected_but_names_are_not(pack):
    d = _draft(pack)
    d["summary"] = ("The S&P 500 and the Russell 2000 slipped, the 10-year yield was steady, the 200-day average held. "
                    "SPY fell 2.1% on the day.")
    v = validate(d, pack)
    typed = [e["detail"] for e in v["errors"] if e["rule"] == "typed_number"]
    assert len(typed) == 1 and "2.1%" in typed[0]


def test_names_with_digits_come_from_the_pack():
    from mca.brief.numbers import pack_names, typed_spans

    pack = {"cards": [{"subject": "MMM|3M", "members": ["BRK.B", "3M"]}], "glance": [{"ticker": "IBIT2"}],
            "events_next": [{"event": "S&P Global PMI 2"}]}
    names = pack_names(pack)
    assert {"3M", "IBIT2", "S&P Global PMI 2"} <= names
    assert typed_spans("3M and IBIT2 rose; S&P Global PMI 2 is due; 3.5 points", names, {}) == [
        {"text": "3.5", "kind": "external_figure", "how": "digits"}]


@pytest.mark.parametrize("text,kind", [
    ("fell 0.72% today", "pack_number"), ("a 25 basis point cut", "external_figure"), ("a 10% tariff", "external_figure"),
    ("since 2014", "date"), ("on June 26", "date"), ("the 3rd of June", "date"), ("in the 1990s", "date"),
    ("three percent", "external_figure"), ("two hundred basis points", "external_figure"),
    ("half a point", "external_figure"), ("a quarter-point cut", "external_figure"), ("Q3 results", "other"),
    ("yields near 4.25%", "pack_number"),
    ("fell after 2 p.m.", "time"), ("by 10:35, it was over", "time"), ("by 3pm", "time"), ("at 11 ET", "time"),
])
def test_typed_span_kinds(text, kind):
    from mca.brief.numbers import typed_spans

    # In display units by kind: a return of -0.72% and a yield of 4.25% (percent), a count of 3.
    (sp,) = typed_spans(text, set(), {"percent": [0.72, 4.25], "count": [3.0]})
    assert sp["kind"] == kind, sp


def test_fixed_names_and_method_windows_are_not_numbers():
    from mca.brief.numbers import typed_spans

    assert typed_spans("The S&P 500, Russell 2000, Nasdaq-100, the 10-year yield, the 3-month bill "
                       "and the 200-day average; a 10-K filing.", set(), {}) == []


def test_validator_counts_rejected_spans_by_kind(pack):
    d = _draft(pack)
    d["summary"] = "Chips fell 7.76% after a 25 basis point cut announced on June 26; three percent of names gained."
    v = validate(d, pack)
    assert {e.get("kind") for e in v["errors"]} >= {"external_figure", "date"}
    assert sum(v["rejected_spans"].values()) == sum(e["rule"] == "typed_number" for e in v["errors"]) == 4


def test_a_source_date_is_a_reference(pack):
    d = _draft(pack)
    d["sources"][0]["published"] = "2023-12-18"
    d["summary"] = "The story ran on {{source:1.published}} {{source:1}}."
    r = render(d, pack)
    assert r.ok and "December 18, 2023" in "".join(s["text"] for s in r.fields["summary"])
    d["summary"] = "{{source:1.url}} {{source:3}}"
    reasons = " | ".join(p["reason"] for p in render(d, pack).problems)
    assert "only .published" in reasons and "no source 3" in reasons


def test_fact_direction_words_always_match_the_sign(day_results):
    """Every fact on the fixture days: a fact's direction word is the sign of the value it read."""
    from mca.brief import facts

    up, down = {"rose", "above", "beat", "lift", "up"}, {"fell", "below", "lagged", "lower", "down"}
    n = 0
    for r in day_results.values():
        for f in facts.available(r.data_pack()):
            words = set(f.text.replace(",", " ").split())
            signed = [x["value"] for x in f.facts if x["format"] in ("move", "move1") and isinstance(x["value"], float)]
            if len(signed) == 1 and words & (up | down) and not f.name.endswith((".split", ".expected", ".usual")):
                n += 1
                assert bool(words & up) == (signed[0] > 0) or round(signed[0], 4) == 0, (f.name, f.text)
    assert n > 50


def test_value_references_and_formats_are_bare_values(pack):
    """Numbers come only from facts: a value reference or a format in prose is rejected, whatever words are near it."""
    spy = next(g for g in pack["glance"] if g["ticker"] == "SPY")["return"]
    wrong = "rose" if spy < 0 else "fell"
    r = "pack.glance[ticker=SPY].return"
    d = _draft(pack)
    for text in (f"SPY closed {{{{{r}|abs_pct}}}} higher.", f"SPY {wrong} {{{{{r}|share}}}}.",
                 f"SPY {wrong} {{{{{r}}}}}.", f"SPY {{{{{r}|move}}}}.", "Flags fell to {{pack.chance.flags}}.",
                 "{{pack.glance[ticker=SPY].ticker|text}} led.",
                 "The history starts on {{card:%s.lead.detail.history_since}}." % pack["cards"][0]["id"],
                 "The pair usually moves {{pack.edges[0].edge}}."):
        d["summary"] = text
        v = validate(d, pack)
        # a format the field does not take fails to render; one it takes renders and is a bare value
        assert {e["rule"] for e in v["errors"]} & {"bare_value", "render"} and not v["ok"], text
    # Names stay references: a card's display, a driver, a pack row's ticker.
    cid = pack["cards"][0]["id"]
    d["summary"] = (f"{{{{card:{cid}.display}}}} broke from {{{{card:{cid}.lead.detail.driver}}}}; "
                    "{{pack.glance[ticker=SPY].ticker}} was the market.")
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]


def test_reported_needs_a_source_and_soft_rules_warn(pack):
    d = _draft(pack)
    d["cards"][0]["reported"] = "Export rules were reported."  # basis stays "reported"
    d["sources"].append({"url": "https://example.com/b", "title": "B", "publisher": "Example"})
    v = validate(d, pack)
    assert [e["rule"] for e in v["errors"]] == ["unsourced_report", "basis"]
    rules = {w["rule"] for w in v["warnings"]}
    assert "uncited_source" in rules


def test_context_evidence_warns(day_results):
    """On a card whose split is context (a volume, streak or 200-day flag), citing the split warns."""
    from mca.brief import facts

    for r in day_results.values():
        pack = r.data_pack()
        names = {f.name for f in facts.available(pack)}
        card = next((c for c in pack["cards"] if (c.get("split") or {}).get("relation") == "context"
                     and f"{c['id']}.split" in names), None)
        if card:
            break
    else:
        pytest.skip("no context-evidence card on the fixture days")
    d = _draft(pack)
    cid = card["id"]
    d["cards"] = [{**c, "reading": "Most of it was the market: {{fact:%s.split}}." % cid, "basis": "inferred"}
                  if c["id"] == cid else c for c in d["cards"]]
    v = validate(d, pack)
    assert any(w["rule"] == "context_evidence" and cid in w["where"] for w in v["warnings"])


def test_draft_command(tmp_path, pack, capsys):
    from mca import cli

    (tmp_path / "d.json").write_text(json.dumps(_draft(pack)))
    (tmp_path / "p.json").write_text(json.dumps(pack))
    assert cli.main(["draft", str(tmp_path / "d.json"), str(tmp_path / "p.json")]) == 0
    assert "OK: 0 errors" in capsys.readouterr().out


def same_up_to_float_noise(a, b, path="$", rel=1e-9) -> list[str]:
    """Differences between two JSON values: structure and every string exact, floats within `rel`.

    Computed floats can differ in the last digit across runners (summation order,
    BLAS, CPU). Strings, which include every rendered segment's text and
    text_final, stay exact, so a value that rounds differently on another machine
    still fails here.
    """
    import math

    if isinstance(a, bool) or isinstance(b, bool) or not (isinstance(a, (int, float)) and isinstance(b, (int, float))):
        if type(a) is not type(b):
            return [f"{path}: {a!r} vs {b!r}"]
    if isinstance(a, dict):
        if a.keys() != b.keys():
            return [f"{path}: keys {sorted(a.keys() ^ b.keys())}"]
        return [d for k in a for d in same_up_to_float_noise(a[k], b[k], f"{path}.{k}", rel)]
    if isinstance(a, list):
        if len(a) != len(b):
            return [f"{path}: length {len(a)} vs {len(b)}"]
        return [d for i, (x, y) in enumerate(zip(a, b)) for d in same_up_to_float_noise(x, y, f"{path}[{i}]", rel)]
    if isinstance(a, float) or isinstance(b, float):
        return [] if math.isclose(a, b, rel_tol=rel, abs_tol=1e-12) else [f"{path}: {a!r} vs {b!r}"]
    return [] if a == b else [f"{path}: {a!r} vs {b!r}"]


def test_float_noise_comparison():
    assert same_up_to_float_noise({"v": 3.948802816461537, "t": "+1.23%"}, {"v": 3.9488028164615363, "t": "+1.23%"}) == []
    assert same_up_to_float_noise({"v": 3.9488}, {"v": 3.9489}) == ["$.v: 3.9488 vs 3.9489"]
    assert same_up_to_float_noise({"t": "+1.23%"}, {"t": "+1.24%"}) == ["$.t: '+1.23%' vs '+1.24%'"]
    assert same_up_to_float_noise([1, 2], [1]) == ["$: length 2 vs 1"]
    assert same_up_to_float_noise({"a": 1}, {"a": True}) != []


def test_expected_counts_read_about_n(pack):
    r = resolve(parse("{{pack.chance.expected}}"), pack)
    assert r.fmt == "about" and r.display == f"about {round(pack['chance']['expected'])}"


def test_raw_subjects_are_ids_not_names(day_results, plants):
    p = day_results[plants.stock_bond_break].data_pack()
    pair = next(c for c in p["cards"] if c["check"] == "broken_pair")
    assert pair["ticker"] is None and pair["display"] == " and ".join(pair["subject"].split("|"))
    assert all("ticker" in c and c.get("display") for c in p["cards"])
    for ref in (f"{{{{card:{pair['id']}.subject}}}}", f"{{{{card:{pair['id']}.lead.subject}}}}",
                f"{{{{card:{pair['id']}.members[0]}}}}", f"{{{{pack.cards[id={pair['id']}].subject}}}}",
                f"{{{{card:{pair['id']}.subject|text}}}}"):
        with pytest.raises(RefError, match="an id, not a name"):
            resolve(parse(ref), p)
    assert resolve(parse(f"{{{{card:{pair['id']}.display}}}}"), p).display == pair["display"]


def test_display_names():
    from mca.pipeline import display_name

    assert display_name("SPY|TLT") == "SPY and TLT"
    assert display_name("PEP:200d", "PEP") == "PEP"
    assert display_name("market:breadth") == "market breadth"
    assert display_name("event:CPI") == "CPI" and display_name("topic:tariffs") == "tariffs"
    assert display_name("VIX") == "VIX"


def test_pack_hash_is_canonical():
    from mca.brief import pack_hash

    a = {"b": 1.5, "a": [1, {"y": "é", "x": None}]}
    b = {"a": [1, {"x": None, "y": "é"}], "b": 1.5}
    assert pack_hash(a) == pack_hash(b) and pack_hash(a).startswith("sha256:") and len(pack_hash(a)) == 71
    assert pack_hash(a) != pack_hash({**a, "b": 1.5000000001})


def test_synthetic_sources_are_marked_in_text(pack):
    d = _draft(pack)
    d["sources"][0]["synthetic"] = True
    assert "(synthetic example)" in render(d, pack).text()
    assert "(synthetic example)" not in render(_draft(pack), pack).text()


def _fixture_diffs(path, fresh):
    """Fixture vs fresh build. A pack hash is over raw floats, so it is checked for agreement within
    each brief rather than by value; everything else as same_up_to_float_noise."""
    old = json.loads(path.read_text())
    for data in (old, fresh):
        for b in data["briefs"]:
            assert b["pack_hash"].startswith("sha256:") and b["rendered"]["pack_hash"] == b["pack_hash"]
            b["pack_hash"] = b["rendered"]["pack_hash"] = "<hash>"
    return same_up_to_float_noise(old, fresh)


def test_invalid_fixtures_are_current_and_withheld(sample_packs):
    from pathlib import Path

    from mca.brief import sample

    path = Path(__file__).parents[1] / "fixtures" / "rendered-briefs-invalid.json"
    fresh = json.loads(json.dumps(sample.build_invalid_fixtures(sample_packs), ensure_ascii=False))
    diffs = _fixture_diffs(path, json.loads(json.dumps(fresh)))
    assert not diffs, f"invalid fixtures are stale; regenerate them: {diffs[:10]}"
    why = {b["withheld_because"]: b for b in fresh["briefs"]}
    assert why["render_problems"]["rendered"]["problems"] and not why["render_problems"]["validator"]["ok"]
    assert not why["validator_errors"]["rendered"]["problems"] and not why["validator_errors"]["validator"]["ok"]
    late = why["cause_after_close"]
    assert not late["rendered"]["problems"] and [e["verdict"] for e in late["validator"]["errors"]] == ["after_close"]


def test_rendered_fixtures_are_current_and_clean(sample_packs):
    """analyst/fixtures/rendered-briefs.json (the reading view's sample briefs) matches the code, and every
    sample draft passes the validator with no findings. Regenerate with:
    python -c "from mca.brief import sample; sample.write_fixtures('fixtures/rendered-briefs.json')"  (also writes rendered-briefs-invalid.json)
    """
    from pathlib import Path

    from mca.brief import sample

    path = Path(__file__).parents[1] / "fixtures" / "rendered-briefs.json"
    fresh = json.loads(json.dumps(sample.build_fixtures(sample_packs), ensure_ascii=False))
    diffs = _fixture_diffs(path, json.loads(json.dumps(fresh)))
    assert not diffs, f"fixtures are stale; regenerate them (see the docstring): {diffs[:10]}"
    for b in fresh["briefs"]:
        # The one warning a clean brief may carry: a reported cause whose timing code could not check (a
        # condition with no single time, or the day's cause, which is not timed against one instrument).
        other = [w for w in b["validator"]["warnings"] if (w["rule"], w.get("verdict")) != ("cause_time", "unchecked")]
        assert b["validator"]["ok"] and not other, (b["date"], b["validator"])
        assert "{{" not in b["text_final"] and "[?]" not in b["text_final"]
    cards = [c for b in fresh["briefs"] for c in b["rendered"]["cards"]]
    assert {"reported", "inferred", "unexplained"} <= {c["basis"] for c in cards}
    # every part of the shape the reading view shows (sample.full_shape_draft), and a brief written by code
    full = next(b["rendered"] for b in fresh["briefs"] if b["rendered"]["day_cause"]["basis"] == "reported")
    assert {"with_day", "against_day", "unrelated"} <= {c["relation_to_day"] for c in full["cards"]}
    assert any(c["channel_sourced"] for c in full["cards"]) and full["day_cause"]["channel_sourced"]
    # a day's cause with a time: the reason says why it is not timed, naming no field
    assert full["day_cause"]["cause_fit"]["reason"] == "the day's cause is not timed against one instrument"
    assert [s["date_status"] for s in full["sources"]] == ["confirmed", "from the link", "not confirmed"]
    code = [b["rendered"] for b in fresh["briefs"] if b["rendered"]["written_by"] == "code"]
    assert [r["fallback_reason"] for r in code] == ["guard"]
    assert any(any("facts" in s for s in b["rendered"]["watch_next"]) for b in fresh["briefs"])
    sources = [x for b in fresh["briefs"] for x in b["rendered"]["sources"]]
    assert sources and all(x["synthetic"] is True and "synthetic" not in (x["title"] + x["publisher"]).lower()
                           for x in sources)
    assert not any("|" in b["text_final"] for b in fresh["briefs"])
    # Synthetic bars give the fixtures each timing status, and the reported event cause a checked verdict
    # (the reported condition, flows, has no single time: unchecked).
    packs = {c["id"]: c for _, pk in sample_packs[1] for c in pk["cards"]}
    statuses = {c["timing"].get("status") if c["timing"]["applicable"] else "not_applicable" for c in packs.values()}
    assert {"ok", "small_move", "unavailable", "not_applicable"} <= statuses
    assert sorted((c["cause_type"], c["cause_fit"]["verdict"]) for c in cards if c["basis"] == "reported") == [
        ("flows", "unchecked"), ("government_policy", "fits")]


def _two_cards(pack):
    """Two cards with a ticker and a move fact, for the cross-card and composition tests."""
    from mca.brief import facts

    names = {f.name for f in facts.available(pack)}
    out = [c for c in pack["cards"] if c.get("ticker") and f"{c['id']}.move" in names]
    assert len(out) >= 2, [c["id"] for c in pack["cards"]]
    return out[:2]


def _rules(d, pack):
    return {e["rule"] for e in validate(d, pack)["errors"]}


def _card_draft(pack, cid, text):
    from mca.brief.facts import lead_name

    d = _draft(pack)
    card = next(c for c in pack["cards"] if c["id"] == cid)
    next(c for c in d["cards"] if c["id"] == cid)["what_happened"] = "{{fact:%s}}. %s" % (lead_name(card), text)
    return d


def test_a_card_cannot_cite_another_cards_facts(pack):
    """V1. One card's prose pointing at another card's fact read as the first card's move."""
    a, b = _two_cards(pack)
    d = _card_draft(pack, a["id"], f"{{{{fact:{b['id']}.move}}}}.")
    v = validate(d, pack)
    assert [e["where"] for e in v["errors"] if e["rule"] == "cross_card"] == [f"cards.{a['id']}.what_happened"]
    # pack.cards is the same route by another name, and a value besides
    d = _card_draft(pack, a["id"], f"It moved {{{{pack.cards[id={b['id']}].lead.detail.actual}}}}.")
    assert {"cross_card", "bare_value"} <= _rules(d, pack)
    # the pack's facts are every card's to use
    d = _card_draft(pack, a["id"], "{{fact:pack.glance.SPY.move}}.")
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]


def test_one_cards_facts_per_sentence(pack):
    a, b = _two_cards(pack)
    d = _draft(pack)
    for wrong in (f"{{{{fact:{a['id']}.move}}}} and {{{{fact:{b['id']}.move}}}}.",
                  f"{{{{fact:{a['id']}.move}}}}, as {{{{fact:pack.glance.SPY.move}}}}."):
        d["summary"] = wrong
        assert _rules(d, pack) == {"mixed_facts"}, wrong
    d["summary"] = f"{{{{fact:{a['id']}.move}}}}. {{{{fact:{b['id']}.move}}}}; {{{{fact:{b['id']}.rarity}}}}."
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]


@pytest.mark.parametrize("frame", [
    "{{card:own-way-xlv.display}}, which {{fact:F}}, led.",      # a relative clause
    "{{fact:F}}'s rally led.",                                     # a possessive
    "In {{fact:F}} the story was chips.",                          # after a preposition
    "Chips fell after {{fact:F}}.",                                # "after" is not a connective
    "{{fact:F}} before the close.",                                # nor is "before"
    "{{fact:F}}{{fact:pack.verdict}}.",                            # two facts with nothing between
    "{{card:own-way-xlv.display}} {{fact:F}}.",                    # a name stuck to a fact
    "{{fact:F}} {{card:own-way-xlv.display}} led.",                 # and after one
    "{{fact:F}} {{fact:pack.verdict}}.",                           # two facts with a space between
    # F1: any model word in a fact sentence can attach the fact's number to another subject
    "European stocks and {{fact:F}}.",
    "Broadcom, Micron and {{fact:F}}.",
    "Nvidia did the same: {{fact:F}}.",
    "{{fact:F}}, and so did gold miners.",
    "{{fact:F}}, a tenth of the Nasdaq's drop.",
    "Headline: {{fact:F}}.",
    "Today, {{fact:F}}.", "One thing stood out: {{fact:F}}.", "Health care held up; {{fact:F}}.",
    "Defensive funds gained, and {{fact:F}}.", "Health care led as {{fact:F}}.", "{{fact:F}}, while bonds slipped.",
    "{{fact:F}} but the rally faded.",
])
def test_a_fact_sentence_holds_only_facts_and_connectives(pack, frame):
    d = _draft(pack)
    d["summary"] = frame.replace("F", "own-way-xlv.move")
    assert "fact_frame" in _rules(d, pack), frame


@pytest.mark.parametrize("frame", [
    "{{fact:F}}.", "{{fact:F}}; {{fact:R}}.", "{{fact:F}}, and {{fact:R}}.", "{{fact:F}} as {{fact:R}}.",
    "{{fact:F}}, while {{fact:R}}.", "{{fact:F}} but {{fact:R}}.", "{{fact:F}}: {{fact:R}}.",
    "{{fact:F}}. Defensive funds held up, and bonds slipped.",
])
def test_allowed_fact_sentences_pass(pack, frame):
    d = _draft(pack)
    d["summary"] = frame.replace("F", "own-way-xlv.move").replace("R", "own-way-xlv.rarity")
    assert validate(d, pack)["ok"], (frame, validate(d, pack)["errors"])


@pytest.mark.parametrize("frame", [
    "{{fact:F}} so {{fact:R}}.", "{{fact:F}} after {{fact:R}}.", "{{fact:F}}, so {{fact:R}}.",
    "{{fact:F}} and then {{fact:R}}.", "{{fact:F}} {{fact:R}}.", "{{fact:F}}, but sharply {{fact:R}}.",
])
def test_only_the_four_connectives_join_two_facts(pack, frame):
    d = _draft(pack)
    d["summary"] = frame.replace("F", "own-way-xlv.move").replace("R", "own-way-xlv.rarity")
    assert _rules(d, pack) == {"fact_frame"}, frame


def test_a_source_may_stand_in_a_fact_sentence(pack):
    d = _draft(pack)
    if not d.get("sources"):
        pytest.skip("the sample draft cites no source")
    d["summary"] = "{{fact:own-way-xlv.move}} {{source:1}}."
    assert "fact_frame" not in _rules(d, pack)


def test_a_name_beside_facts_that_are_not_about_it(pack):
    """X-1, X-5 in fact form: SPY named beside XLV's move; XLV named beside SPY's."""
    d = _draft(pack)
    for wrong in ("SPY rose, and {{fact:own-way-xlv.move}}.", "Unlike XLV, {{fact:pack.glance.SPY.move}}.",
                  "{{card:own-way-smh.display}} slipped, and {{fact:own-way-xlv.move}}."):
        d["summary"] = wrong
        # F1 rejects any word beside a fact; unowned_name still names the stray instrument.
        assert _rules(d, pack) == {"unowned_name", "fact_frame"}, wrong
    # the driver belongs to the expected-move fact (fact_frame alone: the name is owned)
    d["summary"] = "SPY set the tone: {{fact:own-way-xlv.expected}}."
    assert _rules(d, pack) == {"fact_frame"}
    # a sentence break ends a name's reach ("the U.S." does not end one)
    d["summary"] = "SPY slipped. {{fact:own-way-xlv.move}}."
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]
    d["summary"] = "XLV led the U.S. stocks, and {{fact:pack.glance.SPY.move}}."
    assert _rules(d, pack) == {"unowned_name", "fact_frame"}


def test_the_lead_fact_is_required(pack):
    cid = pack["cards"][0]["id"]
    d = _draft(pack)
    d["cards"][0]["what_happened"] = "{{fact:%s.rarity}}." % cid
    v = validate(d, pack)
    assert [(e["rule"], e["where"]) for e in v["errors"]] == [("lead_fact", f"cards.{cid}.what_happened")]


def test_names_typed_by_hand_include_company_and_index_names(pack):
    d = _draft(pack)
    d["summary"] = "The S&P 500 fund SPY slipped. {{fact:pack.glance.SPY.move}}."
    v = validate(d, pack)
    assert v["ok"] and v["unverified_names"] == [], v
    # F1 rejects the sentence (words beside a fact); the unknown name is still listed for a reader of the
    # rejected draft. A valid draft has no words beside its facts, so nothing to list.
    d["summary"] = "Acme Widgets slipped, and {{fact:pack.glance.SPY.move}}."
    v = validate(d, pack)
    assert v["unverified_names"] == [{"where": "summary", "words": ["Widgets"]}], v
    assert {e["rule"] for e in v["errors"]} == {"fact_frame"}


# ------------------------------------------------------------------ V2: kinds, both-sided direction words
@pytest.mark.parametrize("fmt,value,want", [
    ("move", -0.0215, "fell 2.15%"), ("move", 0.0215, "rose 2.15%"), ("move", 0.0, "was unchanged"),
    ("move1", -0.0216, "fell 2.2%"), ("updown_pct", -0.0215, "down 2.15%"), ("updown_pct", 0.01, "up 1.00%"),
    ("higherlower_pct", -0.0215, "2.15% lower"), ("higherlower_pct", 0.0215, "2.15% higher"),
    ("abovebelow_pct", -0.032, "3.20% below"), ("abovebelow_pct", 0.032, "3.20% above"),
])
def test_combined_formats_write_their_own_direction_word(fmt, value, want):
    assert FORMATS[fmt](value, fmt) == want


def test_a_fields_kind_decides_which_formats_it_takes(pack):
    """V2. A signed return cannot be shown as a share, as raw text, or without its sign."""
    cid = pack["cards"][0]["id"]
    act = f"card:{cid}.lead.detail.actual"
    for fmt in ("share", "text", "abs_pct", "abs_pct1", "yield", "one_in"):
        with pytest.raises(RefError, match="does not take"):
            resolve(parse(f"{{{{{act}|{fmt}}}}}"), pack)
    for fmt in ("pct", "pct1", "dir", "move", "higherlower_pct", "abovebelow_pct", "updown_pct"):
        resolve(parse(f"{{{{{act}|{fmt}}}}}"), pack)
    # a magnitude that cannot be negative keeps abs_pct; a count takes no percent
    assert resolve(parse(f"{{{{card:{cid}.lead.detail.typical|abs_pct}}}}"), pack).fmt == "abs_pct"
    with pytest.raises(RefError, match="does not take"):
        resolve(parse("{{pack.chance.flags|pct}}"), pack)
    with pytest.raises(RefError, match="does not take"):
        resolve(parse("{{pack.chance.flags|text}}"), pack)


# ------------------------------------------------------------------ V3: tenors and windows, counts in words
@pytest.mark.parametrize("text", ["a 20-day high", "a 5-year record", "its best 30-day stretch",
                                  "the worst 3-month low", "the 10-year rose", "a 200-day best"])
def test_a_tenor_or_window_is_a_name_only_before_its_noun(text):
    from mca.brief.numbers import typed_spans

    assert typed_spans(text, set(), {}), text


@pytest.mark.parametrize("text", ["the 10-year yield", "the 2-year and 10-year notes", "the 3-month bill",
                                  "the 200-day average", "a 50-day moving average", "the 60-day correlation",
                                  "the 30-year Treasury", "the 20-day window"])
def test_a_tenor_or_window_before_its_noun_is_a_name(text):
    from mca.brief.numbers import typed_spans

    assert typed_spans(text, set(), {}) == [], text


@pytest.mark.parametrize("text,spans", [
    ("three of the eleven sectors rose", ["three", "eleven"]), ("a dozen stocks fell", ["a dozen"]),
    ("it gained for two days", ["two"]), ("a three-day run", ["a three"]), ("forty-two names gained", ["forty-two"]),
    ("dozens of stocks", ["dozens"]),
])
def test_number_words_used_as_counts_are_typed_numbers(text, spans):
    from mca.brief.numbers import typed_spans

    got = typed_spans(text, set(), {})
    assert [s["text"] for s in got] == spans and {s["kind"] for s in got} == {"other"}, got


@pytest.mark.parametrize("text", ["Magnificent Seven stocks", "after the G7 met", "quarterly results",
                                  "the second half of the session", "results for the third quarter",
                                  "third-quarter results", "the first half", "a first look at the data",
                                  "the second reading of GDP", "shareholders of record", "he spoke on the record",
                                  "the move may unfold slowly", "most sectors fell"])
def test_ordinary_words_are_not_counts(text):
    from mca.brief.numbers import typed_spans

    assert typed_spans(text, set(), {}) == [], text


def test_a_count_in_words_fails_the_brief(pack):
    d = _draft(pack)
    d["summary"] = "Three of the eleven sector funds rose."
    v = validate(d, pack)
    assert [e["rule"] for e in v["errors"]] == ["typed_number", "typed_number"], v["errors"]


# ------------------------------------------------------------------ V5: the soft rules
@pytest.fixture(scope="module")
def quiet_pack(day_results, plants):
    return day_results[plants.quiet[0]].data_pack()


def test_alarm_words_warn_only_on_a_quiet_day(quiet_pack, pack):
    from mca.brief import sample

    assert quiet_pack["chance"]["verdict"] == "quiet" and pack["chance"]["verdict"] != "quiet"
    d = sample.sample_draft(quiet_pack)
    d["headline"] = "It was a historic crash. {{fact:pack.verdict}}."
    v = validate(d, quiet_pack)
    assert v["ok"] and [w["rule"] for w in v["warnings"]] == ["quiet_day"] and "historic" in v["warnings"][0]["detail"]
    d["headline"] = "It was a calm day. {{fact:pack.verdict}}."
    assert validate(d, quiet_pack)["warnings"] == []
    b = _draft(pack)
    b["headline"] = "It was a historic crash. {{fact:pack.verdict}}."
    assert "quiet_day" not in {w["rule"] for w in validate(b, pack)["warnings"]}


@pytest.mark.parametrize("text,spans", [
    # magnitude: ordinals, multiples, fractions, periods
    ("a half-day session", [("half", "magnitude")]), ("SPY fell twice as far", [("twice", "magnitude")]),
    ("its losses doubled", [("doubled", "magnitude")]), ("volume tripled", [("tripled", "magnitude")]),
    ("its gain halved", [("halved", "magnitude")]),
    ("a threefold rise", [("threefold", "magnitude")]), ("a tenth of the move", [("tenth", "magnitude")]),
    ("a quarter of the move", [("quarter", "magnitude")]), ("two thirds of it", [("two", "other"), ("thirds", "magnitude")]),
    ("the first time", [("first", "magnitude")]), ("the twenty-first session", [("twenty-first", "magnitude")]),
    ("a decade high", [("decade", "magnitude")]), ("not seen in a century", [("century", "magnitude")]),
    # record and superlative words
    ("one of the largest moves", [("largest", "record")]), ("a record move", [("record", "record")]),
    ("its biggest drop ever", [("biggest", "record"), ("ever", "record")]),
    ("the most since the spring", [("the most", "record")]), ("the least active", [("the least", "record")]),
    ("the smallest gain", [("smallest", "record")]), ("its highest close", [("highest", "record")]),
    ("the lowest close", [("lowest", "record")]), ("an unprecedented fall", [("unprecedented", "record")]),
    ("never before seen", [("never before", "record")]), ("an all-time high", [("all-time", "record")]),
    ("the worst in years", [("in years", "record")]), ("in 10 years", [("in 10 years", "record")]),
    ("in many months", [("in many months", "record")]),
])
def test_size_and_record_words_are_typed_numbers(text, spans):
    """F2. A size, a rank or a record claim in words is as typed as a digit: only a fact states it."""
    from mca.brief.numbers import typed_spans

    got = typed_spans(text, set(), {})
    assert sorted((s["text"], s["kind"]) for s in got) == sorted(spans), got


def _src_draft(pack, summary):
    from mca.brief import sample

    d = sample.sample_draft(pack, example_source=True)
    d["summary"] = summary
    return d


@pytest.mark.parametrize("sentence", [
    "Results for the third quarter were released {{source:1}}.", "The company doubled its buyback {{source:1}}.",
    "It was the first rate cut this year {{source:1}}.", "The largest US lender reported {{source:1}}.",
    "Prices reached the highest level since spring {{source:1}}.", "Gold hit an all-time high {{source:1}}.",
    "Half of the sector's members fell {{source:1}}.",
])
def test_a_size_or_record_word_in_a_sentence_citing_a_source_is_the_sources_claim(pack, sentence):
    """R1a. The claim is about the world and the cited source makes it: a warning (counted), not an error."""
    v = validate(_src_draft(pack, "{{fact:pack.glance.SPY.move}}. " + sentence), pack)
    assert v["ok"], (sentence, v["errors"])
    if "third quarter" not in sentence:
        assert "sourced_claim" in {w["rule"] for w in v["warnings"]}, sentence


@pytest.mark.parametrize("sentence,rule", [
    ("Results for the third quarter were released.", None), ("Shareholders of record were paid.", None),
    ("The second half of the session was calmer.", None),
    ("The largest US lender reported results.", "record_claim"),      # not about a move: a warning
    ("The biggest banks fell.", "error"), ("Gold hit an all-time high.", "error"),
    ("Its losses doubled.", "error"), ("It was the first rate cut this year.", "error"),
])
def test_without_a_source_record_words_block_only_about_a_move(pack, sentence, rule):
    """R1b, R1c. With no source a size word blocks, a record word blocks when the sentence is about a move or a
    level (else it warns), and a period name or "of record" is never one."""
    v = validate(_src_draft(pack, "{{fact:pack.glance.SPY.move}}. " + sentence + " {{source:1}} is cited here."),
                 pack)
    got = {e["rule"] for e in v["errors"] if e["where"] == "summary"}
    warn = {w["rule"] for w in v["warnings"] if w["where"] == "summary"}
    if rule == "error":
        assert "typed_number" in got, (sentence, v["errors"])
    else:
        assert not got, (sentence, v["errors"])
        assert (rule in warn) if rule else not (warn & {"record_claim", "sourced_claim"}), (sentence, warn)


@pytest.mark.parametrize("summary", [
    "{{fact:pack.glance.SPY.move}}. So did gold miners.", "{{fact:pack.glance.SPY.move}}. Same for Broadcom.",
    "{{fact:pack.glance.SPY.move}}! And gold miners.", "Gold miners too! {{fact:pack.glance.SPY.move}}.",
    "{{fact:pack.glance.SPY.move}}.” Gold miners too.", "{{fact:pack.glance.SPY.move}}.\n- And gold miners.",
    "{{fact:pack.glance.SPY.move}}. Gold miners, again.", "{{fact:pack.glance.SPY.move}}. Bonds as well.",
    "Likewise for bonds. {{fact:pack.glance.SPY.move}}.", "{{fact:pack.glance.SPY.move}}.\n- and gold miners",
])
def test_a_sentence_beside_a_fact_may_not_lean_on_it(pack, summary):
    """R2. The reviewer's elliptical sentences borrow the fact for something it is not about."""
    d = _draft(pack)
    d["summary"] = summary
    assert "elliptical" in _rules(d, pack), (summary, validate(d, pack)["errors"])


@pytest.mark.parametrize("summary", [
    "{{fact:pack.glance.SPY.move}}. Defensive funds held up, and bonds slipped.",
    "{{fact:pack.glance.SPY.move}}. Nothing scheduled stands out for the next session.",
    "{{fact:pack.glance.SPY.move}}. Chip stocks led the decline. Bonds as well.",   # not beside the fact
])
def test_a_full_sentence_beside_a_fact_is_fine(pack, summary):
    d = _draft(pack)
    d["summary"] = summary
    assert "elliptical" not in _rules(d, pack), validate(d, pack)["errors"]


# U1 (the reviewer and the planner, 2026-12-12): the two sentences the no-verb arm refused in paid runs, both full
# sentences whose verb is not in VERBS (12-08 watch_next, 10 words; 12-10 two news-spike cards, 13 words).
LOGGED_NO_VERB = ["Markets expect the Fed to raise rates at that decision.",
                  "The flag measures the topic's share of news coverage against its recent history."]


def _no_verb(v, where):
    return [w for w in v["warnings"] if w["rule"] == "no_verb" and w["where"] == where]


@pytest.mark.parametrize("sentence,refused", [
    ("Gold miners, again.", True),                         # the fragment the arm exists for (3 words)
    ("Gold and silver miners, once again.", True),           # 6 words, no verb: still refused
    ("Gold and silver miners, once again today.", False),    # 7 words: a warning instead
    *[(x, False) for x in LOGGED_NO_VERB],
])
def test_the_no_verb_arm_refuses_only_a_short_sentence(pack, sentence, refused):
    from mca.brief.attribution import NO_VERB_MAX_WORDS, word_count

    assert (word_count(sentence) <= NO_VERB_MAX_WORDS) == refused, word_count(sentence)
    d = _draft(pack)
    d["summary"] = "{{fact:pack.glance.SPY.move}}. " + sentence
    v = validate(d, pack)
    assert ("elliptical" in _rules(d, pack)) == refused, v["errors"]
    assert len(_no_verb(v, "summary")) == (0 if refused else 1), v["warnings"]


def test_the_logged_sentences_pass_with_one_warning_end_to_end(pack):
    """The 12-10 card text and the 12-08 watch_next sentence, through validate() as the nightly calls it, with
    nothing patched: no elliptical error, exactly one no_verb warning each, at the field it sits in."""
    from mca.brief.facts import lead_name

    d = _draft(pack)
    card = pack["cards"][0]
    d["cards"][0]["what_happened"] = f"{{{{fact:{lead_name(card)}}}}}. {LOGGED_NO_VERB[1]}"
    d["watch_next"] = "{{fact:pack.glance.SPY.move}}. " + LOGGED_NO_VERB[0]   # a fact this pack has
    v = validate(d, pack)
    assert not [e for e in v["errors"] if e["rule"] == "elliptical"], v["errors"]
    for where, text in ((f"cards.{card['id']}.what_happened", LOGGED_NO_VERB[1]), ("watch_next", LOGGED_NO_VERB[0])):
        w = _no_verb(v, where)
        assert len(w) == 1 and text[:40] in w[0]["detail"], v["warnings"]


def test_record_words_are_errors_on_every_card_and_names_are_masked(pack):
    """F2. A record claim is rejected whatever the card's rarity (it used to warn only when the lead was not the
    most extreme on record); a known name with an ordinal in it is a name."""
    d = _draft(pack)
    for i, c in enumerate(pack["cards"]):
        d["cards"][i]["title"] = "{{card:%s.display}}: a record move." % c["id"]
    v = validate(d, pack)
    hit = {e["where"].split(".")[1] for e in v["errors"] if e["rule"] == "typed_number" and e["kind"] == "record"}
    assert hit == {c["id"] for c in pack["cards"]} and v["rejected_spans"]["record"] == len(pack["cards"])
    assert "record" not in {w["rule"] for w in v["warnings"]}
    from mca.brief.numbers import typed_spans

    def find(t):
        i = t.find("Fifth Third")
        return [(i, i + 11)] if i >= 0 else []

    assert typed_spans("Fifth Third fell.", set(), {}, find) == []
    # in the validator, the names come from the instruments table (and the universe, cards and pack)
    import pandas as pd

    d = _draft(pack)
    d["summary"] = "Shares of Fifth Third slipped. {{fact:pack.glance.SPY.move}}."
    inst = pd.DataFrame({"name": ["Fifth Third Corp."]}, index=["FITB"])
    assert validate(d, pack, instruments=inst)["ok"], validate(d, pack, instruments=inst)["errors"]
    assert {(e["rule"], e.get("kind")) for e in validate(d, pack)["errors"]} == {("typed_number", "magnitude")}
    assert [s["text"] for s in typed_spans("Fifth Third fell a second day.", set(), {}, find)] == ["second"]


def test_warnings_never_block_and_errors_always_do(pack):
    d = _draft(pack)
    d["sources"].append({"url": "https://example.com/b", "title": "B", "publisher": "Example"})
    v = validate(d, pack)
    assert v["ok"] and "uncited_source" in {w["rule"] for w in v["warnings"]}
    d["summary"] = "SPY fell 2.1% on the day."
    v = validate(d, pack)
    assert not v["ok"] and v["errors"]


# --- the cause in two fields, comma splices, short forms, next events, source order (run 1's review) ---

def _fact_names(pack):
    from mca.brief import facts

    return {f.name for f in facts.available(pack)}


@pytest.mark.parametrize("frame", ["{{fact:F}}, {{fact:R}}.", "{{fact:F}}; {{fact:R}}, {{fact:M}}."])
def test_a_comma_alone_between_two_facts_is_a_splice(pack, frame):
    d = _draft(pack)
    d["summary"] = (frame.replace("F", "own-way-xlv.move").replace("R", "own-way-xlv.rarity")
                    .replace("M", "own-way-xlv.gap"))
    assert _rules(d, pack) == {"comma_splice"}, frame


@pytest.mark.parametrize("frame", ["{{fact:F}}, {{fact:R}} and {{fact:M}}.", "{{fact:F}}, {{fact:R}}, and {{fact:M}}."])
def test_a_list_of_facts_ending_in_and_is_not_a_splice(pack, frame):
    d = _draft(pack)
    d["summary"] = (frame.replace("F", "own-way-xlv.move").replace("R", "own-way-xlv.rarity")
                    .replace("M", "own-way-xlv.gap"))
    assert validate(d, pack)["ok"], (frame, validate(d, pack)["errors"])


def test_every_reported_sentence_cites_a_source_or_is_a_fact(pack):
    d = _draft(pack)
    c = d["cards"][0]
    c["reported"] = ("Export rules were reported {{source:1}}. Medtronic reported before the open, slightly short "
                     "of forecasts. {{fact:pack.verdict}}.")
    v = validate(d, pack)
    errs = [e for e in v["errors"] if e["rule"] == "unsourced_report"]
    assert len(errs) == 1 and "Medtronic" in errs[0]["detail"] and errs[0]["where"] == f"cards.{c['id']}.reported"
    # moved to the reading, the same sentence is fine there
    c["reported"] = "Export rules were reported {{source:1}}. {{fact:pack.verdict}}."
    c["reading"] = "Medtronic reported before the open, and no coverage tied it to the move."
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]


def test_the_reading_holds_only_the_cards_own_facts(pack):
    d = _draft(pack)
    c = d["cards"][1]
    c["reading"] = "{{fact:pack.verdict}}. The move fits the group's."
    assert "reading_facts" in _rules(d, pack)
    c["reading"] = f"{{{{fact:{c['id']}.rarity}}}}. The move fits the group's."
    assert "reading_facts" not in _rules(d, pack)


def test_an_inferred_or_unexplained_card_needs_a_reading(pack):
    d = _draft(pack)
    c = d["cards"][1]
    c.update(reading="", reported="Export rules were reported {{source:1}}.", basis="inferred")
    v = validate(d, pack)
    assert any(e["rule"] == "basis" and e["where"] == f"cards.{c['id']}.reading" for e in v["errors"])
    c.update(reported="", reading="")
    r = render(d, pack)
    assert any("both empty" in p["reason"] for p in r.problems)


def test_the_reading_is_shown_under_its_label(pack):
    from mca.brief.schema import READING_LABEL

    d = _draft(pack)
    r = render(d, pack)
    assert r.ok, r.problems
    lines = r.text().splitlines()
    assert f"{READING_LABEL}: No report found." in lines
    assert "Export rules were reported [1]." in lines
    assert all(c["reading_label"] == READING_LABEL for c in r.to_dict()["cards"])


def test_a_second_mention_in_a_paragraph_is_short_and_prose_resets_it(pack):
    names = _fact_names(pack)
    cid = next(c["id"] for c in pack["cards"] if f"{c['id']}.rarity" in names and f"{c['id']}.move" in names
               and c.get("ticker"))
    t = next(c["ticker"] for c in pack["cards"] if c["id"] == cid)
    d = _draft(pack)
    card = next(c for c in d["cards"] if c["id"] == cid)
    from mca.brief.facts import lead_name

    lead = lead_name(next(c for c in pack["cards"] if c["id"] == cid))
    card["what_happened"] = f"{{{{fact:{lead}}}}}; {{{{fact:{cid}.rarity}}}}."
    r = render(d, pack)
    segs = next(c for c in r.cards if c["id"] == cid)["what_happened"]
    rar = next(s for s in segs if s.get("ref", "").endswith(".rarity}}"))
    assert f" in {t} " in rar["full_text"] or f"between {t}" in rar["full_text"]
    assert t not in rar["text"].split(" came")[0] and rar["text"].startswith("a ")
    # the writer's own words in between: the next mention is in full again
    card["what_happened"] = f"{{{{fact:{cid}.move}}}}. The fund led its group. {{{{fact:{cid}.rarity}}}}."
    r = render(d, pack)
    segs = next(c for c in r.cards if c["id"] == cid)["what_happened"]
    rar = next(s for s in segs if s.get("ref", "").endswith(".rarity}}"))
    assert "full_text" not in rar and t in rar["text"]


def test_two_next_event_facts_in_a_field_must_be_the_grouped_fact(pack):
    import copy

    pack = copy.deepcopy(pack)
    pack["events_next"] = [{"event_key": "GDP", "name": "GDP", "date": "2026-12-02", "time_et": "08:30"},
                           {"event_key": "JOBLESS_CLAIMS", "name": "jobless claims", "date": "2026-12-02",
                            "time_et": "08:30"}]
    nexts = sorted(n for n in _fact_names(pack) if n.startswith("pack.next_event."))
    d = _draft(pack)
    d["watch_next"] = f"{{{{fact:{nexts[0]}}}}}. {{{{fact:{nexts[1]}}}}}."
    assert "next_split" in _rules(d, pack)
    d["watch_next"] = "{{fact:pack.next}}."
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]
    assert render(d, pack).text().count("are due on Wednesday, December 2, 2026, at 8:30 a.m. ET") == 1


def test_sources_are_numbered_in_the_order_the_reader_meets_them(pack):
    d = _draft(pack)
    d["sources"] = [{"url": "https://example.com/a", "title": "A", "publisher": "P1"},
                    {"url": "https://example.com/b", "title": "B", "publisher": "P2"},
                    {"url": "https://example.com/c", "title": "C", "publisher": "P3"}]
    d["cards"][0]["reported"] = "Export rules were reported {{source:2}}. A second story agreed {{source:1}}."
    d["cards"][0]["cause_time"] = {"source": 2, "at": pack["date"], "precision": "day"}
    r = render(d, pack, source_dates={"https://example.com/b": "2026-11-24"})
    assert [s["url"][-1] for s in r.sources] == ["b", "a", "c"] and [s["listed"] for s in r.sources] == [2, 1, 3]
    cites = [s for s in r.cards[0]["reported"] if s.get("format") == "source"]
    assert [(s["text"], s["value"]) for s in cites] == [("[1]", 1), ("[2]", 2)]
    assert r.cards[0]["cause_fit"]["cause"]["source"] == 1
    assert [(s["date"], s["date_status"]) for s in r.sources] == [
        ("2026-11-24", "confirmed"), (None, "not confirmed"), (None, "not confirmed")]
    text = r.text()
    assert "[1] P2, “B”, November 24, 2026, https://example.com/b" in text
    assert "[2] P1, “A”, https://example.com/a" in text
    v = validate(d, pack, r)
    assert [w for w in v["warnings"] if w["rule"] == "uncited_source"] == [
        {"where": "sources[3]", "rule": "uncited_source", "detail": "listed but never cited"}]


def _errs_at(v, field):
    return [(e["rule"], e["where"].split(".")[-1]) for e in v["errors"] if e["where"].endswith(field)]


def test_cause_type_goes_with_the_basis_and_a_reported_event_is_timed(pack):
    from mca.brief.validate import validate

    d = _draft(pack)
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]
    rendered = render(d, pack).cards[0]
    assert (rendered["cause_type"], rendered["channel_sourced"], rendered["via"]) == ("government_policy", False, [])
    # none_found only with unexplained, and unexplained only with none_found
    d["cards"][0]["cause_type"] = "none_found"
    assert ("cause_type", "cause_type") in _errs_at(validate(d, pack), "cause_type")
    d = _draft(pack)
    d["cards"][1]["cause_type"] = "flows"
    v = validate(d, pack)
    assert ("cause_type", "cause_type") in _errs_at(v, "cause_type") and not v["ok"]
    # an event reported with no time cannot be checked against the move; a condition can be
    d = _draft(pack)
    del d["cards"][0]["cause_time"]
    assert [e["rule"] for e in validate(d, pack)["errors"]] == ["cause_type"]
    d["cards"][0]["cause_type"] = "rates_or_dollar"
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]
    # missing, or not on the list
    d = _draft(pack)
    del d["cards"][0]["cause_type"]
    assert any(e["rule"] == "cause_type" and "missing" in e["detail"] for e in validate(d, pack)["errors"])
    d["cards"][0]["cause_type"] = "vibes"
    assert any(e["rule"] == "render" and e["where"].endswith("cause_type") for e in validate(d, pack)["errors"])


def test_channel_is_one_sentence_shown_with_the_reading_unless_sourced(pack):
    from mca.brief.validate import validate

    d = _draft(pack)
    text = render(d, pack).text()
    assert "Our reading, not confirmed by a source: Export rules cut what the company can sell abroad." in text
    # empty only for none_found
    d["cards"][0]["channel"] = ""
    assert ("channel", "channel") in _errs_at(validate(d, pack), "channel")
    d = _draft(pack)
    d["cards"][1]["channel"] = "Nothing reached it."
    assert ("channel", "channel") in _errs_at(validate(d, pack), "channel")
    # one sentence
    d = _draft(pack)
    d["cards"][0]["channel"] = "Rules cut sales. Margins fell."
    assert any("2 sentences" in e["detail"] for e in validate(d, pack)["errors"])
    # a source in an unsourced channel, or a sourced channel with none
    d["cards"][0]["channel"] = "Rules cut sales abroad {{source:1}}."
    assert any("set channel_sourced" in e["detail"] for e in validate(d, pack)["errors"])
    d["cards"][0]["channel_sourced"] = True
    v = validate(d, pack)
    assert v["ok"], v["errors"]
    lines = render(d, pack).text().splitlines()
    assert "Export rules were reported [1]. Rules cut sales abroad [1]." in lines
    d["cards"][0]["channel"] = "Rules cut sales abroad."
    assert any("cites no source" in e["detail"] for e in validate(d, pack)["errors"])
    # an unsourced channel takes only the card's own facts, like the reading
    d["cards"][0]["channel_sourced"] = False
    d["cards"][0]["channel"] = "{{fact:pack.glance.SPY.move}}."
    assert ("reading_facts", "channel") in _errs_at(validate(d, pack), "channel")


def test_via_is_checked_against_its_list_only(pack):
    from mca.brief.validate import validate

    d = _draft(pack)
    d["cards"][0]["via"] = ["rates", "dollar"]
    assert validate(d, pack)["ok"]
    d["cards"][0]["via"] = ["rates", "rates"]
    assert ("via", "via") in _errs_at(validate(d, pack), "via")
    d["cards"][0]["via"] = ["mood"]
    assert ("via", "via") in _errs_at(validate(d, pack), "via")
    d = _draft(pack)
    d["cards"][1]["via"] = ["oil"]
    assert ("via", "via") in _errs_at(validate(d, pack), "via")
    # data only: no text of the brief names a path
    d = _draft(pack)
    d["cards"][0]["via"] = ["oil"]
    assert "oil" not in render(d, pack).text()


def test_the_writer_prompt_carries_the_cause_types_and_the_tie_break(pack):
    from mca.brief.schema import CAUSE_TYPES, TIE_BREAK, VIA
    from mca.brief.writer import build_requests

    ct = DRAFT_SCHEMA["properties"]["cards"]["items"]["properties"]["cause_type"]
    assert ct["enum"] == list(CAUSE_TYPES) and TIE_BREAK in ct["description"]
    system = "".join(b["text"] for b in build_requests(pack)["calls"][1]["body"]["system"])
    assert TIE_BREAK in system and ", ".join(VIA) in system
    assert all(f"- {k}: " in system for k in CAUSE_TYPES)


@pytest.mark.parametrize("url, want", [
    ("https://www.cnn.com/2025/04/04/business/china-us-tariffs/index.html", "2025-04-04"),
    ("https://www.bloomberg.com/news/articles/2025-04-04/copper-set-for-weekly-slide", "2025-04-04"),
    ("https://www.nbclosangeles.com/news/business/money-report/china-to-impose/3670218/", None),
    ("https://example.com/2025/13/40/x", None),
    ("https://example.com/a?d=2025-04-04", None),     # the query string is not the link's path
])
def test_the_date_in_a_link(url, want):
    from mca.brief.render import link_date

    assert link_date(url) == want


def test_a_source_shows_the_date_from_its_link_when_search_gave_none(pack):
    d = _draft(pack)
    d["sources"] = [{"url": "https://www.cnn.com/2025/04/04/business/x/index.html", "title": "A", "publisher": "CNN"}]
    r = render(d, pack, source_dates={})
    assert (r.sources[0]["date"], r.sources[0]["date_status"]) == ("2025-04-04", "from the link")
    assert "CNN, “A”, April 4, 2025 (date from the link), https://www.cnn.com" in r.text()
    r = render(d, pack, source_dates={d["sources"][0]["url"]: "2025-04-03"})   # the search's own date wins
    assert (r.sources[0]["date"], r.sources[0]["date_status"]) == ("2025-04-03", "confirmed")
    d["sources"][0]["url"] = "https://example.com/story"
    assert render(d, pack, source_dates={}).sources[0]["date_status"] == "not confirmed"


def test_the_day_cause_comes_before_the_cards_and_follows_the_cause_rules(pack):
    from mca.brief.validate import validate

    d = _draft(pack)
    d["day_cause"] = {"reported": "China announced retaliatory tariffs {{source:1}}.", "reading": "",
                      "basis": "reported", "cause_type": "government_policy",
                      "channel": "The tariffs raised the odds of a slowdown.", "channel_sourced": False,
                      "via": ["rates"], "cause_time": {"source": 1, "at": pack["date"], "precision": "day"}}
    for c in d["cards"]:
        c["relation_to_day"] = "with_day"
    v = validate(d, pack)
    assert v["ok"], v["errors"]
    r = render(d, pack)
    lines = r.text().splitlines()
    assert lines[4] == "What drove the day: China announced retaliatory tariffs [1]."
    assert lines[5] == "Our reading, not confirmed by a source: The tariffs raised the odds of a slowdown."
    assert lines[6] == "[Cause reported by a cited source]" and lines[8].startswith("1. ")
    assert r.to_dict()["day_cause"]["cause_type"] == "government_policy"
    assert r.day_cause["cause_fit"]["verdict"] == "unchecked"
    # a company type, or a card's fact, is not the day's
    bad = {**d, "day_cause": {**d["day_cause"], "cause_type": "own_results"}}
    assert any(e["where"] == "day_cause.cause_type" for e in validate(bad, pack)["errors"])
    cid = pack["cards"][0]["id"]
    bad = {**d, "day_cause": {**d["day_cause"], "reported": f"{{{{fact:{cid}.move}}}}. Tariffs {{{{source:1}}}}."}}
    assert "day_facts" in {e["rule"] for e in validate(bad, pack)["errors"]}
    # the shared rules: an event reported without a time, an unsourced reported sentence
    bad = {**d, "day_cause": {k: v for k, v in d["day_cause"].items() if k != "cause_time"}}
    assert [e["rule"] for e in validate(bad, pack)["errors"]] == ["cause_type"]
    bad = {**d, "day_cause": {**d["day_cause"], "reported": "Tariffs were announced."}}
    assert {"unsourced_report", "basis"} <= {e["rule"] for e in validate(bad, pack)["errors"]}
    # missing
    bad = {k: v for k, v in d.items() if k != "day_cause"}
    assert "day_cause" in {e["rule"] for e in validate(bad, pack)["errors"]}


def test_each_card_says_how_it_relates_to_the_day(pack):
    from mca.brief.validate import validate

    d = _draft(pack)                       # the day's cause is none_found, every card no_day_driver
    assert validate(d, pack)["ok"]
    d["cards"][0]["relation_to_day"] = "with_day"
    assert "relation_to_day" in {e["rule"] for e in validate(d, pack)["errors"]}
    del d["cards"][0]["relation_to_day"]
    assert any("missing" in e["detail"] for e in validate(d, pack)["errors"] if e["rule"] == "relation_to_day")
    d["cards"][0]["relation_to_day"] = "sideways"
    assert any(e["where"].endswith("relation_to_day") and e["rule"] == "render" for e in validate(d, pack)["errors"])


def test_a_held_back_names_return_never_reaches_prose(pack):
    """The planner (2026-12-16): the size of a held name's move cannot be put in the brief, by a reference to its
    data_quality row or typed by hand, in any field of prose, even where the name itself is not typed."""
    import copy

    held = copy.deepcopy(pack)
    held["held_back"] = {"XYZ": "no close today from the provider"}
    held["data_quality"] = [{"ticker": "XYZ", "return": -0.31, "reason": "no close today from the provider"}]
    base = _draft(held)
    assert validate(base, held)["ok"], validate(base, held)["errors"]
    assert resolve(parse("{{pack.data_quality[0].return}}"), held).value == -0.31   # the path itself resolves
    for text, rule in ((" One flagged name moved {{pack.data_quality[0].return}}.", "bare_value"),
                       (" One flagged name moved {{pack.data_quality[ticker=XYZ].return}}.", "bare_value"),
                       (" One flagged name fell 31%.", "typed_number")):
        for field in ("summary", "watch_next", "day_cause", "card"):
            d = copy.deepcopy(base)
            if field == "day_cause":
                d["day_cause"]["reading"] += text
            elif field == "card":
                d["cards"][1]["reading"] += text
            else:
                d[field] = (d[field] + text).strip()
            v = validate(d, held)
            assert not v["ok"] and [e["rule"] for e in v["errors"]] == [rule], (field, text, v["errors"])


def test_prose_naming_a_held_back_name_fails_but_the_held_back_fact_does_not():
    from mca.brief.validate import held_back_errors

    pack = {"held_back": {"HLT": "no close today from the provider"},
            "held_back_names": {"HLT": "Hilton Worldwide Holdings Inc."}}

    def texts(*parts):
        return [("summary", "", [dict(p) for p in parts])]

    bad = [texts({"text": "HLT slipped as it went ex-dividend."}),
           texts({"text": "Shares of Hilton Worldwide fell."}),
           texts({"text": "Hilton Worldwide Holdings Inc. was held back."})]
    for t in bad:
        errs = held_back_errors(t, pack)
        assert [e["rule"] for e in errs] == ["held_back_name"], t
    fine = [texts({"text": "1 name was held back for a data problem: "},
                  {"text": "HLT", "ref": "{{fact:pack.held_back}}", "path": "pack.held_back"}),
            texts({"text": "Hotels were quiet; hilton is not a word here, and HLTX and SHLT are other names."}),
            texts({"text": "Hilton alone is not the stored name."})]
    for t in fine:
        assert held_back_errors(t, pack) == [], t
    assert held_back_errors(bad[0], {"held_back": {}}) == []


def test_a_held_back_ticker_that_is_a_word_counts_only_when_tagged_and_a_move_by_first_name_fails():
    from mca.brief.validate import held_back_errors

    def errs(text, held):
        pack = {"held_back": {t: "no close" for t in held}, "held_back_names": held}
        return [e["rule"] for e in held_back_errors([("summary", "", [{"text": text}])], pack)]

    words = {"A": "Agilent Technologies, Inc.", "T": "AT&T Inc.", "ALL": "The Allstate Corporation",
             "IT": "Gartner, Inc.", "COST": "Costco Wholesale Corporation"}
    # B1 (the reviewer, 2026-12-02): ordinary prose with the word passes
    for text in ("A Fed official sounded hawkish.", "T-bills were steady.", "Not ALL sectors rose.",
                 "IT spending held up.", "COST pressures eased."):
        assert errs(text, words) == [], text
    for text in ("$A slid.", "Agilent (A) was quiet.", "The ticker T was held back.", "Shares of $ALL rose.",
                 "Costco Wholesale was quiet."):
        assert errs(text, words) == ["held_back_name"], text
    hlt = {"HLT": "Hilton Worldwide Holdings Inc."}
    assert errs("HLT-linked bonds were quiet.", hlt) == []   # "-" ends no ticker now
    # B6: the first word right before a move fails; in passing, or apart from the move, it passes
    for text in ("Hilton fell 2% on its ex-dividend day.", "Hilton's shares slid.", "Hilton stock dropped 2%.",
                 "Hilton was lower after the open.", "Hilton sharply underperformed.",
                 "Hilton ended 2% lower.", "Hilton closed down 2%.", "Hilton finished higher.",
                 "Hilton closed up 1.5% on the day."):
        assert errs(text, hlt) == ["held_back_name"], text
    for text in ("Hotel stocks, Hilton among them, rose.", "Hilton hosted an investor day.",
                 "Hilton hosted an investor day. Hotels rose 1%.", "Hilton closed the sale of a hotel.",
                 "Hilton finished its investor day."):
        assert errs(text, hlt) == [], text
    # a common word leading a held-back company's name is ordinary prose (the reviewer, 2026-12-02)
    common = {"NWSA": "News Corporation", "DLTR": "Dollar Tree, Inc.", "EQR": "Equity Residential",
              "STLD": "Steel Dynamics, Inc.", "TGT": "Target Corporation", "PFG": "Principal Financial Group, Inc.",
              "LUV": "Southwest Airlines Co."}
    for text in ("News of the tariffs sent stocks lower.", "Dollar strength weighed on stocks into the close.",
                 "Equity markets fell broadly.", "Steel stocks rose with copper.", "Target rates rose.",
                 "Principal payments rose.", "Southwest storms pushed natural gas higher."):
        assert errs(text, common) == [], text
    gm = {"GM": "General Motors Company"}
    assert errs("General Electric rose 3%.", gm) == []          # a generic first word needs the second
    assert errs("General Motors shares rose 3%.", gm) == ["held_back_name"]
