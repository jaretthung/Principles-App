"""Every surprise fact in every fixture is a quantity (the planner, 2026-12-05, P2b'): a stated size is finite, and a
surprise printed as 0.0 never carries a non-zero size or an above/below direction. Float residue of the stand-in's
mean once gave "surprise 0.0, typical 0.0, size 4.0" and "below the stand-in" on a repeated print."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = sorted((ROOT / "web" / "fixtures").glob("*.json")) + sorted((ROOT / "analyst" / "fixtures").glob("*.json"))
SIGNED = ("above", "below")


def _facts(x, path: str = ""):
    """(path, the object) for every object holding a surprise: a surprises item, a page-history row, an explainer's
    expectations (with its explainer, whose `direction` sits beside them)."""
    if isinstance(x, dict):
        if "surprise" in x and not isinstance(x["surprise"], dict | list):
            yield path, x, None
        exp = x.get("expectations")
        if isinstance(exp, dict) and "surprise" in exp:
            yield f"{path}/expectations", exp, x
        for k, v in x.items():
            if k != "expectations":
                yield from _facts(v, f"{path}/{k}")
            elif isinstance(v, dict):
                yield from (f for f in _facts(v, f"{path}/{k}") if f[1] is not v)
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from _facts(v, f"{path}/{i}")


def _bad(fact: dict, parent: dict | None) -> str | None:
    s, size = fact.get("surprise"), fact.get("size")
    if size is not None and not (isinstance(size, int | float) and math.isfinite(size)):
        return f"size {size!r} is not a finite number"
    if not isinstance(s, int | float) or s != 0:
        return None
    if size not in (None, 0):
        return f"surprise 0.0 with size {size}"
    d = fact.get("direction")
    if isinstance(d, str) and any(w in d for w in SIGNED):
        return f"surprise 0.0 with direction {d!r}"
    word = ((parent or {}).get("direction") or {}).get("word") if isinstance((parent or {}).get("direction"), dict) \
        else None
    if word in SIGNED:
        return f"surprise 0.0 with an explainer reading {word!r}"
    return None


def test_the_fixtures_hold_surprise_facts():
    assert sum(1 for f in FIXTURES for _ in _facts(json.loads(f.read_text()))) > 100


@pytest.mark.parametrize("path", FIXTURES, ids=lambda p: f"{p.parent.parent.name}/{p.name}")
def test_every_surprise_fact_is_a_quantity(path):
    bad = [f"{where}: {why}" for where, fact, parent in _facts(json.loads(path.read_text()))
           if (why := _bad(fact, parent)) is not None]
    assert not bad, "\n".join(bad[:20])


def test_the_guard_catches_the_residue_defect():
    assert _bad({"surprise": 0.0, "typical": 0.0, "size": 4.0}, None) == "surprise 0.0 with size 4.0"
    assert _bad({"surprise": 0.0, "size": 0.0, "direction": "below the stand-in"}, None) == (
        "surprise 0.0 with direction 'below the stand-in'")
    assert _bad({"surprise": 0.0, "size": None}, {"direction": {"word": "above"}}) == (
        "surprise 0.0 with an explainer reading 'above'")
    assert _bad({"surprise": 0.1, "size": float("inf")}, None) == "size inf is not a finite number"
    assert _bad({"surprise": 0.0, "size": 0.0, "direction": "at the stand-in"}, {"direction": {"word": "inline"}}) is None
