#!/usr/bin/env bash
# Times the reads behind the dashboard on a large set of requests, for this
# checkout and, with BASE, for another version on the same data. See README.md.
set -euo pipefail

cd "$(dirname "$0")/../.."
root=$PWD
package=internal/analytics/query

base=${BASE:-}                         # git ref to compare with
rows=${ROWS:-50000000}                 # requests of the large project
runs=${RUNS:-5}                        # timed runs of each read
minutes=${MINUTES:-45}                 # longest time to load; then the history is shorter
memory=${CLICKHOUSE_MEMORY:-4g}        # limit of ClickHouse while measuring, as deploy/compose sets it
work=${WORK_DIR:-${TMPDIR:-/tmp}/querybench} # the data of ClickHouse, the test binaries and the results
port=${PORT:-19000}
end=${END:-$(date -u +%Y-%m-%dT%H:00:00Z)} # full hour the data ends at
container=querybench-clickhouse
image=$(sed -n 's/.*ClickHouseImage *= "\(.*\)"/\1/p' internal/testutil/containers.go)

# What the version to compare with needs to be measured, and may not have.
harness=(signed_in_server_integration_test.go querybench_clock_test.go querybench_data_test.go querybench_test.go)

build() { # checkout, binary
  (cd "$1" && go test -c -tags 'integration querybench' -o "$2" "./$package")
}

start() { # options of docker run
  docker run -d --rm --name "$container" -p "127.0.0.1:$port:9000" -p "127.0.0.1:$((port + 1)):8123" \
    --ulimit nofile=262144:262144 -v "$work/data:/var/lib/clickhouse" \
    -e CLICKHOUSE_DB=apilens -e CLICKHOUSE_USER=apilens -e CLICKHOUSE_PASSWORD=apilens \
    -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 "$@" "$image" >/dev/null
  for _ in $(seq 120); do
    if curl -fsS "http://127.0.0.1:$((port + 1))/ping" >/dev/null 2>&1; then
      return
    fi
    sleep 1
  done
  docker logs --tail 50 "$container"
  return 1
}

stop() {
  docker stop --timeout 120 "$container" >/dev/null
  # Docker removes the container, and frees its name, a moment after it stopped.
  while docker container inspect "$container" >/dev/null 2>&1; do
    sleep 1
  done
}

step() { # checkout, binary, test, VARIABLE=value...
  local checkout=$1 binary=$2 test=$3
  shift 3
  (cd "$checkout/$package" && env QUERYBENCH_ADDR="127.0.0.1:$port" QUERYBENCH_END="$end" QUERYBENCH_ROWS="$rows" \
    QUERYBENCH_RUNS="$runs" QUERYBENCH_MINUTES="$minutes" "$@" "$binary" -test.run "^$test\$" -test.timeout 180m)
}

cleanup() {
  if docker container inspect "$container" >/dev/null 2>&1; then
    stop || true
  fi
  if [ -d "$work/base" ]; then
    git worktree remove --force "$work/base" || true
  fi
}

mkdir -p "$work/data"
work=$(cd "$work" && pwd)
trap cleanup EXIT
echo "== build"
build "$root" "$work/after.test"
if [ -n "$base" ]; then
  git worktree add --detach "$work/base" "$base"
  cp "${harness[@]/#/$package/}" "$work/base/$package/"
  build "$work/base" "$work/before.test"
fi

echo "== load up to $rows requests ending at $end"
start
step "$root" "$work/after.test" TestQueryBenchLoad
stop
df -h "$work"

start --memory "$memory" --memory-swap "$memory"
if [ -n "$base" ]; then
  echo "== measure $base"
  step "$work/base" "$work/before.test" TestQueryBenchMeasure QUERYBENCH_OUT="$work/before.json"
fi
echo "== measure this checkout"
step "$root" "$work/after.test" TestQueryBenchMeasure QUERYBENCH_OUT="$work/after.json"
if [ -n "$base" ]; then
  echo "== compare"
  step "$root" "$work/after.test" TestQueryBenchCompare QUERYBENCH_BEFORE="$work/before.json" \
    QUERYBENCH_AFTER="$work/after.json" QUERYBENCH_REPORT="$work/report.md"
fi
