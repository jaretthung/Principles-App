import json

import pytest

from mca.brief import DRAFT_SCHEMA, FORMATS, RefError, draft_schema, parse, render, resolve
from mca.brief.refs import MINUS


@pytest.fixture(scope="module")
def pack(day_results, plants):
    return day_results[plants.chip_crash].data_pack()


def _draft(pack):
    lead = pack["cards"][0]
    return {
        "date": pack["date"],
        "headline": "Chips broke from the market: {{card:%s.display}} {{card:%s.lead.detail.actual|move}}."
                    % ((lead["id"],) * 2),
        "summary": "SPY moved {{pack.glance[ticker=SPY].return}}. "
                   "{{pack.chance.flags}} flags against {{pack.chance.expected}} expected by chance.",
        "cards": [{"id": c["id"], "title": "{{card:%s.display}}: {{card:%s.label}}" % (c["id"], c["id"]),
                   "what_happened": "As extreme on {{card:%s.lead.n_as_extreme}} of {{card:%s.lead.n_history}} days "
                                    "since {{card:%s.lead.detail.history_since|year}}." % ((c["id"],) * 3),
                   "explanation": "No report found." if i else "Export rules were reported {{source:1}}.",
                   "basis": "unexplained" if i else "reported"}
                  for i, c in enumerate(pack["cards"])],
        "watch_next": "",
        "sources": [{"url": "https://example.com/a", "title": "A", "publisher": "Example"}],
    }


