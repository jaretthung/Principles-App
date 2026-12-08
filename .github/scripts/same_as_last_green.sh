#!/usr/bin/env bash
# A nightly's early exit (the planner, 2026-12-03): writes skip=true to $GITHUB_OUTPUT when HEAD's tree under the
# given paths is the tree of the newest green full run of this workflow on this branch (a scheduled run, or one
# dispatched by hand), so an unchanged night proves nothing new and costs a minute. Any doubt (no green run yet, an
# API or fetch error) means a full run. A scheduled run that exited early is green too: its tree equalled the run it
# stood on, so the chain always ends at a full run of the same tree.
#   same_as_last_green.sh [--no-md] <workflow file> <path>...
# --no-md leaves Markdown files out of the comparison (no test or code reads them). Needs GH_TOKEN, REPO, BRANCH.
set -o pipefail
full() { echo "Full run: $1."; exit 0; }
md=keep
if [ "$1" = "--no-md" ]; then md=drop; shift; fi
wf=$1; shift
best=""
for ev in schedule workflow_dispatch; do
  row=$(gh api "repos/$REPO/actions/workflows/$wf/runs?branch=$BRANCH&event=$ev&status=success&per_page=1" \
    --jq '.workflow_runs[0] | if . == null then "" else "\(.created_at) \(.head_sha) \(.html_url)" end') \
    || full "could not list the green runs of $wf"
  if [ -n "$row" ] && { [ -z "$best" ] || [[ "${row%% *}" > "${best%% *}" ]]; }; then best=$row; fi
done
[ -n "$best" ] || full "no green full run of $wf on $BRANCH yet"
read -r _ sha url <<<"$best"
git fetch -q --no-tags --depth=1 origin "$sha" || full "could not fetch $sha"
tree() { local ref=$1; shift; git ls-tree -r "$ref" -- "$@" | { if [ "$md" = drop ]; then grep -v '\.md$'; else cat; fi; } | sha256sum; }
here=$(tree HEAD "$@") || full "could not list HEAD's tree"
there=$(tree "$sha" "$@") || full "could not list $sha's tree"
[ "$here" = "$there" ] || full "the tree under $* changed since $sha ($url)"
line="Same tree under $* as $sha, whose run passed ($url); nothing re-run."
echo "$line"; echo "$line" >> "$GITHUB_STEP_SUMMARY"
echo "skip=true" >> "$GITHUB_OUTPUT"
