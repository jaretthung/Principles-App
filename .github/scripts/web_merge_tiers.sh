#!/usr/bin/env bash
# The Web workflow's merge-push decision (web.yml, step `merge`), kept here so a table test pins it (the planner,
# 2026-12-03, after the inline version was wrong twice: analyst/tests/test_web_merge_tiers.py).
#
#   web_merge_tiers.sh job < job.json
#     One Actions job (GET repos/{repo}/actions/jobs/{id}) on stdin. Prints "pass <url>" only for a job that
#     succeeded with at least one step of its own succeeding (a job whose `if` skipped it, or whose steps all
#     skipped, can still read success) and has its url; anything else prints
#     "no-pass <conclusion> (<n> steps ran) <url>".
#     Exits non-zero, printing nothing on stdout, on input that is not a job.
#
#   web_merge_tiers.sh decide SHAPE WEB E2E
#     SHAPE is "merge" for a push shaped as a pull request's merge (two parents, the tree of the second, the first
#     contained in the second); anything else is an ordinary push. WEB and E2E are what `job` printed for the head's
#     newest completed, non-skipped check run of that tier, "none" when it has none, "unread" when the API failed.
#     Prints exactly one action:
#       skip-all   merge-shaped, and both tiers exactly "pass <url>": nothing re-runs;
#       run-both   merge-shaped, anything else: the cheap tier and the PR e2e set;
#       cheap      not merge-shaped: the cheap tier.
set -uo pipefail
case "${1:-}" in
  job)
    [ $# -eq 1 ] || { echo "usage: $0 job < job.json" >&2; exit 2; }
    jq -er 'if type != "object" then error("not a job") else . end
            | ([.steps[]? | select(.conclusion == "success" and .name != "Set up job" and .name != "Complete job")]
               | length) as $ran
            | if .conclusion == "success" and $ran > 0 and (.html_url | type) == "string" then "pass \(.html_url)"
              else "no-pass \(.conclusion // "unknown") (\($ran) steps ran) \(.html_url)" end';;
  decide)
    [ $# -eq 4 ] || { echo "usage: $0 decide SHAPE WEB E2E" >&2; exit 2; }
    [ "$2" = merge ] || { echo cheap; exit 0; }
    passed() { [[ "$1" =~ ^pass\ https://[^[:space:]]+$ ]]; }
    if passed "$3" && passed "$4"; then echo skip-all; else echo run-both; fi;;
  *)
    echo "usage: $0 job < job.json | $0 decide SHAPE WEB E2E" >&2; exit 2;;
esac
