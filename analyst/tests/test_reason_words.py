"""The reasons a reader meets, held to one small file for the page's test (analyst/fixtures/reason-words.json).

A held-back name's row carries a stored sentence and its key, and a morning edition written by code carries a reason;
the page says both in its own words. Changed here alone, a sentence would leave the page's words for it wrong with
every test green, so each whole sentence is listed below by hand: a change turns this red, and whoever makes it reads
the page's words for that key (web/components/DataQuality.tsx) before listing the new one."""

import ast
import inspect
import json
import re
from pathlib import Path

import pytest

from mca import dividend, jobs, reason_words, refetch
from mca.morning import contract
from mca.stats import quality

FILE = Path(__file__).parents[1] / "fixtures" / "reason-words.json"

# Every whole sentence the code writes into a data_quality row, by key. PCT, CLASS, DATE and N stand for what varies.
SENTENCES = {
    "suspect_move_size": ["move beyond PCT for a CLASS"],
    "suspect_split_ratio": ["price ratio matches a common split"],
    "suspect_stale_volume": ["stale price with zero volume"],
    "no_close": ["no close today from the provider (not in EODHD's bulk file; the per-symbol call had none either)"],
    "refetch_failed": ["history not re-fetched after a split or dividend; adjusted closes are on the old basis"],
    "held_back_by_saving_run": ["held back by the run that saved the day"],
    "payout_not_applied": [
        "payout not applied: no amount listed; held since DATE, night N",
        "payout not applied: date dispute; held since DATE, night N",
        "payout not applied: amount dispute; held since DATE, night N",
        "payout not applied: factor not flat near ex; held since DATE, night N",
        "payout not applied: extreme ex-date return; held since DATE, night N",
        "payout not applied: factor at R not explained; held since DATE, night N",
        "payout not applied: not read; held since DATE, night N",
        "payout not applied: planned rows check; held since DATE, night N",
        "payout not applied: split step not as listed; held since DATE, night N",
        "payout not applied: split not shown in the closes; held since DATE, night N",
        "payout not applied: waiting, no close on the ex-date; since DATE, night N",
        "payout not applied: waiting, no close on the session before the ex-date; since DATE, night N",
        "payout not applied: waiting, history not re-fetched; since DATE, night N",
    ],
    "payout_not_confirmed": ["payout not confirmed: list only; held since DATE, night N"],
    "close_not_confirmed": ["close not confirmed: price correction over the bound"],
}
# Refusals of mca dividend, the command by hand, that the nightly run turns into something else or never reaches.
BY_HAND_ONLY = {dividend.NO_SCALE, dividend.WITHIN, dividend.SPLIT_NEAR, dividend.BAD_REF, dividend.NO_CLOSE}
VARIES = {"PCT": r"\d+%", "CLASS": "[a-z_]+", "DATE": r"\d{4}-\d{2}-\d{2}", "N": r"\d+"}


def _rx(template: str) -> re.Pattern:
    return re.compile(re.sub(r"\b(PCT|CLASS|DATE|N)\b", lambda m: VARIES[m[1]], re.escape(template)))


def _rows() -> dict[str, dict]:
    return {r["key"]: r for r in reason_words.build()["held_back"]}


def test_the_file_is_current():
    fresh = json.loads(json.dumps(reason_words.build(), ensure_ascii=False))
    assert json.loads(FILE.read_text()) == fresh, (
        "reason-words.json is stale: from analyst/, python -c \"from mca import reason_words; reason_words.write()\", "
        "then read the page's words for what changed")


def test_the_file_has_every_key_with_its_phrase_and_every_morning_reason():
    rows = reason_words.build()["held_back"]
    assert [r["key"] for r in rows] == [k for _, k in quality.REASON_PHRASES]
    for r, (rx, _) in zip(rows, quality.REASON_PHRASES, strict=True):
        assert ("phrase" in r) != ("pattern" in r)
        assert rx.pattern == (re.escape(r["phrase"]) if "phrase" in r else r["pattern"])
    assert [r["key"] for r in rows if r["screen"]] == ["suspect_move_size", "suspect_split_ratio",
                                                       "suspect_stale_volume"]
    assert reason_words.build()["other"] == quality.reason_keys("something new")[0]
    assert reason_words.build()["morning"] == [{"reason": k, "text": v} for k, v in contract.REASONS.items()]


