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
    (datetime(2026, 12, 8, 0, 15, tzinfo=UTC), E00, True),     # 19:15 EST, still Monday in New York
    (datetime(2026, 7, 7, 1, 59, tzinfo=UTC), E00, True),      # 21:59 EDT
    (datetime(2026, 7, 7, 2, 0, tzinfo=UTC), E00, True),       # 22:00 EDT: the last entry is never gated out late
    (datetime(2026, 12, 8, 3, 5, tzinfo=UTC), E00, True),      # 22:05 EST
])
def test_a_scheduled_run_goes_in_its_window(now, entry, go):
    d = gate.decide(now, "schedule", entry)
    assert d.go is go, d.message
    assert d.final is (entry == E00)
    assert d.watch_args == [] and not d.catchup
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
        else:          # 00:00 onwards: it catches up yesterday, still as the final entry
            yday = (midnight - timedelta(days=1)).astimezone(gate.NEW_YORK).date().isoformat()
            assert d.go and d.catchup and d.day == yday and d.watch_args == [], (now, d.message)
            assert d.args == ["run", "--reports", "reports", "--date", yday, "--skip-if-saved", "--final"]
            assert "covers today" not in d.message
    # The earlier entries never pass --late-final; started after 21:59 they catch up their day, never final.
    for m in range(-30, 31):
        d = gate.decide(midnight + timedelta(minutes=m), "schedule", E23)
        assert d.watch_args == [] and d.go and d.catchup and "--final" not in d.args


@pytest.mark.parametrize("day", [datetime(2026, 12, 9, tzinfo=UTC), datetime(2026, 7, 8, tzinfo=UTC)])
def test_the_final_entry_is_late_at_every_new_york_hour_before_18(day):
    """F5. GitHub can start the final entry many hours late. Any New York hour from 00 to 17 is after
    midnight of the scored day (not only 00 to 05), so it never runs as the final entry and hands the day to
    the watchdog; 18 to 23 is still the scored evening."""
    for h in range(24):
        for minute in (0, 59):
            ny = day.astimezone(gate.NEW_YORK).replace(hour=h, minute=minute)
            d = gate.decide(ny, "schedule", E00)
            if h < gate.FIRST_HOUR:   # before 18:00 the next day: the due day is caught up, as the final entry
                assert d.go and d.catchup and d.watch_args == [], (ny, d.message)
                assert d.args[3:] == ["--date", (ny.date() - timedelta(days=1)).isoformat(), "--skip-if-saved",
                                      "--final"]
            else:
                assert d.go and "--final" in d.args and d.watch_args == [] and "--date" not in d.args, (ny, d.message)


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
                               "day=2026-12-07\ncatchup=false\n")   # 19:15 EST on the 7th
    out.unlink()
    gate.main(env, datetime(2026, 12, 8, 5, 1, tzinfo=UTC), io.StringIO())    # 00:01 EST: catches up the 7th
    assert out.read_text() == ("go=true\nargs=run --reports reports --date 2026-12-07 --skip-if-saved --final\n"
                               "watch_args=\nday=2026-12-07\ncatchup=true\n")
    out.unlink()
    gate.main(env, datetime(2026, 12, 6, 5, 1, tzinfo=UTC), io.StringIO())    # Sunday 00:01, due Friday: too late
    assert out.read_text() == "go=false\nargs=\nwatch_args=--late-final\nday=\ncatchup=false\n"


def test_it_runs_with_the_standard_library_alone(tmp_path):
    """The workflow runs it with python3 -I before installing anything."""
    src = Path(gate.__file__)
    r = subprocess.run([sys.executable, "-I", str(src)], capture_output=True, text=True, check=True,
                       env={"GITHUB_EVENT_NAME": "push"})
    assert "go=false" in r.stdout


WORKFLOWS = DAILY.parent
TYPES = "    types: [opened, synchronize, reopened, ready_for_review]\n"
NOT_DRAFT = "!github.event.pull_request.draft"


def _block(text: str, start: str, end: str) -> str:
    return text[text.index(start):text.index(end, text.index(start))]


def test_a_draft_pull_requests_commits_run_no_ci():
    """Actions minutes (the planner, 2026-12-05): CI's suite runs on a pull request's commits only while it is not a
    draft, and once more when it is marked ready for review; it has no push trigger (it runs nightly instead)."""
    text = (WORKFLOWS / "ci.yml").read_text()
    on = _block(text, "\non:\n", "\npermissions:\n")
    assert "\n  push:" not in on
    assert _block(on, "\n  pull_request:\n", "    paths:").endswith("\n" + TYPES)
    job = _block(text, "\n  test:\n", "    runs-on:")
    assert job == "\n  test:\n    if: github.event_name != 'pull_request' || " + NOT_DRAFT + "\n"


