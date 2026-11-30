"""The Daily close workflow's gate (src/mca/gate.py), and that daily.yml uses it (V5)."""

import io
import re
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from mca import gate

DAILY = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "daily.yml"
E22, E23, E00 = gate.ENTRIES


@pytest.mark.parametrize("now,entry,go", [
    (datetime(2026, 7, 6, 22, 15, tzinfo=UTC), E22, True),     # 18:15 EDT
    (datetime(2026, 12, 7, 22, 15, tzinfo=UTC), E22, False),   # 17:15 EST: gated out
    (datetime(2026, 12, 7, 23, 15, tzinfo=UTC), E23, True),    # 18:15 EST
    (datetime(2026, 7, 7, 2, 0, tzinfo=UTC), E23, False),      # 22:00 EDT: an earlier entry stops at 22:00
    (datetime(2026, 12, 8, 0, 15, tzinfo=UTC), E00, True),     # 19:15 EST, still Monday in New York
    (datetime(2026, 7, 7, 1, 59, tzinfo=UTC), E00, True),      # 21:59 EDT
    (datetime(2026, 7, 7, 2, 0, tzinfo=UTC), E00, True),       # 22:00 EDT: the last entry is never gated out late
    (datetime(2026, 12, 8, 3, 5, tzinfo=UTC), E00, True),      # 22:05 EST
])
def test_a_scheduled_run_goes_in_its_window(now, entry, go):
    d = gate.decide(now, "schedule", entry)
    assert d.go is go, d.message
    assert d.final is (entry == E00)
    assert d.watch_args == []
    if go:
        assert d.args == ["run", "--reports", "reports", "--skip-if-saved", *(["--final"] if entry == E00 else [])]
    else:
        assert d.args == [] and "a later schedule entry covers today" in d.message


@pytest.mark.parametrize("midnight", [datetime(2026, 12, 8, 5, 0, tzinfo=UTC),    # 00:00 EST, Tuesday
                                      datetime(2026, 7, 7, 4, 0, tzinfo=UTC)])    # 00:00 EDT, Tuesday
def test_the_last_entry_runs_to_midnight_new_york_then_hands_the_day_to_the_watchdog(midnight):
    """Minute by minute across midnight in New York, in winter and in summer."""
    for m in range(-30, 31):
        now = midnight + timedelta(minutes=m)
        d = gate.decide(now, "schedule", E00)
        if m < 0:      # 23:30 to 23:59: still the scored day, so it runs as the final entry
            assert d.go and d.final and "--final" in d.args and d.watch_args == [], (now, d.message)
        else:          # 00:00 onwards: never "another entry covers today"; the watchdog judges yesterday
            assert not d.go and d.args == [] and d.watch_args == ["--late-final"], (now, d.message)
            assert "after midnight" in d.message and "covers today" not in d.message
    # The earlier entries keep their 18:00 to 21:59 window at any start time, and never pass --late-final.
    for m in range(-30, 31):
        assert gate.decide(midnight + timedelta(minutes=m), "schedule", E23).watch_args == []


@pytest.mark.parametrize("day", [datetime(2026, 12, 8, tzinfo=UTC), datetime(2026, 7, 7, tzinfo=UTC)])
def test_the_final_entry_is_late_at_every_new_york_hour_before_18(day):
    """F5. GitHub can start the final entry many hours late. Any New York hour from 00 to 17 is after
    midnight of the scored day (not only 00 to 05), so it never runs as the final entry and hands the day to
    the watchdog; 18 to 23 is still the scored evening."""
    for h in range(24):
        for minute in (0, 59):
            ny = day.astimezone(gate.NEW_YORK).replace(hour=h, minute=minute)
            d = gate.decide(ny, "schedule", E00)
            if h < gate.FIRST_HOUR:
                assert not d.go and d.args == [] and d.watch_args == ["--late-final"], (ny, d.message)
                assert "after midnight" in d.message
            else:
                assert d.go and "--final" in d.args and d.watch_args == [], (ny, d.message)


def test_a_run_by_hand_always_goes_and_is_final():
    noon = datetime(2026, 12, 7, 17, 0, tzinfo=UTC)
    assert gate.decide(noon, "workflow_dispatch").args == ["run", "--reports", "reports", "--final"]
    d = gate.decide(noon, "workflow_dispatch", run_date=" 2026-11-24 ")
    assert d.go and d.args == ["run", "--reports", "reports", "--date", "2026-11-24", "--final"]


