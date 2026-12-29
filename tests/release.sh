#!/usr/bin/env bash
# Exercise release verification and manifest creation without a daemon or registry.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
RUNNER_TEMP=$(mktemp -d)
export RUNNER_TEMP
trap 'rm -rf -- "$RUNNER_TEMP"' EXIT
export APP_VERSION=v2026.01.01.010101-1.1 SOURCE_COMMITS="Backend fixture, Frontend fixture, Discord fixture" GITHUB_SHA=fixture
export GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary"
directory="$RUNNER_TEMP/nerdhub-release"
mkdir "$directory"
cp runtime.env "$directory"
printf -v digest 'sha256:%064d' 1
export digest
for component in app discord; do
    printf 'nerdhub-e2e-fixture-%s\n%s\n' "$component" "$digest" > "$directory/$component.tar.gz.image"
    touch "$directory/$component.tar.gz"
done
# Stub all Docker operations. Reject any unrecognized invocation.
cat > "$RUNNER_TEMP/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
    'image load') test -f "$4" ;;
    'image inspect')
        case "$4" in
            '{{.Id}}') echo "$digest" ;;
            *Config.Env*)
                if [[ ${BAD_VERSION:-} && $5 == *-discord ]]; then echo "VERSION=wrong"
                else echo "VERSION=$APP_VERSION"; fi ;;
            *) exit 2 ;;
        esac ;;
    'image tag'|'image push') echo "$*" >> "$RUNNER_TEMP/writes" ;;
    'buildx imagetools') printf '{"digest":"%s"}\n' "$digest" ;;
    *) exit 2 ;;
esac
MOCK
chmod +x "$RUNNER_TEMP/docker"
export PATH="$RUNNER_TEMP:$PATH"
test "$(command -v docker)" = "$RUNNER_TEMP/docker"
reject() {
    if ./.github/scripts/publish-pair.sh; then echo 'Mismatched pair passed verification.' >&2; exit 1; fi
    test ! -e "$RUNNER_TEMP/writes"
    test ! -e "$RUNNER_TEMP/release.env"
}
BAD_VERSION=1 reject
discord="$directory/discord.tar.gz.image"
sed -i 's/fixture/another/' "$discord"
reject
sed -i 's/another/fixture/; s/01$/02/' "$discord"
reject
sed -i 's/02$/01/' "$discord"
./.github/scripts/publish-pair.sh
test "$(grep -c '^image push ' "$RUNNER_TEMP/writes")" = 2
grep -Fxq "# $SOURCE_COMMITS" "$RUNNER_TEMP/release.env"
grep -Fxq "# Docker $GITHUB_SHA" "$RUNNER_TEMP/release.env"
for component in app discord; do
    repo="ghcr.io/thenerdshub/nerdhub-$component"
    grep -Fxq "image push $repo:$APP_VERSION" "$RUNNER_TEMP/writes"
    grep -Fxq "${component^^}_IMAGE=$repo@$digest" "$RUNNER_TEMP/release.env"
done
tail -n "$(wc -l <runtime.env)" "$RUNNER_TEMP/release.env" | cmp - runtime.env
echo 'Release preflight rejected mixed versions, projects and image IDs before any simulated push.'

# Simulate two pushes finishing in reverse order. The old run must leave the
# latest tags alone, even if the other three repositories have not moved.
export GITHUB_REPOSITORY=TheNerdsHub/NerdHub-Docker GITHUB_OUTPUT="$RUNNER_TEMP/outputs"
export GH_TOKEN=mock-read DOCKER_TOKEN=mock-docker
export GITHUB_SHA=1111111111111111111111111111111111111111
export SOURCE_COMMITS="Backend $GITHUB_SHA, Frontend $GITHUB_SHA, Discord $GITHUB_SHA"
cat > "$RUNNER_TEMP/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api && $3 == --jq && $4 == .object.sha ]]
[[ $2 =~ ^repos/TheNerdsHub/NerdHub-(Docker|Backend|Frontend|Discord)/git/ref/heads/main$ ]]
component=${BASH_REMATCH[1]}
if [[ $component == Docker ]]; then test "$GH_TOKEN" = mock-docker
else test "$GH_TOKEN" = mock-read; fi
echo "$component" >> "$RUNNER_TEMP/lookups"
case "${MOVED:-}" in
    "$component") echo 2222222222222222222222222222222222222222 ;;
    unavailable) exit 1 ;;
    malformed) echo null ;;
    *) echo "$GITHUB_SHA" ;;
esac
MOCK
chmod +x "$RUNNER_TEMP/gh"
test "$(command -v gh)" = "$RUNNER_TEMP/gh"
check_refs() {
    : > "$GITHUB_OUTPUT"
    : > "$RUNNER_TEMP/lookups"
    REQUIRE_CURRENT="$1" MOVED="$2" ./.github/scripts/check-release-refs.sh
}
check_refs true unchanged
test "$(cat "$GITHUB_OUTPUT")" = current=true
test "$(cat "$RUNNER_TEMP/lookups")" = $'Docker\nBackend\nFrontend\nDiscord'
for component in Docker Backend Frontend Discord; do
    check_refs true "$component"
    test "$(cat "$GITHUB_OUTPUT")" = current=false
done
for failure in unavailable malformed; do
    if check_refs true "$failure"; then exit 1; fi
    test ! -s "$GITHUB_OUTPUT"
done
check_refs false Backend
test "$(cat "$GITHUB_OUTPUT")" = current=true
test ! -s "$RUNNER_TEMP/lookups"
echo 'Automatic releases require all four current revisions. Explicit manual selections remain available.'
