"""A brief code writes holds facts only, no cause and no citation (the planner, 2026-12-03): the page shows a
code-written brief's headline, summary and watch_next whole and hides a model's cause text, so that is checked here
over every sample pack (the five fixture days, the frozen day with no `display`, and a day with no cards) and every
fallback reason. The one sentence with a connective is the fixed one that says why code wrote the brief."""

import json
import pickle
import re
from pathlib import Path

import pytest

from mca.brief import nightly, writer
from mca.brief.render import pack_hash, render

ROOT = Path(__file__).resolve().parents[2]
# Words that would tie a move to a cause, and the forms a citation takes.
CAUSAL = re.compile(r"\b(because|after|due to|as a result|on the back of|driven by|amid|following|since|thanks to|"
                    r"owing to|led by|sparked|triggered|caused|so|why|on news|behind|tied to|linked to|"
                    r"reflects?|reflected|reflecting)\b", re.IGNORECASE)
CITE = re.compile(r"\[\d+\]|\{\{source")
FIXED = re.compile(r"This brief was written by code because (?:"
                   + "|".join(re.escape(v) for v in nightly.REASONS.values()) + r")\.")


@pytest.fixture(scope="module")
def packs(sample_packs_pickle):
    from mca.brief.sample_explainers import no_cards_pack

    _plants, sample = pickle.loads(sample_packs_pickle)
    stripped = json.loads((ROOT / "web" / "fixtures" / "briefs-no-display.json").read_text())["briefs"][0]["data_pack"]
    return [p for _d, p in sample] + [stripped, no_cards_pack()]


def _text(segs) -> str:
    return "".join(s.get("text", "") for s in segs) if isinstance(segs, list) else str(segs or "")


def test_a_brief_code_writes_holds_facts_only(packs):
    drafts = [(p, nightly.fallback_draft(p, r)) for p in packs for r in nightly.REASONS]
    drafts += [(p, writer.template_draft(p)) for p in packs if not p.get("cards")]
    assert any(not p.get("cards") for p, _d in drafts) and any("display" not in p for p, _d in drafts)
    fixed = 0
    for pack, d in drafts:
        r = render(d, pack, pack_hash=pack_hash(pack)).to_dict()
        assert r["written_by"] == "code" and r["problems"] == [], r["problems"]
        for f in ("headline", "summary", "watch_next"):
            segs = r[f] if isinstance(r[f], list) else []
            assert not any(s.get("format") == "source" for s in segs), (f, segs)
            text = _text(r[f])
            assert not CITE.search(text), (f, text)
            rest, n = FIXED.subn("", text)
            fixed += n
            # The fixed sentence, once, in the summary of a brief code wrote for a day with cards; nowhere else.
            assert n == (1 if f == "summary" and pack.get("cards") and d.get("fallback_reason") else 0), (f, text)
            assert not CAUSAL.search(rest), (f, text)
    assert fixed == sum(1 for p, d in drafts if p.get("cards") and d.get("fallback_reason"))
