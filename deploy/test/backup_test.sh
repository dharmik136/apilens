#!/usr/bin/env bash
# Proves deploy/backup.sh and deploy/restore.sh on the real stack: back up, lose
# every volume and .env, install on a "new server", restore, then sign in and
# find the same project, permissions and requests.
#
# DELETES the data of the install in this checkout, so it runs in CI only, after
# deploy/install.sh. Needs curl, jq and python3. Usage: CI=true deploy/test/backup_test.sh
set -euo pipefail

[ "${CI:-}" = true ] || {
  echo "this test deletes the data of the install in this checkout: it is for CI" >&2
  exit 1
}
repo="$(cd "$(dirname "$0")/../.." && pwd)"
# pg and ch run SQL in the two databases.
# shellcheck disable=SC1091
. "$repo/deploy/backup-common.sh"
cd "$repo/deploy/compose"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail() {
  echo "FAIL: $*" >&2
  [ ! -s "$tmp/out" ] || cat "$tmp/out" >&2
  exit 1
}

api=http://localhost:8080
email=backup@example.com

# cli ARGS... runs the apilens command line and prints its line of JSON.
cli() { docker compose run --rm --no-deps -T --entrypoint /apilens apilens "$@" </dev/null | tail -n 1; }

# call TOKEN METHOD PATH [JSON] prints the API's answer; an error status fails.
call() {
  curl -sS --fail-with-body -X "$2" ${1:+-H "Authorization: Bearer $1"} \
    -H 'Content-Type: application/json' ${4:+-d "$4"} "$api$3"
}

