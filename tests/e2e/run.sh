#!/usr/bin/env bash
set -euo pipefail

suite_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd -- "$suite_dir/../.." && pwd)"
resolve_checkout() {
  local path="$1"
  if [[ ! -d "$path" ]]; then
    printf 'Checkout directory does not exist: %s\n' "$path" >&2
    return 1
  fi
  (cd -- "$path" && pwd)
}
export E2E_BACKEND_CONTEXT="$(resolve_checkout "${E2E_BACKEND_CONTEXT:-$project_dir/../NerdHub-Backend}")"
export E2E_FRONTEND_CONTEXT="$(resolve_checkout "${E2E_FRONTEND_CONTEXT:-$project_dir/../NerdHub-Frontend}")"
export E2E_DISCORD_CONTEXT="$(resolve_checkout "${E2E_DISCORD_CONTEXT:-$project_dir/../NerdHub-Discord}")"

if [[ -n "${E2E_APP_ARCHIVE:-}" ]] && (( $# != 0 )); then
  printf 'Exporting the release image requires a full end-to-end test run.\n' >&2
  exit 2
fi
run_dir="$(mktemp -d "${TMPDIR:-/tmp}/nerdhub-e2e.XXXXXXXX")"
export E2E_RUN_ID="nerdhub-e2e-${run_dir##*.}"
E2E_RUN_ID="${E2E_RUN_ID,,}"
mkdir -p "${E2E_ARTIFACTS:-$project_dir/test-results/$E2E_RUN_ID}"
export E2E_ARTIFACTS="$(cd -- "${E2E_ARTIFACTS:-$project_dir/test-results/$E2E_RUN_ID}" && pwd)"

# Use a dedicated project and no env file from a local or deployed stack.
compose=(docker compose --project-name "$E2E_RUN_ID" --env-file /dev/null -f "$suite_dir/compose.yml")
cleanup() {
  local status="$?"
  trap - EXIT
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail=80 app production fixtures mongo >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$E2E_RUN_ID-tests" "$E2E_RUN_ID-app" "$E2E_RUN_ID-fixtures" >/dev/null 2>&1 || true
  rmdir "$run_dir" || true
  printf 'E2E artifacts: %s\n' "$E2E_ARTIFACTS"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"${compose[@]}" pull mongo
"${compose[@]}" build certificates app tests
"${compose[@]}" up -d --no-build app production
run_tests=("${compose[@]}" run --rm --no-deps --user "$(id -u):$(id -g)")
"${run_tests[@]}" tests npm test -- "$@"

if (( $# == 0 )); then
  "${compose[@]}" stop mongo
  "${run_tests[@]}" -e E2E_OUTAGE=1 -e PLAYWRIGHT_JUNIT_OUTPUT_FILE=/artifacts/outage.xml \
    tests npm test -- outage.spec.mjs
fi

if [[ -n "${E2E_APP_ARCHIVE:-}" ]]; then
  mkdir -p -- "$(dirname -- "$E2E_APP_ARCHIVE")"
  app_image="$E2E_RUN_ID-app"
  image_id="$(docker image inspect --format '{{.Id}}' "$app_image")"
  docker image save "$app_image" | gzip -1 > "$E2E_APP_ARCHIVE"
  printf '%s\n%s\n' "$app_image" "$image_id" > "$E2E_APP_ARCHIVE.image"
fi
