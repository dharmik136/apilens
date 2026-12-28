# shellcheck shell=sh
# Shared by backup.sh and restore.sh, which set root and source it. Not a command.

# Colours only on a terminal, and never with NO_COLOR.
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
	B=$(printf '\033[1m') Y=$(printf '\033[33m') E=$(printf '\033[31m') R=$(printf '\033[0m')
else
	B='' Y='' E='' R=''
fi

say() { printf '%s==>%s %s\n' "$B" "$R" "$*"; }
warn() { printf '%swarning:%s %s\n' "$Y" "$R" "$*" >&2; }
die() {
	printf '%serror:%s %s\n' "$E" "$R" "$*" >&2
	exit 1
}

# getenv KEY FILE prints KEY's value in FILE (the last one wins, as in Compose).
getenv() { sed -n "s/^$1=//p" "$2" | tail -n 1; }

sha256() {
	if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

# open_install checks Docker and moves to the folder with compose.yaml and .env.
open_install() {
	command -v docker >/dev/null 2>&1 || die "docker is required: install it from https://docs.docker.com/get-docker/"
	docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon: is it running, and may this user use it?"
	docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (the 'docker compose' plugin)"
	compose_dir="$root/deploy/compose"
	env_file="$compose_dir/.env"
	cd "$compose_dir"
}

# key_id identifies the key in .env that decrypts two-factor secrets and
# sign-in keys, without giving the key away: a backup records it, and a restore
# compares it.
key_id() {
	key="${APILENS_IDENTITY__KEY_ENCRYPTION_KEY:-}"
	[ -n "$key" ] || key=$(getenv APILENS_IDENTITY__KEY_ENCRYPTION_KEY "$env_file" | tr -d "\"' \r")
	[ -n "$key" ] || die "APILENS_IDENTITY__KEY_ENCRYPTION_KEY is empty in $env_file"
	printf 'apilens backup %s' "$key" | sha256 | cut -c 1-16
}

# pg DATABASE SQL runs SQL in Postgres and prints the bare result.
pg() {
	docker compose exec -T postgres psql -U apilens -d "$1" -v ON_ERROR_STOP=1 -qAtc "$2" </dev/null
}

# ch SQL [OPTION...] does the same in ClickHouse, whose container knows its own
# password. A large backup may take hours without sending anything.
ch() {
	# shellcheck disable=SC2016 # the container expands it
	docker compose exec -T clickhouse sh -c 'clickhouse-client --user "$CLICKHOUSE_USER" \
		--password "$CLICKHOUSE_PASSWORD" --receive_timeout 86400 "$@"' sh --query "$@" </dev/null
}
