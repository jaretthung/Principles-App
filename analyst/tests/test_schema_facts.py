"""Unit 4 (the planner, 2026-12-10): the text the model is sent names only facts that exist that day.

The day's schema (schema.draft_schema, its descriptions sent with every write call) and the validator's retry texts
name {{fact:X}} only where facts.available(pack) has X, the one list the validator and the facts text read. Every
other {{fact:...}} in a description is one of the named placeholders below; an unknown one fails, so a real fact name
added to any description later is checked on every shipped pack.
"""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path

import pytest

from mca.brief import facts, schema, writer
from mca.brief.sample import sample_draft
from mca.brief.sample_explainers import no_cards_pack
from mca.brief.validate import validate

REAL_PACK = Path(__file__).resolve().parents[2] / "web" / "fixtures" / "pack-2026-11-24.real.json"
# The examples TEXT_RULES writes in fact form; none is a fact of any day. Anything else in braces must be available.
PLACEHOLDERS = {"<name>", "...", "a", "b", "c"}
FACT = re.compile(r"\{\{fact:([^}]*)\}\}")


def _descriptions(x):
    if isinstance(x, dict):
        for k, v in x.items():
            if k == "description" and isinstance(v, str):
                yield v
            else:
                yield from _descriptions(v)
    elif isinstance(x, list):
        for v in x:
            yield from _descriptions(v)


def _have(pack) -> set[str]:
    return {f.name for f in facts.available(pack)}


def _real():
    return json.loads(REAL_PACK.read_text())


def _without_next(pack):
    p = copy.deepcopy(pack)
    p["events_next"] = []
    return p


def _one_event_undated(pack):
    """The partial case: one listed event has no date, so pack.next cannot be built; the others still can, one each."""
    p = copy.deepcopy(pack)
    del p["events_next"][0]["date"]
    return p


def _packs(sample_packs):
    _, days = sample_packs
    real = _real()
    return [*((f"fixture {str(d)[:10]}", p) for d, p in days), ("no_cards_pack", no_cards_pack()),
            ("pack-2026-11-24.real", real), ("real, events_next emptied", _without_next(real)),
            ("real, one event undated", _one_event_undated(real))]


def _modes(pack):
    yield "plain", schema.draft_schema(pack)
    yield "gist", schema.draft_schema(pack, gist=True)
    if writer.use_explainers(pack, True):
        yield "explainers", schema.draft_schema(pack, explainers=True)


def test_the_day_schema_names_only_facts_the_day_has(sample_packs):
    """THE GUARD: every pack shipped in the repository and two variants of the real one, every mode, every
    description. Before unit 4 this failed on every pack but the real 11-24 one (watch_next named pack.next)."""
    bad, checked = [], 0
    for name, pack in _packs(sample_packs):
        have = _have(pack)
        for mode, s in _modes(pack):
            for d in _descriptions(s):
                for ref in FACT.findall(d):
                    checked += 1
                    if ref not in PLACEHOLDERS and ref not in have:
                        bad.append((name, mode, ref))
    assert checked and not bad, bad


def test_the_variants_are_the_cases_they_claim(sample_packs):
    real = _real()
    assert "pack.next" in _have(real)
    assert not any(n.startswith("pack.next_event.") or n == "pack.next" for n in _have(_without_next(real)))
    partial = _have(_one_event_undated(real))
    assert "pack.next" not in partial and any(n.startswith("pack.next_event.") for n in partial)


def test_watch_next_says_what_each_kind_of_day_allows():
    real = _real()
    keep = schema.draft_schema(real)["properties"]["watch_next"]["description"]
    assert keep == schema.DRAFT_SCHEMA["properties"]["watch_next"]["description"]     # a day with pack.next: unchanged
    none = schema.draft_schema(_without_next(real))["properties"]["watch_next"]["description"]
    assert none.startswith("Leave empty: the data pack lists nothing scheduled next. ")
    assert "{{fact:pack.next" not in none
    partial = _one_event_undated(real)
    text = schema.draft_schema(partial)["properties"]["watch_next"]["description"]
    singles = sorted(n for n in _have(partial) if n.startswith("pack.next_event."))
    assert text.startswith("What is scheduled next: at most one of ")
    assert set(FACT.findall(text)) - PLACEHOLDERS == set(singles) and "{{fact:pack.next}}" not in text


def test_the_exported_schema_still_names_the_grouped_fact():
    """DRAFT_SCHEMA (and analyst/schema/brief-draft.schema.json, the reading view's copy) is the generic shape and is
    never sent; it keeps its text."""
    assert "{{fact:pack.next}}" in schema.DRAFT_SCHEMA["properties"]["watch_next"]["description"]


def test_every_cards_lead_fact_is_available(sample_packs):
    """The validator demands each card's lead fact (lead_name, which falls back to rarity); it must exist."""
    for name, pack in _packs(sample_packs):
        have = _have(pack)
        for c in pack.get("cards") or []:
            lead = facts.lead_name(c, pack)
            assert lead is None or lead in have, (name, c["id"], lead)


def _two_singles_in(field, pack):
    singles = sorted(n for n in _have(pack) if n.startswith("pack.next_event."))[:2]
    assert len(singles) == 2
    d = sample_draft(pack)
    d[field] = f"{{{{fact:{singles[0]}}}}}. {{{{fact:{singles[1]}}}}}."
    return [e for e in validate(d, pack)["errors"] if e["rule"] == "next_split"]


@pytest.mark.parametrize("field", ["watch_next", "summary"])
def test_the_next_split_retry_names_the_grouped_fact_only_when_it_exists(sample_packs, field):
    """next_split checks every text field (the reviewer, d1), so two fields are tried. With pack.next the retry
    asks for it, as before; without it (one event undated) the retry asks for one next-event fact. That drops the
    other events from the brief, as next_split already did: by design, not a bug (the reviewer, d2)."""
    _, days = sample_packs
    pack = copy.deepcopy(days[0][1])
    pack["events_next"] = [{"event_key": "GDP", "name": "GDP", "date": "2026-12-02", "time_et": "08:30"},
                           {"event_key": "JOBLESS_CLAIMS", "name": "jobless claims", "date": "2026-12-02",
                            "time_et": "08:30"},
                           {"event_key": "PCE", "name": "PCE prices", "date": "2026-12-03", "time_et": "10:00"}]
    errs = _two_singles_in(field, pack)
    assert [e["where"] for e in errs] == [field]
    assert errs[0]["detail"].endswith("use {{fact:pack.next}}, which groups the events due at the same time in one "
                                      "clause")
    del pack["events_next"][2]["date"]
    assert "pack.next" not in _have(pack)
    errs = _two_singles_in(field, pack)
    assert [e["where"] for e in errs] == [field]
    assert errs[0]["detail"].endswith("use one next-event fact; the grouped next-events fact does not exist today")
    assert not set(FACT.findall(errs[0]["detail"])) - _have(pack)
