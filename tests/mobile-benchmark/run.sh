#!/usr/bin/env bash
set -euo pipefail

bench_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
stack_dir="$(cd -- "$bench_dir/../.." && pwd)"
export E2E_BACKEND_CONTEXT="$(cd -- "${E2E_BACKEND_CONTEXT:-$stack_dir/../NerdHub-Backend}" && pwd)"
export E2E_FRONTEND_CONTEXT="$(cd -- "${E2E_FRONTEND_CONTEXT:-$stack_dir/../NerdHub-Frontend}" && pwd)"
export E2E_DISCORD_CONTEXT="$(cd -- "${E2E_DISCORD_CONTEXT:-$stack_dir/../NerdHub-Discord}" && pwd)"
export MONGO_IMAGE="$(sed -n 's/^MONGO_IMAGE=//p' "$stack_dir/runtime.env")"
export IMGPROXY_IMAGE="$(sed -n 's/^IMGPROXY_IMAGE=//p' "$stack_dir/runtime.env")"

run_dir="$(mktemp -d "${TMPDIR:-/tmp}/nerdhub-mobile-bench.XXXXXXXX")"
export E2E_RUN_ID="nerdhub-mobile-bench-${run_dir##*.}"
E2E_RUN_ID="${E2E_RUN_ID,,}"
mkdir -p "${E2E_ARTIFACTS:-$stack_dir/test-results/$E2E_RUN_ID}"
export E2E_ARTIFACTS="$(cd -- "${E2E_ARTIFACTS:-$stack_dir/test-results/$E2E_RUN_ID}" && pwd)"
compose=(docker compose --project-name "$E2E_RUN_ID" --env-file /dev/null
  -f "$stack_dir/tests/e2e/compose.yml" -f "$bench_dir/compose.yml")
cleanup() {
  local status="$?"
  trap - EXIT
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail=25 app benchmark-site >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$E2E_RUN_ID-app" "$E2E_RUN_ID-fixtures" \
    "$E2E_RUN_ID-benchmark-site" "$E2E_RUN_ID-benchmark-runner" >/dev/null 2>&1 || true
  rmdir "$run_dir" || true
  printf 'Benchmark artifacts: %s\n' "$E2E_ARTIFACTS"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${compose[@]}" pull mongo
"${compose[@]}" build certificates app benchmark-site benchmark-runner
"${compose[@]}" up -d --no-build benchmark-site
"${compose[@]}" run --rm --no-deps --user "$(id -u):$(id -g)" \
  -e "BENCH_RUNS=${BENCH_RUNS:-9}" benchmark-runner
