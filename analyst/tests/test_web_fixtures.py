"""web/fixtures/briefs.json is derived from the analyst by web/scripts/make_fixtures.py.

Where web/ exists (the reading view's branch, and main once it merges), rebuild
it and compare: structure and text exactly, floats within 1e-9 (computed floats
can differ in the last digit across runners). Elsewhere the test skips.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

from test_brief import same_up_to_float_noise

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "web" / "scripts" / "make_fixtures.py"
FIXTURE = ROOT / "web" / "fixtures" / "briefs.json"


@pytest.mark.skipif(not (SCRIPT.exists() and FIXTURE.exists()), reason="no web/ on this branch")
def test_web_fixtures_are_current(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("make_fixtures", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = tmp_path / "briefs.json"
    monkeypatch.setattr(mod, "OUT", out)
    mod.main()
    diffs = same_up_to_float_noise(json.loads(FIXTURE.read_text()), json.loads(out.read_text()))
    assert not diffs, f"web/fixtures/briefs.json is stale; run web/scripts/make_fixtures.py: {diffs[:10]}"
