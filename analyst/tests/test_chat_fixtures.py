"""The owner's chat, analyst side: mca.chat_fixtures' four web fixtures are current, the dearest chat request fits
the call ceiling, and nothing on the nightly path reads the chat constants or morning/numbers.py yet. Chat spend in
the nightly and morning guards (both stores' total_month_spend) is tested with that code, in the P2 unit.
The database side is test_migration_1700.py."""

import ast
import json
from pathlib import Path

import pytest

from mca import chat_fixtures as cf
from mca.brief import cost

REGEN = "PYTHONPATH=analyst/src python -m mca.chat_fixtures"


def test_the_chat_fixtures_are_current(tmp_path):
    paths = {name: tmp_path / getattr(cf, name).name for name in cf.OUTPUTS}
    # Every path the module holds into web/fixtures is one it writes, so the redirect above covers them all.
    into = [n for n, v in vars(cf).items() if isinstance(v, Path) and v.parent.resolve() == cf.FIXTURES.resolve()]
    assert sorted(into) == sorted(cf.OUTPUTS)
    written = cf.write(paths)
    assert sorted(written) == sorted(paths.values())
    for name, p in paths.items():
        committed = getattr(cf, name)
        assert committed.exists(), f"{committed.name} is missing: run {REGEN}"
        assert committed.read_text() == p.read_text(), f"{committed.name} is stale: run {REGEN}"


def test_the_span_rule_s_python_mirror_reads_words_not_meaning():
    cases = {c["name"]: c for c in cf.span_vectors()["cases"]}
    assert cases["words, not meaning (the README's limit)"]["remember_ok"]          # a negation is not caught
    assert not cases["starts mid-word"]["span_ok"] and not cases["ends mid-word"]["span_ok"]
    second = cases["second occurrence on a boundary"]
    assert second["span_ok"]                                 # found on the loop's second pass: the first is mid-word
    assert 0 < second["norm_message"].find(second["norm_span"]) < second["norm_message"].rfind(second["norm_span"])
    assert cases["a letter with an accent is a letter"]["span_ok"] is False
    # The mirror follows the vectors (ICU's letter or decimal digit), not str.isalnum.
    for ch in "½²Ⅻ":
        assert ch.isalnum() and not cf._word(ch)
    assert all(cases[n]["span_ok"] for n in ("a fraction is not a letter or digit", "a superscript is not a digit",
                                             "a roman numeral is not a letter"))
    assert cases["too short to remember"]["span_ok"] and not cases["too short to remember"]["remember_ok"]
    assert cf.norm("“a” b") == '"a" b'                                     # no-break space is kept


def test_the_dearest_chat_request_fits_the_call_ceiling():
    high = cost.chat_request_high(cost.CHAT_MAX_INPUT_TOKENS)
    assert high == pytest.approx(150_000 * 1.25 * 2.0 / 1e6 + 8000 * 10.0 / 1e6) == pytest.approx(0.455)
    assert high <= cost.CHAT_CALL_MAX_USD
    assert cost.chat_request_high(cost.CHAT_MAX_INPUT_TOKENS + 20_000) > cost.CHAT_CALL_MAX_USD   # the cap binds
    assert cost.CHAT_MODEL in cost.PRICES
    assert cost.CHAT_MONTH_USD < cost.MONTHLY_GUARD_USD and cost.CHAT_DAY_USD < cost.CHAT_MONTH_USD
    assert json.loads(cf.PRICES_OUT.read_text())["chat"]["request_high_at_max_input_usd"] == pytest.approx(high)


# brief/cost.py's chat names and morning/numbers.py came in with the chat migration, ahead of the code that will
# use them on the nightly path (the P2 unit). Until then mca.chat_fixtures is their only reader under src.
CHAT_COST_NAMES = frozenset({
    "CHAT_MODEL", "CHAT_MAX_TOKENS", "CHAT_MAX_INPUT_TOKENS", "CHAT_MAX_ROUNDS", "CHAT_CALL_MAX_USD",
    "CHAT_DAY_USD", "CHAT_MONTH_USD", "CHAT_QUIZ_BUSY_SECONDS", "CHAT_ADVISORY_KEY", "chat_request_high",
})
SRC = Path(cf.__file__).resolve().parents[1]                 # analyst/src
MORNING_NUMBERS = ("mca", "morning", "numbers")


def _module_parts(path: Path) -> tuple[str, ...]:
    parts = path.relative_to(SRC).with_suffix("").parts
    return parts[:-1] if parts[-1] == "__init__" else parts


def _readers() -> tuple[set[str], set[str]]:
    """The files under src that use a chat name of cost.py, and those that import mca.morning.numbers."""
    cost_readers, numbers_readers = set(), set()
    for path in sorted(SRC.rglob("*.py")):
        rel = path.relative_to(SRC).as_posix()
        mod = _module_parts(path)
        package = mod if path.name == "__init__.py" else mod[:-1]
        for node in ast.walk(ast.parse(path.read_text(), filename=rel)):
            names = []
            if isinstance(node, ast.Name):
                names = [node.id]
            elif isinstance(node, ast.Attribute):
                names = [node.attr]
                base = node.value                       # morning.numbers, mca.morning.numbers
                if node.attr == "numbers" and (isinstance(base, ast.Name) and base.id == "morning"
                                               or isinstance(base, ast.Attribute) and base.attr == "morning"):
                    numbers_readers.add(rel)
            elif isinstance(node, ast.Import):
                names = [a.name for a in node.names]
                if any(tuple(a.name.split("."))[:3] == MORNING_NUMBERS for a in node.names):
                    numbers_readers.add(rel)
            elif isinstance(node, ast.ImportFrom):
                names = [a.name for a in node.names]
                base = package[:len(package) - node.level + 1] if node.level else ()
                full = base + tuple(node.module.split(".") if node.module else ())
                if full[:3] == MORNING_NUMBERS or any(full + (a.name,) == MORNING_NUMBERS for a in node.names):
                    numbers_readers.add(rel)
            if CHAT_COST_NAMES.intersection(names):
                cost_readers.add(rel)
    return cost_readers, numbers_readers


def test_the_nightly_reads_none_of_the_chat_names_or_morning_numbers():
    # The list above is every chat name cost.py has, so a new one cannot slip past it.
    assert {n for n in vars(cost) if n.startswith("CHAT_")} | {"chat_request_high"} == CHAT_COST_NAMES
    cost_readers, numbers_readers = _readers()
    assert cost_readers - {"mca/brief/cost.py"} == {"mca/chat_fixtures.py"}
    assert numbers_readers == {"mca/chat_fixtures.py"}
