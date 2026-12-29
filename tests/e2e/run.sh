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
# Always test the checked-in runtime pair, never environment overrides from a deployment.
export MONGO_IMAGE="$(sed -n 's/^MONGO_IMAGE=//p' "$project_dir/runtime.env")"
export IMGPROXY_IMAGE="$(sed -n 's/^IMGPROXY_IMAGE=//p' "$project_dir/runtime.env")"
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
services=(app production imgproxy)
log_services=(app production imgproxy fixtures mongo)
if [[ "${1:-}" == --price-benchmark ]]; then
  # Only the measured process can claim benchmark jobs.
  services=(app)
  compose+=(-f "$suite_dir/prices.yml")
elif [[ "${1:-}" == --igdb ]]; then
  services=(app)
  compose+=(-f "$suite_dir/igdb.yml")
elif [[ "$#" == 1 && "$1" == --member-benchmark ]]; then
  services=(app)
fi
cleanup() {
  local status="$?"
  trap - EXIT
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail=40 "${log_services[@]}" >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$E2E_RUN_ID-tests" "$E2E_RUN_ID-discord" "$E2E_RUN_ID-app" "$E2E_RUN_ID-fixtures" >/dev/null 2>&1 || true
  rmdir "$run_dir" || true
  printf 'E2E artifacts: %s\n' "$E2E_ARTIFACTS"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "${1:-}" == --restore-drill ]]; then
  "${compose[@]}" run --rm --no-deps restore
  exit 0
fi
if [[ "$#" == 1 && "$1" == --platform-upgrade ]]; then
  if [[ -z "${E2E_PLATFORM_APP_IMAGE:-}" ]]; then
    "${compose[@]}" build app
    export E2E_PLATFORM_APP_IMAGE="$E2E_RUN_ID-app"
  fi
  compose=(docker compose --project-name "$E2E_RUN_ID" --env-file /dev/null -f "$suite_dir/platforms.yml")
  log_services=(app mongo)
  registry_check() {
    "${compose[@]}" exec -T -e PLATFORM_STAGE="$1" mongo mongosh --quiet --file /dev/stdin \
      < "$suite_dir/fixtures/platform-upgrade.js"
  }
  registry_boot() {
    local started=$SECONDS
    "${compose[@]}" up -d --no-deps --force-recreate --wait --wait-timeout 90 app
    printf '%s ready in %ss\n' "$1" "$((SECONDS - started))"
    "${compose[@]}" exec -T app cat /proc/1/status | grep -E '^(VmHWM|VmRSS):'
    registry_check "$1"
    "${compose[@]}" stop app
  }
  {
    "${compose[@]}" up -d --wait --wait-timeout 60 mongo
    registry_check seed
    if [[ -n "${E2E_PLATFORM_PREVIOUS_IMAGE:-}" ]]; then
      E2E_PLATFORM_APP_IMAGE="$E2E_PLATFORM_PREVIOUS_IMAGE" registry_boot previous
    fi
    registry_boot migrate
    "${compose[@]}" up -d --force-recreate --wait --wait-timeout 60 mongo
    registry_check resume
    registry_boot restart
    registry_check mark-upgrade
    registry_boot upgrade
    # A clean, unreferenced registry can be cleared through the regular HTTP API.
    "${compose[@]}" down --volumes
    "${compose[@]}" up -d --wait --wait-timeout 60 mongo
    registry_boot clear
    "${compose[@]}" up -d --force-recreate --wait --wait-timeout 60 mongo
    registry_boot empty
  } | tee "$E2E_ARTIFACTS/platform-upgrade.log"
  exit 0
fi
"${compose[@]}" pull mongo imgproxy
"${compose[@]}" build certificates app discord tests
"${compose[@]}" up -d --no-build --wait --wait-timeout 120 "${services[@]}"
run_tests=("${compose[@]}" run --rm --no-deps --user "$(id -u):$(id -g)")
if [[ "${1:-}" == --igdb ]]; then
  shift
  "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin < "$suite_dir/fixtures/igdb.js"
  "${run_tests[@]}" tests npm test -- igdb.spec.mjs "$@"
  exit 0
