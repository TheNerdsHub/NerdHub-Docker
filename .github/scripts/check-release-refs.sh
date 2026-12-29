#!/usr/bin/env bash
# Compare the exact four revisions of the tested pair after the serialized test run.
set -euo pipefail

case "$REQUIRE_CURRENT" in
    false) echo 'current=true' >> "$GITHUB_OUTPUT"; exit 0 ;; # Explicit manual selection.
    true) ;;
    *) exit 2 ;;
esac

main_commit() {
    local sha
    sha=$(gh api "repos/$1/git/ref/heads/main" --jq '.object.sha') || return 1
    [[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Cannot read the main commit for $1." >&2; exit 1; }
    printf '%s' "$sha"
}

docker_commit=$(GH_TOKEN="$DOCKER_TOKEN" main_commit "$GITHUB_REPOSITORY")
backend=$(main_commit TheNerdsHub/NerdHub-Backend)
frontend=$(main_commit TheNerdsHub/NerdHub-Frontend)
discord=$(main_commit TheNerdsHub/NerdHub-Discord)
if [[ $GITHUB_SHA == "$docker_commit" && $SOURCE_COMMITS == "Backend $backend, Frontend $frontend, Discord $discord" ]]; then
    echo 'current=true' >> "$GITHUB_OUTPUT"
else
    echo 'current=false' >> "$GITHUB_OUTPUT"
    echo 'One or more main branches moved. Skipping publication of this superseded automatic release.' | tee -a "$GITHUB_STEP_SUMMARY"
fi
