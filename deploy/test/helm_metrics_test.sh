#!/usr/bin/env bash
# Checks that the chart serves /metrics on the role pods' admin port only, that no
# Service or Ingress has that port, and that pprof is off. Needs helm.
# Usage: deploy/test/helm_metrics_test.sh
set -euo pipefail

cd "$(dirname "$0")/../helm/apilens"
fail() {
  echo "FAIL (${args:-defaults}): $*" >&2
  exit 1
}

# render ARGS... renders the chart into $out, with an ingress for both hosts.
render() {
  args="$*"
  out="$(helm template t . --set image.tag=1.2.3 --set web.image.tag=1.2.3 --set ingress.enabled=true \
    --set ingress.ingestHost=api.example.com --set ingress.webHost=app.example.com "$@")"
}
# has N LINE checks that $out has LINE, whatever its indentation, N times.
has() {
  local got
  got="$(printf '%s\n' "$out" | sed 's/^ *//' | grep -cxF -- "$2" || true)"
  [ "$got" = "$1" ] || fail "$got lines '$2', want $1"
}
# not_exposed checks that no Service or Ingress has the admin port, by number or name.
not_exposed() {
  local routes
  routes="$(awk 'BEGIN { RS = "\n---\n" } /\nkind: (Service|Ingress)\n/' <<<"$out")"
  grep -qx 'kind: Service' <<<"$routes" || fail "no Service to check"
  grep -qx 'kind: Ingress' <<<"$routes" || fail "no Ingress to check"
  if grep -nwE '9090|admin' <<<"$routes" >&2; then fail "a Service or Ingress has the admin port"; fi
}

echo "== defaults: metrics on the admin port, not on 8080, and no pprof"
render
has 1 'APILENS_SERVER__ADMIN_ADDR: ":9090"'
has 1 'APILENS_SERVER__PUBLIC_METRICS: "false"'
has 1 'APILENS_SERVER__PPROF: "false"'
has 1 '- name: admin'
has 1 'containerPort: 9090'
has 1 'prometheus.io/port: "9090"'
not_exposed
defaults="$out"

echo "== helm upgrade --reuse-values from a chart without these keys: the same"
render --set metrics.adminPort=null --set metrics.public=null --set metrics.pprof=null
[ "$out" = "$defaults" ] || fail "differs from the defaults"

echo "== split roles, with the in-chart SpiceDB"
render -f ci/split-roles-values.yaml
has 3 '- name: admin'
not_exposed

echo "== pprof on"
render --set metrics.pprof=true
has 1 'APILENS_SERVER__PPROF: "true"'
not_exposed

echo "== admin port off"
render --set metrics.adminPort=0
has 1 'APILENS_SERVER__ADMIN_ADDR: ""'
has 0 '- name: admin'
has 0 'prometheus.io/scrape: "true"'

echo "ok"