fi
verify_quote_storage() {
  "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin < "$suite_dir/fixtures/quote-bulk-seed.js"
  "${run_tests[@]}" -T tests node --input-type=module < "$suite_dir/fixtures/quote-storage.mjs"
  "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin < "$suite_dir/fixtures/quote-storage.js"
}
if [[ "$#" == 1 && "$1" == --quote-storage ]]; then
  verify_quote_storage
  exit 0
fi
if [[ "$#" == 1 && "$1" == --price-benchmark ]]; then
  cat "$suite_dir/fixtures/catalog.js" "$suite_dir/fixtures/prices.js" | "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin
  for stage in before after; do
    "${compose[@]}" exec -T app cat /proc/1/status | grep -E '^(VmRSS|VmHWM):' > "$E2E_ARTIFACTS/$stage-memory.txt"
    if [[ $stage == before ]]; then
      "${run_tests[@]}" tests npm test -- price-benchmark.spec.mjs
    fi
  done
  exit 0
fi
if [[ "$#" == 1 && "$1" == --catalog-benchmark ]]; then
  "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin < "$suite_dir/fixtures/catalog.js"
  "${run_tests[@]}" -e E2E_CATALOG=1 tests npm test -- catalog-benchmark.spec.mjs
  "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin < "$suite_dir/fixtures/explain.js" > "$E2E_ARTIFACTS/explain.json"
  exit 0
fi
if [[ "$#" == 1 && "$1" == --member-benchmark ]]; then
  "${compose[@]}" exec -T mongo mongosh --quiet --file /dev/stdin < "$suite_dir/fixtures/member-benchmark.js"
  "${run_tests[@]}" -e E2E_MEMBER_BENCHMARK=1 tests npm test -- member-benchmark.spec.mjs
  exit 0
fi
if (( $# == 0 )) || [[ "${1:-}" == deployment.spec.mjs ]]; then
  "${compose[@]}" run --rm --no-deps discord
  if "${compose[@]}" run --rm --no-deps -e VERSION=mixed-release discord > "$E2E_ARTIFACTS/mixed-versions.log" 2>&1; then
    echo 'A mismatched bot passed release validation.' >&2
    exit 1
  fi
  grep -q 'App and Discord release versions differ' "$E2E_ARTIFACTS/mixed-versions.log"
  "${compose[@]}" run --rm --no-deps restore
fi
"${run_tests[@]}" tests npm test -- "$@"

if (( $# == 0 )); then
  verify_quote_storage
  "${compose[@]}" stop mongo
  if "${compose[@]}" exec -T app dotnet NerdHub-Backend.dll --readiness-probe; then
    echo 'Container reported ready during the database outage.' >&2
    exit 1
  fi
  "${run_tests[@]}" -e E2E_OUTAGE=1 -e PLAYWRIGHT_JUNIT_OUTPUT_FILE=/artifacts/outage.xml \
    tests npm test -- outage.spec.mjs
fi

if [[ -n "${E2E_APP_ARCHIVE:-}" ]]; then
  mkdir -p -- "$(dirname -- "$E2E_APP_ARCHIVE")"
  for component in app discord; do
    image="$E2E_RUN_ID-$component"
    archive="$(dirname -- "$E2E_APP_ARCHIVE")/$component.tar.gz"
    image_id="$(docker image inspect --format '{{.Id}}' "$image")"
    docker image save "$image" | gzip -1 > "$archive"
    printf '%s\n%s\n' "$image" "$image_id" > "$archive.image"
  done
  cp "$project_dir/runtime.env" "$(dirname -- "$E2E_APP_ARCHIVE")/runtime.env"
fi
