#!/usr/bin/env bash
# Operates only on the artifacts of the successful, full suite in the same run.
set -euo pipefail
directory="$RUNNER_TEMP/nerdhub-release"
cmp runtime.env "$directory/runtime.env"
manifest="$RUNNER_TEMP/release.env"
[[ $APP_VERSION =~ ^v[0-9.]+-[0-9]+[.][0-9]+$ ]]

# Check both artifacts before the first registry write. Their image names
# include the unique Compose project that ran the integration suite.
declare -A images
for component in app discord; do
    archive="$directory/$component.tar.gz"
    mapfile -t tested < "$archive.image"
    [[ ${tested[0]} =~ ^nerdhub-e2e-[a-z0-9]+-(app|discord)$ ]]
    [[ ${tested[0]} == *-"$component" && ${tested[1]} =~ ^sha256:[0-9a-f]{64}$ ]]
    docker image load --input "$archive"
    test "$(docker image inspect --format '{{.Id}}' "${tested[0]}")" = "${tested[1]}"
    docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "${tested[0]}" | grep -Fx "VERSION=$APP_VERSION" >/dev/null
    images[$component]=${tested[0]}
done
test "${images[app]%-app}" = "${images[discord]%-discord}"

printf '# Release %s\n# %s\n# Docker %s\n' "$APP_VERSION" "$SOURCE_COMMITS" "$GITHUB_SHA" > "$manifest"
for component in app discord; do
    repository="ghcr.io/thenerdshub/nerdhub-$component"
    docker image tag "${images[$component]}" "$repository:$APP_VERSION"
    docker image push "$repository:$APP_VERSION"
    digest=$(docker buildx imagetools inspect --format '{{json .Manifest}}' "$repository:$APP_VERSION" | jq -er '.digest')
    [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
    printf '%s_IMAGE=%s@%s\n' "${component^^}" "$repository" "$digest" >> "$manifest"
done
cat "$directory/runtime.env" >> "$manifest"
{
    echo 'Verified release'
    echo
    echo '```dotenv'
    cat "$manifest"
    echo '```'
} >> "$GITHUB_STEP_SUMMARY"
