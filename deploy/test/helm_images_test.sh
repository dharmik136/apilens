#!/usr/bin/env bash
# Checks the image references the Helm chart renders. Needs helm.
# Usage: deploy/test/helm_images_test.sh
set -euo pipefail

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
chart="$tmp/chart"
cp -R "$(dirname "$0")/../helm/apilens" "$chart"
# app_version V sets the copy's appVersion, as release-please does.
app_version() {
  sed "s/^appVersion: .*/appVersion: \"$1\"/" "$chart/Chart.yaml" >"$tmp/Chart.yaml"
  mv "$tmp/Chart.yaml" "$chart/Chart.yaml"
}
digest="sha256:$(printf 'a%.0s' {1..64})"
fail() {
  echo "FAIL: $*" >&2
  exit 1
}
render() { helm template t "$chart" "$@" 2>&1; }
# images ARGS... prints the project's image references, one of each.
images() { render "$@" | sed -n 's/^ *image: "\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' | sort -u | paste -sd' '; }
expect() {
  local want="$1" got
  shift
  got="$(images "$@")"
  [ "$got" = "$want" ] || fail "helm template $*: got '$got', want '$want'"
}
refused() {
  local names="$1" out
  shift
  if out="$(render "$@")"; then fail "helm template $* did not fail"; fi
  grep -qF "set $names.tag or $names.digest" <<<"$out" || fail "helm template $*: the error does not name $names.tag: $out"
  grep -qF "set imageRegistry" <<<"$out" || fail "helm template $*: the error does not name imageRegistry: $out"
}

# Between releases the chart has a -dev appVersion, which has no image.
app_version 0.1.0-dev
refused image --set web.enabled=false
refused image --set web.image.tag=1.2.3
refused web.image --set image.tag=1.2.3
refused image --set web.enabled=false --set imageRegistry=ghcr.io/acme

expect "ghcr.io/apilens/apilens:1.2.3 ghcr.io/apilens/web:1.2.3" --set image.tag=1.2.3 --set web.image.tag=1.2.3
expect "ghcr.io/apilens/apilens@$digest ghcr.io/apilens/web@$digest" --set image.digest="$digest" --set web.image.digest="$digest"
expect "ghcr.io/apilens/apilens:1.2.3" --set image.tag=1.2.3 --set web.enabled=false

# A fork or mirror: one value moves both images, and leaves other repositories alone.
expect "ghcr.io/acme/apilens:1.2.3 ghcr.io/acme/web:1.2.3" --set imageRegistry=ghcr.io/acme --set image.tag=1.2.3 --set web.image.tag=1.2.3
expect "ghcr.io/acme/web:1.2.3 registry.example.com/lens:1.2.3" --set imageRegistry=ghcr.io/acme \
  --set image.repository=registry.example.com/lens --set image.tag=1.2.3 --set web.image.tag=1.2.3
# Custom repositories keep the appVersion default.
expect "example.com/api:0.1.0-dev example.com/web:0.1.0-dev" --set image.repository=example.com/api --set web.image.repository=example.com/web

# A released chart needs no tag.
app_version 2.0.0
expect "ghcr.io/apilens/apilens:2.0.0 ghcr.io/apilens/web:2.0.0"

echo "ok"