def test_the_sentences_are_the_ones_listed_here_whole():
    rows = _rows()
    in_file = {s for r in rows.values() for s in r["sentences"]}
    assert {*reason_words._screen(), *reason_words._sentences()} == in_file     # one with no known phrase is not lost
    assert inspect.getsource(quality.suspect_moves).count("reasons.append(") == sum(r["screen"] for r in rows.values())
    assert list(SENTENCES) == list(rows)
    for key, templates in SENTENCES.items():
        said = rows[key]["sentences"]
        for s in said:
            assert [t for t in templates if _rx(t).fullmatch(s)], f"not listed: {s}"
        for t in templates:
            assert [s for s in said if _rx(t).fullmatch(s)], f"no longer written: {t}"


def test_every_sentence_begins_with_its_phrase_and_gives_that_one_key():
    # The page's rule (the reviewer, 2026-12-25): its own words only for a row with one key whose sentence begins
    # with that key's phrase. A known beginning with an unknown addition is caught by the list above, not here.
    for key, r in _rows().items():
        rx = next(p for p, k in quality.REASON_PHRASES if k == key)
        for s in r["sentences"]:
            assert rx.match(s), s
            assert quality.reason_keys(s) == [key], s


# ------------------------------------------------------------- no way to hold a name that the list does not know
def _constant(node: ast.expr) -> bool:
    name = node.attr if isinstance(node, ast.Attribute) else node.id if isinstance(node, ast.Name) else ""
    return bool(name) and name == name.upper()


def _given(module) -> list[ast.expr]:
    """The expression each place in `module` gives as a hold's kind, a wait's why or a held-back name's reason."""
    out = []
    for n in ast.walk(ast.parse(inspect.getsource(module))):
        if isinstance(n, ast.Call):
            f = n.func.attr if isinstance(n.func, ast.Attribute) else getattr(n.func, "id", "")
            first = ast.unparse(n.args[0]).split(".")[-1] if n.args else ""
            if f == "refused":
                out.append(n.args[0])
            elif f == "Plan" and first == "REFUSED" or f == "Outcome" and first in ("HELD", "PENDING"):
                out.append(n.args[1])
            elif f in ("hold", "wait") and len(n.args) >= 3:
                out.append(n.args[2])
            elif f == "setdefault" and ast.unparse(n.func.value) == "held_back":
                out.append(n.args[1])
        elif isinstance(n, ast.Assign) and ast.unparse(n.targets[0]).startswith("held_back["):
            out.append(n.value)
    return out


# What is given by name, not by a constant: each carries a kind or a why that one of the constants gave it.
PASSED_ON = {
    dividend: {"kind", "None"},
    refetch: {"o.kind", "p.kind", "why", "was[1]", "e.get('kind')", "reason(e['kind'], e['since'], e['nights'])",
              "waiting_reason(e['why'], e['since'], e['nights'])"},
    jobs: {"o.kind"},
}


@pytest.mark.parametrize("module", [dividend, refetch, jobs], ids=lambda m: m.__name__)
def test_every_place_that_holds_a_name_gives_a_listed_reason(module):
    given = _given(module)
    assert given
    names = {**vars(module), "refetch": refetch, "dividend": dividend}
    said = {s for r in _rows().values() for s in r["sentences"]}
    for node in given:
        if _constant(node):
            kind = eval(ast.unparse(node), names)  # noqa: S307 - a constant's name in our own source
            whole = {kind, refetch.reason(kind, reason_words.SINCE, reason_words.NIGHT),
                     refetch.waiting_reason(kind, reason_words.SINCE, reason_words.NIGHT)}
            assert kind in BY_HAND_ONLY or whole & said, f"{module.__name__} holds a name for {kind!r}: list it"
        else:
            assert ast.unparse(node) in PASSED_ON[module], f"a new way to hold a name: {ast.unparse(node)}"


def test_no_other_module_gives_a_held_back_reason():
    src = Path(reason_words.__file__).parent
    assert {f.name for f in src.rglob("*.py") if "held_back[t] = " in f.read_text()} == {"jobs.py", "refetch.py"}
