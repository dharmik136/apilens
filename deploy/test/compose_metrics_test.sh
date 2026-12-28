#!/usr/bin/env bash
# Checks that compose.yaml turns the admin listener (/metrics) on, leaves pprof
# and public metrics off, and publishes no port but the API's and the
# dashboard's. Needs Docker with Compose v2 and jq; starts nothing.
# Usage: deploy/test/compose_metrics_test.sh
set -euo pipefail

cd "$(dirname "$0")/../compose"

# check ENV_FILE... checks compose.yaml as resolved with the env files, the last
# one winning.
check() {
  config="$(docker compose "${@/#/--env-file=}" -f compose.yaml config --format json)"
  expect '[":9090","false","false"]' '.services.apilens.environment | [.APILENS_SERVER__ADMIN_ADDR, .APILENS_SERVER__PUBLIC_METRICS, .APILENS_SERVER__PPROF]'
  # The container ports that any service publishes on the host.
  expect '[3000,8080]' '[.services[] | .ports[]? | .target] | sort'
}
# expect WANT FILTER compares the jq FILTER of $config with WANT.
expect() {
  local got
  got="$(jq -c "$2" <<<"$config")"
  if [ "$got" != "$1" ]; then
    echo "FAIL: $2 is $got, want $1" >&2
    exit 1
  fi
}

echo "== an .env without the metrics settings"
check ci.env
echo "== a new .env"
check .env.example ci.env

echo "ok"
