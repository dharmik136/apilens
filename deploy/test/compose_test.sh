#!/usr/bin/env bash
# Checks what compose.yaml refuses and exposes: required and placeholder secrets,
# and the address the ports bind. Needs Docker with Compose v2, jq and openssl;
# starts only Postgres. Usage: deploy/test/compose_test.sh
set -euo pipefail

cd "$(dirname "$0")/../compose"
tmp="$(mktemp -d)"
dc() { docker compose -p apilens-compose-test --env-file "$tmp/env" -f compose.yaml "$@"; }
cleanup() {
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
fail() {
  echo "FAIL: $*" >&2
  [ ! -s "$tmp/out" ] || cat "$tmp/out" >&2
  exit 1
}

secrets=(POSTGRES_PASSWORD CLICKHOUSE_PASSWORD VALKEY_PASSWORD SESSION_SECRET SPICEDB_PRESHARED_KEY)

# filled [KEY=VALUE...] writes .env.example with every secret set, then KEY=VALUE.
filled() {
  cp .env.example "$tmp/env"
  local kv
  for kv in "${secrets[@]/%/=$(openssl rand -hex 32)}" \
    "APILENS_IDENTITY__KEY_ENCRYPTION_KEY=$(openssl rand -base64 32)" "$@"; do
    grep -v "^${kv%%=*}=" "$tmp/env" >"$tmp/env.new"
    echo "$kv" >>"$tmp/env.new"
    mv "$tmp/env.new" "$tmp/env"
  done
}

echo "== .env.example as shipped is refused, naming the variable"
cp .env.example "$tmp/env"
if dc config >"$tmp/out" 2>&1; then fail "an unfilled .env.example was accepted"; fi
grep -qE 'set [A-Z_]+ in \.env' "$tmp/out" || fail "the error does not name a variable"
for k in "${secrets[@]}"; do
  filled "$k="
  if dc config >"$tmp/out" 2>&1; then fail "an empty $k was accepted"; fi
  grep -q "set $k in .env" "$tmp/out" || fail "the error does not name $k"
done

echo "== ports: loopback for a new .env, every interface when the address is unset"
ports() { dc config --format json | jq -c '[.services.apilens, .services.web | .ports[] | [.host_ip, .published]]'; }
filled
[ "$(ports)" = '[["127.0.0.1","8080"],["127.0.0.1","3000"]]' ] || fail "new .env: $(ports)"
grep -v '^APILENS_BIND_ADDR=' "$tmp/env" >"$tmp/env.new" && mv "$tmp/env.new" "$tmp/env"
[ "$(ports)" = '[[null,"8080"],[null,"3000"]]' ] || fail "APILENS_BIND_ADDR unset: $(ports)"

echo "== images: one setting moves both to another registry"
filled APILENS_IMAGE_REGISTRY=registry.example.com/acme APILENS_VERSION=1.2.3
[ "$(dc config --format json | jq -c '[.services.migrate, .services.apilens, .services.web | .image]')" = \
  '["registry.example.com/acme/apilens:1.2.3","registry.example.com/acme/apilens:1.2.3","registry.example.com/acme/web:1.2.3"]' ] ||
  fail "APILENS_IMAGE_REGISTRY does not move every image"

echo "== placeholder secrets: refused on a new install, before Postgres starts"
for k in "${secrets[@]}"; do
  filled "$k=change-me-example-of-at-least-32-characters"
  if dc run --rm -T --quiet-pull check-secrets >"$tmp/out" 2>&1; then fail "a placeholder $k was accepted"; fi
  grep -q "error: placeholder secrets.* $k\$" "$tmp/out" || fail "the error does not name $k"
done
if dc up -d --wait postgres >"$tmp/out" 2>&1; then fail "Postgres started with a placeholder secret"; fi
[ -z "$(dc ps -q --status running)" ] || fail "a service runs after the refusal"

echo "== real secrets start"
filled
dc up -d --wait postgres >"$tmp/out" 2>&1 || fail "Postgres did not start with real secrets"

echo "== an existing install with placeholders keeps starting, with a warning"
dc down >/dev/null 2>&1
filled VALKEY_PASSWORD=change-me-valkey
dc run --rm -T check-secrets >"$tmp/out" 2>&1 || fail "an existing install was refused"
grep -q 'warning: placeholder secrets.* VALKEY_PASSWORD$' "$tmp/out" || fail "no warning naming VALKEY_PASSWORD"
dc up -d --wait postgres >"$tmp/out" 2>&1 || fail "an existing install did not start"

echo "ok"