def test_a_full_draft_renders_with_code_written_numbers(pack):
    r = render(_draft(pack), pack)
    assert r.ok, r.problems
    head = r.fields["headline"]
    lead = pack["cards"][0]
    act = lead["lead"]["detail"]["actual"]
    num = next(s for s in head if s.get("format") == "move")
    assert num["text"] == f"{'fell' if act < 0 else 'rose'} {abs(act) * 100:.2f}%"
    assert num["path"] == "card.lead.detail.actual"
    spy = next(s for s in r.fields["summary"] if s.get("path") == "pack.glance[].return")
    assert spy["text"].startswith((MINUS, "+")) and "-" not in spy["text"]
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
         "cards": [{"id": c["id"], "title": "t", "what_happened": "w", "explanation": "e", "basis": "unexplained"}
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
    assert validate(d, p, r)["ok"]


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


def test_direction_words_from_formats_always_match_the_sign(day_results):
    """|dir, |updown, |abovebelow and the combined formats are chosen from the value, so they can never contradict it."""
    from mca.brief import sample
    from mca.brief.refs import COMBINED, WORDS

    n = 0
    for r in day_results.values():
        pack = r.data_pack()
        rendered = render(sample.sample_draft(pack), pack)
        for c in rendered.cards:
            for f in ("title", "what_happened"):
                for s in c[f]:
                    if s.get("format") in WORDS | COMBINED:
                        n += 1
                        up = bool(set(s["text"].split()) & {"rose", "up", "above", "higher"})
                        assert up == (s["value"] > 0) or s["value"] == 0
    assert n > 10


def test_direction_words_must_match_the_sign(pack):
    lead = pack["cards"][0]
    cid, act = lead["id"], lead["lead"]["detail"]["actual"]
    wrong = "rose" if act < 0 else "fell"
    d = _draft(pack)
    d["summary"] = f"{{{{card:{cid}.display}}}} {wrong} {{{{card:{cid}.lead.detail.actual|pct1}}}}."
    v = validate(d, pack)
    assert [e["rule"] for e in v["errors"]] == ["direction"]
    # A word in an earlier clause describes something else.
    other = "fell" if act < 0 else "rose"
    d["summary"] = f"Bonds {wrong}. {{{{card:{cid}.display}}}} moved {{{{card:{cid}.lead.detail.actual}}}}."
    assert validate(d, pack)["ok"]
    d["summary"] = f"{{{{card:{cid}.display}}}} {other} {{{{card:{cid}.lead.detail.actual|pct1}}}}."
    assert validate(d, pack)["ok"]


def test_reported_needs_a_source_and_soft_rules_warn(pack):
    d = _draft(pack)
    d["cards"][0]["explanation"] = "Export rules were reported."  # basis stays "reported"
    d["sources"].append({"url": "https://example.com/b", "title": "B", "publisher": "Example"})
    d["cards"][0]["title"] = "A record move"
    v = validate(d, pack)
    assert [e["rule"] for e in v["errors"]] == ["basis"]
    rules = {w["rule"] for w in v["warnings"]}
    assert "uncited_source" in rules
    assert ("record" in rules) == (pack["cards"][0]["lead"]["n_as_extreme"] != 0)


def test_context_evidence_warns(day_results):
    """On a card whose split is context (a volume, streak or 200-day flag), citing the split warns."""
    for r in day_results.values():
        pack = r.data_pack()
        card = next((c for c in pack["cards"] if (c.get("split") or {}).get("relation") == "context"), None)
        if card:
            break
    else:
        pytest.skip("no context-evidence card on the fixture days")
    d = _draft(pack)
    cid = card["id"]
    d["cards"] = [{**c, "explanation": "Most of it was the market: {{card:%s.split.market}}." % cid, "basis": "inferred"}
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


def test_invalid_fixtures_are_current_and_withheld():
    from pathlib import Path

    from mca.brief import sample

    path = Path(__file__).parents[1] / "fixtures" / "rendered-briefs-invalid.json"
    fresh = json.loads(json.dumps(sample.build_invalid_fixtures(), ensure_ascii=False))
    diffs = _fixture_diffs(path, json.loads(json.dumps(fresh)))
    assert not diffs, f"invalid fixtures are stale; regenerate them: {diffs[:10]}"
    why = {b["withheld_because"]: b for b in fresh["briefs"]}
    assert why["render_problems"]["rendered"]["problems"] and not why["render_problems"]["validator"]["ok"]
    assert not why["validator_errors"]["rendered"]["problems"] and not why["validator_errors"]["validator"]["ok"]
    late = why["cause_after_close"]
    assert not late["rendered"]["problems"] and [e["verdict"] for e in late["validator"]["errors"]] == ["after_close"]


def test_rendered_fixtures_are_current_and_clean():
    """analyst/fixtures/rendered-briefs.json (the reading view's sample briefs) matches the code, and every
    sample draft passes the validator with no findings. Regenerate with:
    python -c "from mca.brief import sample; sample.write_fixtures('fixtures/rendered-briefs.json')"  (also writes rendered-briefs-invalid.json)
    """
    from pathlib import Path

    from mca.brief import sample

    path = Path(__file__).parents[1] / "fixtures" / "rendered-briefs.json"
    fresh = json.loads(json.dumps(sample.build_fixtures(), ensure_ascii=False))
    diffs = _fixture_diffs(path, json.loads(json.dumps(fresh)))
    assert not diffs, f"fixtures are stale; regenerate them (see the docstring): {diffs[:10]}"
    for b in fresh["briefs"]:
        assert b["validator"]["ok"] and not b["validator"]["warnings"], (b["date"], b["validator"])
        assert "{{" not in b["text_final"] and "[?]" not in b["text_final"]
    cards = [c for b in fresh["briefs"] for c in b["rendered"]["cards"]]
    assert {"reported", "inferred", "unexplained"} <= {c["basis"] for c in cards}
    assert any(any("path" in s for s in b["rendered"]["watch_next"]) for b in fresh["briefs"])
    sources = [x for b in fresh["briefs"] for x in b["rendered"]["sources"]]
    assert sources and all(x["synthetic"] is True and "synthetic" not in (x["title"] + x["publisher"]).lower()
                           for x in sources)
    assert not any("|" in b["text_final"] for b in fresh["briefs"])
    # Synthetic bars give the fixtures each timing status, and the reported cause a checked verdict.
    packs = {c["id"]: c for _, pk in sample._packs()[1] for c in pk["cards"]}
    statuses = {c["timing"].get("status") if c["timing"]["applicable"] else "not_applicable" for c in packs.values()}
    assert {"ok", "small_move", "unavailable", "not_applicable"} <= statuses
    assert [c["cause_fit"]["verdict"] for c in cards if c["basis"] == "reported"] == ["fits"]


def _two_valued_cards(pack):
    """Two cards with a numeric lead.detail.actual or return, for the cross-card tests."""
    out = []
    for c in pack["cards"]:
        det = c["lead"].get("detail") or {}
        key = next((k for k in ("actual", "return") if isinstance(det.get(k), (int, float))), None)
        if key and c.get("ticker"):
            out.append((c, f"lead.detail.{key}"))
    assert len(out) >= 2, [c["id"] for c in pack["cards"]]
    return out[:2]


def test_a_card_cannot_cite_another_cards_values(pack):
    """V1. One card's prose pointing at another card's value read as the first card's move."""
    (a, _), (b, path) = _two_valued_cards(pack)
    d = _draft(pack)
    own = next(c for c in d["cards"] if c["id"] == a["id"])
    own["what_happened"] = f"{{{{card:{a['id']}.display}}}} moved {{{{card:{b['id']}.{path}}}}}."
    v = validate(d, pack)
    assert not v["ok"]
    assert [e["where"] for e in v["errors"] if e["rule"] == "cross_card"] == [f"cards.{a['id']}.what_happened"]
    # pack.cards is the same route by another name
    own["what_happened"] = f"It moved {{{{pack.cards[id={b['id']}].{path}}}}}."
    assert [e["rule"] for e in validate(d, pack)["errors"]] == ["cross_card"]


def _rules(d, pack):
    return {e["rule"] for e in validate(d, pack)["errors"]}


def test_every_value_follows_its_owners_name_in_its_sentence(pack):
    """V1b. In a sentence with a number, every name owns a number there and every number's owner is named first."""
    (a, apath), (b, path) = _two_valued_cards(pack)
    A, B = f"{{{{card:{a['id']}.display}}}}", f"{{{{card:{b['id']}.display}}}}"
    av, bv = f"{{{{card:{a['id']}.{apath}}}}}", f"{{{{card:{b['id']}.{path}}}}}"
    d = _draft(pack)
    for wrong, rules in ((f"{A} moved {bv}.", {"unpaired_value", "unowned_name"}),   # another card's name
                         (f"{a['ticker']} moved {bv}.", {"unpaired_value", "unowned_name"}),  # typed by hand
                         (f"Stocks moved {bv}.", {"unpaired_value"}),                   # no name at all
                         (f"{B} slipped. {a['ticker']} moved {bv}.", {"unpaired_value", "unowned_name"}),
                         (f"{a['ticker']} slipped, and {B} moved {bv}.", {"unowned_name"}),  # a name with no number
                         (f"Moving {bv}, {B} led.", {"unpaired_value"})):               # the name after its number
        d["summary"] = wrong
        assert _rules(d, pack) == rules, wrong
    for right in (f"{B} moved {bv}.", f"{b['ticker']} moved {bv}.", f"{a['ticker']} slipped. {B} moved {bv}.",
                  f"{A} moved {av}. {B} moved {bv}."):
        d["summary"] = right
        assert validate(d, pack)["ok"], (right, validate(d, pack)["errors"])


@pytest.fixture(scope="module")
def pair_pack(panel, plants):
    from mca.pipeline import run_day

    return run_day(panel, plants.stock_bond_break, with_relationships=True).data_pack()


def _card_draft(pack, cid, text):
    d = _draft(pack)
    next(c for c in d["cards"] if c["id"] == cid)["what_happened"] = text
    return d


XLV = "{{card:own-way-xlv.lead.detail.actual}}"


def test_x1_a_name_typed_or_referenced_must_own_the_number(pack, pair_pack):
    """Reviewer X-1: SPY "rose" by XLV's move; member a "fell" by member b's return."""
    assert {"own-way-xlv", "own-way-smh"} <= {c["id"] for c in pack["cards"]}
    d = _draft(pack)
    d["summary"] = f"SPY rose {XLV}."
    assert {"unpaired_value", "unowned_name"} <= _rules(d, pack)
    pair = "card:broken-pair-spy-tlt.lead.detail"
    d = _draft(pair_pack)
    d["headline"] = "A test day."
    d["summary"] = f"{{{{{pair}.a}}}} fell {{{{{pair}.return_b}}}}."
    assert _rules(d, pair_pack) == {"unpaired_value", "unowned_name"}
    d["summary"] = f"{{{{{pair}.a}}}} moved {{{{{pair}.return_a}}}}. {{{{{pair}.b}}}} moved {{{{{pair}.return_b}}}}."
    assert validate(d, pair_pack)["ok"], validate(d, pair_pack)["errors"]


def test_x2_a_pack_selector_belongs_to_its_ticker_in_card_text(pack):
    """Reviewer X-2: SMH's card citing XLV's sector-table return as SMH's move."""
    d = _card_draft(pack, "own-way-smh",
                    "{{card:own-way-smh.display}} moved {{pack.sector_table[ticker=XLV].return}}.")
    assert _rules(d, pack) == {"unpaired_value", "unowned_name"}
    d = _card_draft(pack, "own-way-smh", "It moved {{pack.sector_table[ticker=XLV].return}}.")
    assert _rules(d, pack) == {"unpaired_value"}


def test_x3_a_text_value_is_paired_too():
    """Reviewer X-3: SMH "hit its low at" XLV's timing, a string value."""
    from mca.brief import sample

    pk = next(k for _, k in sample._packs()[1] if {"own-way-smh", "own-way-xlv"} <= {c["id"] for c in k["cards"]})
    d = _draft(pk)
    d["summary"] = "{{card:own-way-smh.display}} hit its low at {{card:own-way-xlv.timing.reached.p50}}."
    assert _rules(d, pk) == {"unpaired_value", "unowned_name"}


def test_x4_a_sentence_break_does_not_carry_a_name_over(pack):
    """Reviewer X-4: a name in one sentence (after "U.S." or a closing quote) lending itself to the next."""
    for text in ("XLV led the U.S. Every other fund gained " + XLV + ".",
                 '"XLV held." Others gained ' + XLV + "."):
        d = _draft(pack)
        d["summary"] = text
        assert {"unpaired_value", "contrast"} <= _rules(d, pack), text
        # In XLV's own card a nameless sentence speaks for XLV, and the exclusion word still fails it.
        assert "contrast" in _rules(_card_draft(pack, "own-way-xlv", text), pack), text


def test_x5_contrast_and_exclusion_words_fail_the_sentence(pack):
    """Reviewer X-5: XLV's number read as the rest of the market's, or as a peer's."""
    for text, extra in (("Unlike XLV, the rest of the market moved " + XLV + ".", set()),
                        ("Its chip peer gained " + XLV + ", more than XLV did.", {"unpaired_value"})):
        d = _draft(pack)
        d["summary"] = text
        assert {"contrast"} | extra <= _rules(d, pack), text
        assert "contrast" in _rules(_card_draft(pack, "own-way-xlv", text), pack), text


def test_a_nameless_sentence_in_a_card_carries_only_that_cards_values(pack):
    d = _card_draft(pack, "own-way-xlv", "{{card:own-way-xlv.display}} moved " + XLV + ". It was rare: "
                    "{{card:own-way-xlv.lead.n_as_extreme}} of {{card:own-way-xlv.lead.n_history}} days.")
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]
    # The driver's expected move belongs to the driver, so a nameless sentence cannot carry it.
    d = _card_draft(pack, "own-way-xlv", "It was expected to move {{card:own-way-xlv.lead.detail.expected}}.")
    assert _rules(d, pack) == {"unpaired_value"}


def test_names_typed_by_hand_include_company_and_index_names(pack):
    d = _draft(pack)
    d["summary"] = "The S&P 500 fund SPY moved {{pack.glance[ticker=SPY].return}}."
    v = validate(d, pack)
    assert v["ok"] and v["unverified_names"] == [], v
    d["summary"] = "Acme Widgets moved {{pack.glance[ticker=SPY].return}}."
    v = validate(d, pack)
    assert not v["ok"] and v["unverified_names"] == [{"where": "summary", "words": ["Widgets"]}], v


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


def test_the_reviewers_direction_repros_are_rejected(pack):
    """V2. Each passed the validator before the fix."""
    spy = next(g for g in pack["glance"] if g["ticker"] == "SPY")["return"]
    wrong_after, wrong_before = ("higher", "rose") if spy < 0 else ("lower", "fell")
    r = "pack.glance[ticker=SPY].return"
    d = _draft(pack)
    for text in (f"SPY closed {{{{{r}|abs_pct}}}} {wrong_after}.",      # abs_pct on a signed field
                 f"SPY {wrong_before} {{{{{r}|share}}}}.",               # a format the field does not take
                 f"SPY {wrong_before} {{{{{r}|text}}}}.",                # the raw float
                 f"SPY closed {{{{{r}}}}} {wrong_after}."):              # a direction word after the number
        d["summary"] = text
        v = validate(d, pack)
        assert not v["ok"], text
    d["summary"] = f"SPY closed {{{{{r}}}}} {wrong_after}."
    assert [e["rule"] for e in validate(d, pack)["errors"]] == ["direction"]
    right_after = "lower" if spy < 0 else "higher"
    for text in (f"SPY closed {{{{{r}|higherlower_pct}}}}.", f"SPY {{{{{r}|move}}}}.",
                 f"SPY closed {{{{{r}}}}} {right_after}, and bonds {wrong_before}."):
        d["summary"] = text
        assert validate(d, pack)["ok"], (text, validate(d, pack)["errors"])


def test_a_level_reached_is_not_a_signed_change(pack):
    """"fell to 5 flags": a direction word before "to" and a level describes the change, not the level's sign."""
    d = _draft(pack)
    d["summary"] = "Flags fell to {{pack.chance.flags}} against {{pack.chance.expected}} expected by chance."
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]
    d["summary"] = "{{pack.chance.flags}} flags fell, against {{pack.chance.expected}} expected by chance."
    assert validate(d, pack)["ok"], validate(d, pack)["errors"]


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