@pytest.mark.parametrize("bad", ["2026-11-31", "11/24/2026", "2026-11-24; rm -rf /", "$(id)"])
def test_a_date_by_hand_must_be_a_calendar_date(bad):
    with pytest.raises(ValueError):
        gate.decide(datetime(2026, 12, 7, tzinfo=UTC), "workflow_dispatch", run_date=bad)


def test_the_saturday_entry_does_no_work_and_leaves_it_to_the_watchdog():
    d = gate.decide(datetime(2026, 11, 28, 12, 15, tzinfo=UTC), "schedule", gate.WATCH_ENTRY)
    assert not d.go and d.args == [] and d.watch_args == [] and "watchdog" in d.message
    assert "covers today" not in d.message


def test_other_events_do_not_run():
    assert not gate.decide(datetime(2026, 7, 6, 22, 15, tzinfo=UTC), "push").go


def test_main_writes_the_step_outputs(tmp_path):
    out = tmp_path / "out"
    env = {"GITHUB_EVENT_NAME": "schedule", "SCHEDULE": E00, "RUN_DATE": "", "GITHUB_OUTPUT": str(out)}
    gate.main(env, datetime(2026, 12, 8, 0, 15, tzinfo=UTC), io.StringIO())
    assert out.read_text() == ("go=true\nargs=run --reports reports --skip-if-saved --final\nwatch_args=\n"
                               "day=2026-12-07\n")   # 19:15 EST on the 7th
    out.unlink()
    env["GITHUB_EVENT_NAME"] = "schedule"
    gate.main(env, datetime(2026, 12, 8, 5, 1, tzinfo=UTC), io.StringIO())    # 00:01 EST
    assert out.read_text() == "go=false\nargs=\nwatch_args=--late-final\nday=\n"


def test_it_runs_with_the_standard_library_alone(tmp_path):
    """The workflow runs it with python3 -I before installing anything."""
    src = Path(gate.__file__)
    r = subprocess.run([sys.executable, "-I", str(src)], capture_output=True, text=True, check=True,
                       env={"GITHUB_EVENT_NAME": "push"})
    assert "go=false" in r.stdout


def test_daily_yml_uses_the_gate_and_its_entries():
    text = DAILY.read_text()
    crons = re.findall(r'-\s*cron:\s*"([^"]+)"', text)
    assert tuple(crons) == (*gate.ENTRIES, gate.WATCH_ENTRY)
    assert "python3 -I src/mca/gate.py" in text
    assert "SCHEDULE: ${{ github.event.schedule }}" in text and "RUN_DATE: ${{ inputs.date }}" in text
    # The install steps run on every run; the work and its artifact wait for the gate, and take the gate's
    # arguments, nothing typed; the watchdog is the last step and runs always.
    after = text.split("python3 -I src/mca/gate.py", 1)[1]
    steps = re.split(r"\n      - ", after)[1:]
    assert [("go == 'true'" in st, "always()" in st) for st in steps] == [
        (False, False), (False, False), (True, False), (True, False), (True, False), (True, False), (True, True),
        (False, True)]
    # the writer: only when the switch is on, and only that step sees the key
    assert "vars.MCA_WRITER == 'on'" in steps[3] and "--nightly" in steps[3]
    # it runs when the save step failed too (the last entry's incomplete day still gets its brief by code)
    assert "!cancelled()" in steps[3]
    # past-case research: after the brief, only when its own switch is on, and only then with the key
    assert "vars.MCA_CASES == 'on'" in steps[4] and "mca cases \"$DAY\" --nightly" in steps[4]
    assert "vars.MCA_CASES == 'on' && secrets.ANTHROPIC_API_KEY" in steps[4] and "!cancelled()" in steps[4]
    assert [i for i, st in enumerate(steps) if "ANTHROPIC_API_KEY" in st] == [3, 4]
    assert "secrets.ANTHROPIC_API_KEY" not in text.split("Write the brief", 1)[0]
    # scoring the owner's views and principles: after the brief, also when the save failed, no model key
    assert "run: .venv/bin/mca learn" in steps[5] and "!cancelled()" in steps[5]
    assert "run: .venv/bin/mca $MCA_ARGS" in steps[2] and "MCA_ARGS: ${{ steps.gate.outputs.args }}" in steps[2]
    assert "run: .venv/bin/mca watchdog $WATCH_ARGS" in steps[-1]
    assert "WATCH_ARGS: ${{ steps.gate.outputs.watch_args }}" in steps[-1]
    assert "TZ=America/New_York" not in text   # the old shell gate is gone