def test_a_draft_pull_requests_commits_run_no_web_tier_and_ready_runs_the_cheap_tier_with_the_e2e():
    """Web (the planner, 2026-12-05): a draft's commits run nothing; when the planner marks the pull request ready for
    review the cheap tier runs beside the e2e, so the merge push finds a green `web` on that head and runs nothing."""
    text = (WORKFLOWS / "web.yml").read_text()
    pr = _block(text, "\n  pull_request:\n", "\n  schedule:\n")
    assert TYPES in pr
    web = _block(text, "\n  web:\n", "    runs-on:")
    assert web.endswith("    if: github.event_name == 'push' || (github.event_name == 'pull_request' && "
                        + NOT_DRAFT + ")\n")
    assert "ready_for_review" not in web.split("    if:")[1]
    e2e = _block(text, "\n  e2e:\n", "    runs-on:")
    assert "(github.event_name == 'pull_request' && github.event.action == 'ready_for_review')" in e2e
    # A draft that is marked ready is no longer a draft by then: ready_for_review is never gated out by the draft if.
    nightly = _block(text, "\n  nightly:\n", "    runs-on:")
    assert "draft" not in nightly


def test_the_merge_push_stands_only_on_a_check_that_succeeded_never_on_a_skipped_one():
    """The reviewer's guard: a draft's skipped `web` and `e2e` check runs are never read as passes. The merge step reads
    the newest completed check run that was not skipped, and web_merge_tiers.sh `job` passes only a success with a
    step of its own (its table test: test_web_merge_tiers.py)."""
    text = (WORKFLOWS / "web.yml").read_text()
    merge = _block(text, "      - id: merge\n", "      - if: steps.merge.outputs.skip != 'true'")
    assert 'select(.status == "completed" and .conclusion != "skipped")' in merge
    script = (WORKFLOWS.parent / "scripts" / "web_merge_tiers.sh").read_text()
    assert 'if .conclusion == "success" and $ran > 0' in script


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
    # The warning when the analyst code has no green nightly is the first step after the gate, and only warns
    # (test_daily_yml_warns_without_a_green_nightly_and_never_blocks): the steps below are the rest.
    assert steps[0].startswith("name: Warn when the analyst code has no green nightly (never blocks)")
    steps = steps[1:]
    # A catch-up of a day already saved complete does nothing more: no brief, no cases, no scoring.
    noop = "!(steps.gate.outputs.catchup == 'true' && steps.work.outputs.saved_before == 'true')"
    # The save, then the writer directly after it.
    assert "id: work" in steps[2]
    assert "run: .venv/bin/mca $MCA_ARGS" in steps[2] and "MCA_ARGS: ${{ steps.gate.outputs.args }}" in steps[2]
    assert [i for i, st in enumerate(steps) if noop in st] == [3, 4, 5]
    assert [("go == 'true'" in st, "always()" in st) for st in steps] == [
        (False, False), (False, False), (True, False), (True, False), (True, False), (True, False), (True, False),
        (True, False), (True, True), (False, True)]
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
    # The retime of the last 2 sessions' cards (jobs.retime) is the last of the work, after scoring and before
    # the artifact and the watchdog, with its own 5-minute limit (the reviewer, 2026-12-02): slow bar calls
    # never take time from the save, the brief, cases or scoring; its failure never fails the run; it takes the
    # gate's day and gets no model key.
    assert "mca retime --sessions 2 --today \"$DAY\"" in steps[6] and "continue-on-error: true" in steps[6]
    assert "timeout-minutes: 5" in steps[6] and "DAY: ${{ steps.gate.outputs.day }}" in steps[6]
    assert "!cancelled()" in steps[6]
    # The boards (boards.run): after the retime, last of the work, with the same isolation and no model key.
    assert "mca boards --today \"$DAY\"" in steps[7] and "continue-on-error: true" in steps[7]
    assert "timeout-minutes: 5" in steps[7] and "!cancelled()" in steps[7]
    assert "DAY: ${{ steps.gate.outputs.day }}" in steps[7]
    assert "actions/upload-artifact" in steps[8]
    assert "run: .venv/bin/mca watchdog $WATCH_ARGS" in steps[-1]
    assert "WATCH_ARGS: ${{ steps.gate.outputs.watch_args }}" in steps[-1]
    assert "TZ=America/New_York" not in text   # the old shell gate is gone


# ---- catch-up (the planner, 2026-12-01): a late entry runs its due day D until 18:00 New York time on D+1