@pytest.mark.parametrize("text", ["one of the largest moves", "the second half of the session",
                                  "a half-day session", "Magnificent Seven stocks", "after the G7 met"])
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
    d["headline"] = "A historic shock: {{pack.chance.flags}} flags."
    v = validate(d, quiet_pack)
    assert v["ok"] and [w["rule"] for w in v["warnings"]] == ["quiet_day"] and "historic" in v["warnings"][0]["detail"]
    d["headline"] = "A calm day: {{pack.chance.flags}} flags."
    assert validate(d, quiet_pack)["warnings"] == []
    b = _draft(pack)
    b["headline"] = "A historic shock: {{pack.chance.flags}} flags."
    assert "quiet_day" not in {w["rule"] for w in validate(b, pack)["warnings"]}


def test_record_words_warn_unless_the_lead_is_the_most_extreme_on_record(pack):
    d = _draft(pack)
    for i, c in enumerate(pack["cards"]):
        d["cards"][i]["title"] = "{{card:%s.display}}: a record move" % c["id"]
    v = validate(d, pack)
    warned = {w["where"].split(".")[1] for w in v["warnings"] if w["rule"] == "record"}
    assert warned == {c["id"] for c in pack["cards"] if c["lead"]["n_as_extreme"] != 0}
    assert v["ok"]   # a warning never withholds the brief


def test_warnings_never_block_and_errors_always_do(pack):
    d = _draft(pack)
    d["sources"].append({"url": "https://example.com/b", "title": "B", "publisher": "Example"})
    v = validate(d, pack)
    assert v["ok"] and "uncited_source" in {w["rule"] for w in v["warnings"]}
    d["summary"] = "SPY fell 2.1% on the day."
    v = validate(d, pack)
    assert not v["ok"] and v["errors"]