# totp SECRET prints the code an authenticator app shows now (RFC 6238).
totp() {
  python3 - "$1" <<'PY'
import base64, hashlib, hmac, struct, sys, time
secret = sys.argv[1]
key = base64.b32decode(secret + "=" * (-len(secret) % 8))
mac = hmac.new(key, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
at = mac[-1] & 15
print("%06d" % ((struct.unpack(">I", mac[at : at + 4])[0] & 0x7FFFFFFF) % 10**6))
PY
}

# sign_in EMAIL [SECRET] opens a sign-in link and prints the access token. With
# SECRET the account must ask for a second factor, and gets the code.
sign_in() {
  local link answer
  link=$(cli user magic-link -email="$1" | jq -r .magic_link)
  answer=$(call "" POST /api/v1/auth/email/verify-link "{\"token\":\"${link##*token=}\"}")
  if [ -n "${2:-}" ]; then
    [ "$(jq -r .status <<<"$answer")" = 2fa_required ] || fail "$1 was not asked for a second factor: $answer"
    answer=$(call "" POST /api/v1/auth/2fa/exchange \
      "$(jq -c --arg code "$(totp "$2")" '{pre_auth_token, code: $code}' <<<"$answer")")
  fi
  jq -er .access_token <<<"$answer" || fail "$1 could not sign in: $answer"
}

# send PATH sends one request to the project with its API key.
send() {
  curl -sS --fail-with-body -o "$tmp/out" -H "X-API-Key: $key" -H 'Content-Type: application/json' "$api/v1/requests" -d \
    "{\"requests\":[{\"app_id\":\"$app\",\"environment\":\"production\",\"timestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"method\":\"GET\",\"path\":\"$1\",\"raw_path\":\"$1\",\"status_code\":200,\"response_time_ms\":12.5}]}" ||
    fail "the API key was refused"
}

# What the owner sees: the project with their role in it, and its request log.
project() { call "$token" GET "/api/v1/projects/$slug" | jq -cS '{id, slug, name, role}'; }
requests() { call "$token" GET "/api/v1/requests?project=$slug&range=1h" | jq -cS '.requests | sort_by(.path)'; }
wait_for() {
  for _ in $(seq 30); do
    [ "$(requests | jq length)" != "$1" ] || return 0
    sleep 1
  done
  fail "expected $1 requests, got $(requests)"
}

# Every permission SpiceDB holds, once it has caught up with Postgres.
permissions() {
  for _ in $(seq 30); do
    [ "$(pg apilens "SELECT count(*) FROM outbox WHERE processed_at IS NULL")" != 0 ] || break
    sleep 1
  done
  pg spicedb "SELECT namespace, object_id, relation, userset_namespace, userset_object_id, userset_relation
    FROM relation_tuple WHERE deleted_xid = '9223372036854775807'::xid8 ORDER BY 1, 2, 3, 4, 5, 6"
}

# What a backup or a refused restore must leave alone: the containers and the data.
state() {
  docker compose ps -q | sort | xargs docker inspect -f '{{.Name}} {{.State.StartedAt}}'
  pg apilens "SELECT count(*), max(created_at) FROM users"
  ch "SELECT count(), max(timestamp) FROM apilens.api_requests"
}

# refused TEXT ARGS... checks that restore.sh fails, says TEXT and changes nothing.
refused() {
  local text=$1 before
  shift
  before=$(state)
  if "$repo/deploy/restore.sh" "$@" >"$tmp/out" 2>&1; then fail "not refused: restore.sh $*"; fi
  grep -q "$text" "$tmp/out" || fail "restore.sh $* does not say \"$text\""
  [ "$(state)" = "$before" ] || fail "the refused restore changed something. Before: $before. After: $(state)"
}

echo "== an account with two-factor sign-in, a project with a key, and three requests"
seed=$(cli seed -with-team -user-email="$email")
slug=$(jq -er .project_slug <<<"$seed")
app=$(jq -er .app_slug <<<"$seed")
key=$(jq -er .api_key <<<"$seed")
token=$(sign_in "$email")
# The owner can open the project as soon as SpiceDB has caught up.
for _ in $(seq 30); do
  if project >/dev/null 2>&1; then break; fi
  sleep 1
done
project >/dev/null || fail "the owner cannot open the project that seed created"
setup=$(call "$token" POST /api/v1/auth/2fa/enable)
secret=$(jq -er .secret <<<"$setup")
call "$token" POST /api/v1/auth/2fa/verify \
  "$(jq -c --arg code "$(totp "$secret")" '{pending_id, code: $code}' <<<"$setup")" >/dev/null
for path in /one /two /three; do send "$path"; done
wait_for 3
project_before=$(project)
requests_before=$(requests)
permissions_before=$(permissions)
[ -n "$permissions_before" ] || fail "SpiceDB holds no permissions"

echo "== back up while it runs"
before=$(state)
"$repo/deploy/backup.sh" "$tmp/backups"
[ "$(state)" = "$before" ] || fail "the backup changed something. Before: $before. After: $(state)"
backup=$(echo "$tmp"/backups/*)
[ "$(stat -c %a "$backup" "$backup"/* | sort -u | xargs)" = "600 700" ] || fail "others can read the backup"
if grep -rqF "$(getenv APILENS_IDENTITY__KEY_ENCRYPTION_KEY .env)" "$backup"; then fail "the backup holds the key from .env"; fi
grep -q "CANNOT BE RESTORED WITHOUT IT" "$backup/README.txt" || fail "no note about .env"
[ -z "$(docker compose exec -T clickhouse ls /var/lib/clickhouse/backups)" ] || fail "a copy was left in the ClickHouse volume"

echo "== refused, with nothing changed: a damaged backup, and an install with data"
send /too-late
wait_for 4
cp -r "$backup" "$tmp/damaged"
printf 'damaged' | dd of="$tmp/damaged/clickhouse.tar" bs=1 seek=1000 conv=notrunc status=none
refused "this backup is damaged" "$tmp/damaged"
refused "this backup is damaged" --replace "$tmp/damaged"
refused "this install already has data" "$backup"

echo "== the server is lost, and a new one gets a fresh install"
cp .env "$tmp/saved.env"
docker compose down -v
rm .env
"$repo/deploy/install.sh" --build >"$tmp/out" 2>&1 || fail "install.sh failed"
refused "is not the one this backup needs" "$backup"

echo "== restore with the saved .env"
cp "$tmp/saved.env" .env
"$repo/deploy/restore.sh" "$backup"

echo "== the same permissions, project and requests, with the second factor and the old key"
[ "$(permissions)" = "$permissions_before" ] ||
  fail "other permissions than before: $(diff <(echo "$permissions_before") <(permissions))"
token=$(sign_in "$email" "$secret")
[ "$(project)" = "$project_before" ] || fail "another project: $(project), not $project_before"
[ "$(requests)" = "$requests_before" ] || fail "other requests: $(requests), not $requests_before"
# In the restricted demo project a viewer gets in and a member without a grant does not.
may_open() { call "$(sign_in "$1")" GET /api/v1/projects/payments >"$tmp/out" 2>&1; }
may_open val.viewer@example.com || fail "the viewer lost access"
if may_open mia.member@example.com; then fail "a member without access got in"; fi
send /after
wait_for 4

echo "== --replace goes back to the backup again"
"$repo/deploy/restore.sh" --replace "$backup"
token=$(sign_in "$email" "$secret")
[ "$(requests)" = "$requests_before" ] || fail "other requests: $(requests), not $requests_before"

echo "ok"