def _catch(now, entry, day, final=False):
    d = gate.decide(now, "schedule", entry)
    assert d.go and d.catchup and d.day == day and d.watch_args == [], d.message
    assert d.args == ["run", "--reports", "reports", "--date", day, "--skip-if-saved", *(["--final"] if final else [])]
    assert "covers today" not in d.message and "catching up" in d.message
    return d


@pytest.mark.parametrize("entry,start,due", [
    (E22, datetime(2026, 12, 1, 22, 15, tzinfo=UTC), datetime(2026, 12, 1, 22, 15, tzinfo=UTC)),
    (E22, datetime(2026, 12, 2, 10, 57, tzinfo=UTC), datetime(2026, 12, 1, 22, 15, tzinfo=UTC)),
    (E00, datetime(2026, 12, 2, 0, 15, tzinfo=UTC), datetime(2026, 12, 2, 0, 15, tzinfo=UTC)),
    (E00, datetime(2026, 12, 1, 23, 0, tzinfo=UTC), datetime(2026, 12, 1, 0, 15, tzinfo=UTC)),
    (E22, datetime(2026, 12, 5, 14, 0, tzinfo=UTC), datetime(2026, 12, 4, 22, 15, tzinfo=UTC)),   # Sat -> Fri
    (E00, datetime(2026, 12, 8, 0, 14, tzinfo=UTC), datetime(2026, 12, 5, 0, 15, tzinfo=UTC)),    # Tue 00:14 -> Sat
    (gate.WATCH_ENTRY, datetime(2026, 12, 5, 13, 0, tzinfo=UTC), datetime(2026, 12, 5, 12, 15, tzinfo=UTC)),
])
def test_the_due_time_is_the_latest_one_the_cron_string_names(entry, start, due):
    assert gate.due(start, entry) == due


def test_on_time_runs_are_unchanged():
    assert not gate.decide(datetime(2026, 12, 1, 23, 15, tzinfo=UTC), "schedule", E23).catchup     # 18:15 EST
    assert not gate.decide(datetime(2026, 12, 2, 0, 15, tzinfo=UTC), "schedule", E00).catchup      # 19:15 EST
    d = gate.decide(datetime(2026, 12, 1, 22, 15, tzinfo=UTC), "schedule", E22)                    # 17:15 EST
    assert not d.go and not d.catchup and "a later schedule entry covers today" in d.message


def test_a_late_start_the_same_evening_catches_up_that_day():
    _catch(datetime(2026, 12, 2, 3, 30, tzinfo=UTC), E22, "2026-12-01")                   # 22:30 EST
    _catch(datetime(2026, 7, 7, 2, 0, tzinfo=UTC), E23, "2026-07-06")                     # 22:00 EDT


def test_a_start_the_next_morning_catches_up_the_day_before():
    """What happened on 2026-12-01: the 11-30 entries "15 22" and "15 23" started at 10:57 and 11:44 UTC."""
    _catch(datetime(2026, 12, 1, 10, 57, tzinfo=UTC), E22, "2026-11-30")
    _catch(datetime(2026, 12, 1, 11, 44, tzinfo=UTC), E23, "2026-11-30")
    _catch(datetime(2026, 12, 1, 12, 30, tzinfo=UTC), E00, "2026-11-30", final=True)      # only the last is final
    _catch(datetime(2026, 12, 1, 22, 59, tzinfo=UTC), E23, "2026-11-30")                  # 17:59 EST, the last minute
    # (at 22:59 UTC the "15 22" entry is already due for 12-01, so it is that evening's on-time early entry)
    assert not gate.decide(datetime(2026, 12, 1, 22, 59, tzinfo=UTC), "schedule", E22).catchup


def test_past_18_the_next_day_the_usual_rules_apply():
    """A start past the cutoff is still mapped to the latest due time, so it happens when the cron string skips
    days: Friday's entries started after 18:00 on Saturday (or later)."""
    d = gate.decide(datetime(2026, 12, 5, 23, 30, tzinfo=UTC), "schedule", E22)   # Sat 18:30 EST
    assert d.go and not d.catchup and "--date" not in d.args and d.day == "2026-12-05", d.message  # as before
    d = gate.decide(datetime(2026, 12, 6, 3, 30, tzinfo=UTC), "schedule", E23)    # Sat 22:30 EST
    assert not d.go and not d.catchup and d.watch_args == [], d.message
    assert "too late to catch it up" in d.message and "2026-12-04" in d.message and "covers today" not in d.message
    d = gate.decide(datetime(2026, 12, 6, 15, 0, tzinfo=UTC), "schedule", E00)    # Sun 10:00 EST
    assert not d.go and not d.catchup and d.watch_args == ["--late-final"], d.message
    assert "too late to catch it up" in d.message and "2026-12-04" in d.message


