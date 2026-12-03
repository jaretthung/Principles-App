"""The Web workflow's merge-push decision (.github/scripts/web_merge_tiers.sh), as a table (the planner, 2026-12-03,
after the inline version was wrong twice by reading alone: the reviewer's F1 and F1b). A merge push skips every tier
only when both of the head's tiers passed for real; every other combination re-runs, and an ordinary push runs the
cheap tier. The workflow is pinned to call the script, not to decide inline."""

import itertools
import json
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github" / "scripts" / "web_merge_tiers.sh"
WEB = ROOT / ".github" / "workflows" / "web.yml"
URL = "https://github.com/o/r/actions/runs/1/job/2"


def run(*args: str, stdin: str = "") -> subprocess.CompletedProcess:
    return subprocess.run(["bash", str(SCRIPT), *args], input=stdin, capture_output=True, text=True, timeout=30)


def decide(shape: str, web: str, e2e: str) -> str:
    r = run("decide", shape, web, e2e)
    assert r.returncode == 0 and r.stderr == "", r
    return r.stdout


def step(name: str, conclusion: str | None) -> dict:
    return {"name": name, "status": "completed", "conclusion": conclusion}


SETUP, DONE = step("Set up job", "success"), step("Complete job", "success")

# One Actions job each, and what `job` prints for it. Only the first is a pass.
JOBS = {
    "ran and passed": ({"conclusion": "success", "html_url": URL,
                        "steps": [SETUP, step("Unit and component tests", "success"), DONE]}, f"pass {URL}"),
    "success, no step of its own": ({"conclusion": "success", "html_url": URL, "steps": [SETUP, DONE]},
                                    f"no-pass success (0 steps ran) {URL}"),
    "success, its steps all skipped": ({"conclusion": "success", "html_url": URL,
                                        "steps": [SETUP, step("Type check", "skipped"), DONE]},
                                       f"no-pass success (0 steps ran) {URL}"),
    "success, no steps listed": ({"conclusion": "success", "html_url": URL}, f"no-pass success (0 steps ran) {URL}"),
    "skipped": ({"conclusion": "skipped", "html_url": URL, "steps": []}, f"no-pass skipped (0 steps ran) {URL}"),
    "failure": ({"conclusion": "failure", "html_url": URL,
                 "steps": [SETUP, step("Unit and component tests", "success"), step("Type check", "failure")]},
                f"no-pass failure (1 steps ran) {URL}"),
    "cancelled": ({"conclusion": "cancelled", "html_url": URL, "steps": [SETUP]},
                  f"no-pass cancelled (0 steps ran) {URL}"),
    "not finished": ({"conclusion": None, "status": "in_progress", "html_url": URL, "steps": [SETUP]},
                     f"no-pass unknown (0 steps ran) {URL}"),
    "success, no url": ({"conclusion": "success", "steps": [SETUP, step("x", "success")]},
                        "no-pass success (1 steps ran) null"),
}


@pytest.mark.parametrize("name", JOBS)
def test_a_job_passes_only_when_it_succeeded_with_a_step_of_its_own(name):
    job, said = JOBS[name]
    r = run("job", stdin=json.dumps(job))
    assert r.returncode == 0 and r.stdout == said + "\n", r


@pytest.mark.parametrize("stdin", ["", "garbage", "[]", "null", '"text"'])
def test_input_that_is_not_a_job_fails_and_prints_nothing(stdin):
    """The workflow reads a failure as "unread", which is not a pass."""
    r = run("job", stdin=stdin)
    assert r.returncode != 0 and r.stdout == ""


# What a tier can read as: each JOBS line, the workflow's own "none" and "unread", the old format F1b caught, and
# strings that only resemble a pass.
TIERS = sorted({said for _, said in JOBS.values()} | {
    "none", "unread", "", "skipped", "success", f"success {URL}", f"success (0 steps ran) {URL}",
    "pass", "pass ", "pass null", f"pass {URL} extra", f" pass {URL}", f"PASS {URL}", f"pass\n{URL}",
    f"pass {URL}\nno-pass failure (1 steps ran) {URL}", "pass http://github.com/x"})
PASS = f"pass {URL}"


@pytest.mark.parametrize("shape", ["merge", "plain", "", "Merge", "merge "])
def test_every_combination_gives_exactly_one_action_and_only_pass_pass_on_a_merge_skips(shape):
    for web, e2e in itertools.product(TIERS, repeat=2):
        want = ("cheap" if shape != "merge" else
                "skip-all" if (web, e2e) == (PASS, PASS) else "run-both")
        assert decide(shape, web, e2e) == want + "\n", (shape, web, e2e)


def test_the_two_steps_compose_as_the_workflow_runs_them():
    for (a, (ja, _)), (b, (jb, _)) in itertools.product(JOBS.items(), repeat=2):
        web, e2e = (run("job", stdin=json.dumps(j)).stdout.rstrip("\n") for j in (ja, jb))
        want = "skip-all" if a == b == "ran and passed" else "run-both"
        assert decide("merge", web, e2e) == want + "\n", (a, b)


@pytest.mark.parametrize("args", [(), ("decide",), ("decide", "merge", PASS), ("decide", "merge", PASS, PASS, PASS),
                                  ("job", "extra"), ("skip-all",)])
def test_a_wrong_call_fails_and_prints_no_action(args):
    r = run(*args)
    assert r.returncode == 2 and r.stdout == ""


def test_the_workflow_decides_through_the_script_and_skips_only_on_skip_all():
    text = WEB.read_text()
    merge = text[text.index("      - id: merge\n"):text.index("      - if: steps.merge.outputs.skip != 'true'")]
    assert "bash .github/scripts/web_merge_tiers.sh job <<<\"$job\"" in merge
    assert 'bash .github/scripts/web_merge_tiers.sh decide merge "$web" "$e2e") || action="unread"' in merge
    assert "working-directory: .\n" in merge
    # No inline reading of a tier's result: the one place skip=true is written is the skip-all branch.
    assert "success\\ " not in merge and "--jq '([.steps" not in merge
    assert merge.count('echo "skip=true" >> "$GITHUB_OUTPUT"') == 1
    branch = merge[(at := merge.index('case "$action" in')):merge.index("esac", at)]
    arms = [a.strip() for a in branch.split(";;")]
    assert arms[0].split("\n", 1)[1].lstrip().startswith("skip-all)") and "skip=true" in arms[0]
    assert arms[1].startswith("*)") and 'echo "e2e=true" >> "$GITHUB_OUTPUT"' in arms[1] and "skip=true" not in arms[1]
    # The script's path is one the workflow's own triggers watch.
    assert text.count('".github/scripts/**"') == 2


def test_pull_requests_run_only_into_the_default_branch():
    """The reviewer's F1b residual (the planner, 2026-12-03): a pass the merge push stands on is a pull request's e2e
    on its merge ref, so it must have been run with the default branch as base. A pull request into any other branch
    runs nothing here, and the push trigger is the default branch's too."""
    text = WEB.read_text()
    on = text[text.index("\non:\n"):text.index("\n  schedule:\n")]
    push, pr = on.split("\n  pull_request:\n")
    assert push.count("    branches: [claude/wonderful-curie-h3lp0x]\n") == 1
    assert pr.startswith("    branches: [claude/wonderful-curie-h3lp0x]\n") and "branches-ignore" not in on

