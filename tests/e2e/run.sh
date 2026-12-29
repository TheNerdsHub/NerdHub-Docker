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
if [[ "${1:-}" == --price-benchmark ]]; then
  # Only the measured process can claim benchmark jobs.
  services=(app)
  compose+=(-f "$suite_dir/prices.yml")
elif [[ "${1:-}" == --igdb ]]; then
  services=(app)
  compose+=(-f "$suite_dir/igdb.yml")
fi
cleanup() {
  local status="$?"
  trap - EXIT
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail=40 app production imgproxy fixtures mongo >&2 || true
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
