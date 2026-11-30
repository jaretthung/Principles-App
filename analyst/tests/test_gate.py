"""The Daily close workflow's gate (src/mca/gate.py), and that daily.yml uses it (V5)."""

import io
import re
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest

from mca import gate

DAILY = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "daily.yml"
E22, E23, E00 = gate.ENTRIES


@pytest.mark.parametrize("now,entry,go", [
    (datetime(2026, 7, 6, 22, 15, tzinfo=UTC), E22, True),     # 18:15 EDT
    (datetime(2026, 12, 7, 22, 15, tzinfo=UTC), E22, False),   # 17:15 EST: gated out
    (datetime(2026, 12, 7, 23, 15, tzinfo=UTC), E23, True),    # 18:15 EST
    (datetime(2026, 12, 8, 0, 15, tzinfo=UTC), E00, True),     # 19:15 EST, still Monday in New York
    (datetime(2026, 7, 7, 1, 59, tzinfo=UTC), E00, True),      # 21:59 EDT: a late start still runs
    (datetime(2026, 7, 7, 2, 0, tzinfo=UTC), E00, False),      # 22:00 EDT: too late, the closes are old news
    (datetime(2026, 12, 8, 3, 5, tzinfo=UTC), E00, False),     # 22:05 EST
])
def test_a_scheduled_run_goes_only_between_6_and_10_pm_new_york(now, entry, go):
    d = gate.decide(now, "schedule", entry)
    assert d.go is go, d.message
    assert d.final is (entry == E00)
    if go:
        assert d.args == ["run", "--reports", "reports", "--skip-if-saved", *(["--final"] if entry == E00 else [])]
    else:
        assert d.args == [] and "another schedule entry covers today" in d.message


def test_a_run_by_hand_always_goes_and_is_final():
    noon = datetime(2026, 12, 7, 17, 0, tzinfo=UTC)
    assert gate.decide(noon, "workflow_dispatch").args == ["run", "--reports", "reports", "--final"]
    d = gate.decide(noon, "workflow_dispatch", run_date=" 2026-11-24 ")
    assert d.go and d.args == ["run", "--reports", "reports", "--date", "2026-11-24", "--final"]


@pytest.mark.parametrize("bad", ["2026-11-31", "11/24/2026", "2026-11-24; rm -rf /", "$(id)"])
def test_a_date_by_hand_must_be_a_calendar_date(bad):
    with pytest.raises(ValueError):
        gate.decide(datetime(2026, 12, 7, tzinfo=UTC), "workflow_dispatch", run_date=bad)


def test_other_events_do_not_run():
    assert not gate.decide(datetime(2026, 7, 6, 22, 15, tzinfo=UTC), "push").go


def test_main_writes_the_step_outputs(tmp_path):
    out = tmp_path / "out"
    env = {"GITHUB_EVENT_NAME": "schedule", "SCHEDULE": E00, "RUN_DATE": "", "GITHUB_OUTPUT": str(out)}
    gate.main(env, datetime(2026, 12, 8, 0, 15, tzinfo=UTC), io.StringIO())
    assert out.read_text() == "go=true\nargs=run --reports reports --skip-if-saved --final\n"


def test_it_runs_with_the_standard_library_alone(tmp_path):
    """The workflow runs it with python3 -I before installing anything."""
    src = Path(gate.__file__)
    r = subprocess.run([sys.executable, "-I", str(src)], capture_output=True, text=True, check=True,
                       env={"GITHUB_EVENT_NAME": "push"})
    assert "go=false" in r.stdout


def test_daily_yml_uses_the_gate_and_its_entries():
    text = DAILY.read_text()
    crons = re.findall(r'-\s*cron:\s*"([^"]+)"', text)
    assert tuple(crons) == gate.ENTRIES
    assert "python3 -I src/mca/gate.py" in text
    assert "SCHEDULE: ${{ github.event.schedule }}" in text and "RUN_DATE: ${{ inputs.date }}" in text
    # Every step after the gate waits for it, and the run step takes the gate's arguments, nothing typed.
    after = text.split("python3 -I src/mca/gate.py", 1)[1]
    steps = re.split(r"\n      - ", after)[1:]
    assert steps and all("steps.gate.outputs.go == 'true'" in st for st in steps)
    assert "run: .venv/bin/mca $MCA_ARGS" in after and "MCA_ARGS: ${{ steps.gate.outputs.args }}" in after
    assert "TZ=America/New_York" not in text   # the old shell gate is gone