def test_weekend_and_holiday_due_days():
    # Friday's entries started on Saturday morning run Friday; Saturday's 18:00 is the cutoff.
    _catch(datetime(2026, 12, 5, 14, 0, tzinfo=UTC), E22, "2026-12-04")
    _catch(datetime(2026, 12, 5, 14, 0, tzinfo=UTC), E00, "2026-12-04", final=True)
    d = gate.decide(datetime(2026, 12, 5, 23, 30, tzinfo=UTC), "schedule", E00)   # Sat 18:30 EST: past the cutoff
    assert not d.catchup
    # A holiday (Christmas, a Friday): the catch-up names that day, and `mca run --date` on a day that is not a
    # trading day saves nothing and exits 0 (test_jobs.py, test_holiday_is_a_clean_no_op).
    _catch(datetime(2026, 12, 26, 13, 0, tzinfo=UTC), E23, "2026-12-25")
    # The Saturday watchdog entry is never a catch-up.
    assert not gate.decide(datetime(2026, 12, 5, 20, 0, tzinfo=UTC), "schedule", gate.WATCH_ENTRY).go


def test_daily_yml_warns_without_a_green_nightly_and_never_blocks():
    """The planner (2026-12-03): before the gate, a step warns when the checked-out analyst code is not the code of
    CI's last green full run. It cannot fail the job (continue-on-error, an explicit exit 0, its own short limit),
    gets no secret, and compares exactly the paths ci.yml's nightly compares, so the two never disagree on what
    "the analyst code" is."""
    text = DAILY.read_text()
    steps = re.split(r"\n      - ", text.split("\n    steps:\n", 1)[1])
    assert steps[1].startswith("uses: actions/checkout@v4")
    # After the gate (the reviewer, 2026-12-05): the gate reads the clock, so nothing slow may run before it.
    assert "python3 -I src/mca/gate.py" in steps[2]
    warn = steps[3].split("\n      #")[0]
    assert warn.startswith("name: Warn when the analyst code has no green nightly (never blocks)")
    assert "continue-on-error: true" in warn and "timeout-minutes: 2" in warn and "\n        if:" not in warn
    assert warn.rstrip().endswith("exit 0") and "::warning" in warn
    assert "secrets." not in warn and "GH_TOKEN: ${{ github.token }}" in warn
    assert "permissions:\n      contents: read\n      actions: read\n" in text

    def args(block: str) -> list[str]:
        return block.replace("\\\n", " ").split("same_as_last_green.sh", 1)[1].split("2>&1")[0].split()

    ci = (DAILY.parent / "ci.yml").read_text()
    same = ci[ci.index("- id: same"):]
    same = same[:same.index("\n      - ", 1)]
    assert args(warn) == args(same) and args(warn)[:2] == ["--no-md", "ci.yml"]


def _warn_step_script() -> str:
    text = DAILY.read_text()
    step = text[text.index("      - name: Warn when the analyst code has no green nightly"):]
    step = step[:step.index("\n      - ", 1)].split("\n      #")[0]
    return "\n".join(line[10:] for line in step.split("        run: |\n", 1)[1].splitlines()) + "\n"


@pytest.mark.parametrize("stub, said", [
    (None, "the check could not run"),                                          # the script missing or renamed
    ("echo 'Full run: no green full run of ci.yml on b yet.'; exit 0", "no green full run of ci.yml on b yet."),
    ("echo 'Full run: could not list the green runs of ci.yml.'; exit 1", "could not list the green runs of ci.yml."),
    ("echo 'something else'; exit 3", "the check could not run"),
    ("echo 'Same tree as run 1.'; echo skip=true >> \"$GITHUB_OUTPUT\"", None),
])
def test_the_nightly_warning_step_warns_and_exits_0_under_bash_e(tmp_path, stub, said):
    """The reviewer's C1 (2026-12-03): Actions runs a step with bash -e, so every path through the warning step,
    a missing script and a report with no "Full run:" line included, must reach its warning (or none, on a match)
    and exit 0."""
    if stub is not None:
        (tmp_path / ".github" / "scripts").mkdir(parents=True)
        (tmp_path / ".github" / "scripts" / "same_as_last_green.sh").write_text(stub + "\n")
    r = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", _warn_step_script()], cwd=tmp_path,
                       capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin"})
    assert r.returncode == 0, r
    warnings = [x for x in r.stdout.splitlines() if x.startswith("::warning")]
    assert warnings == ([] if said is None else [f"::warning title=No green nightly for this analyst code::{said}"])
