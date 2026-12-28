#!/bin/sh
# Restores a backup made by deploy/backup.sh into this Compose install, then
# starts apiLens.
#
#   ./deploy/restore.sh backups/apilens-backup-20261228T120000Z
#
# deploy/compose/.env must be the one of the install the backup came from. An
# install that already has data is left alone unless you add --replace, which
# deletes that data.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=deploy/backup-common.sh
. "$root/deploy/backup-common.sh"

usage() {
	cat <<'USAGE'
Restores a backup made by backup.sh into this apiLens install, then starts apiLens.

Usage: restore.sh [--replace] BACKUP

  BACKUP      the backup folder (apilens-backup-...)
  --replace   DELETE the data this install has now. Without it, an install that
              has data is left alone.

Put the .env of the backed-up install at deploy/compose/.env first.
USAGE
}

ch_file=""
cleanup() {
	status=$?
	trap - EXIT
	if [ -n "$ch_file" ]; then docker compose exec -T clickhouse rm -f "$ch_file" </dev/null || true; fi
	exit "$status"
}

# half_way ends a restore that already removed the old data.
half_way() {
	die "the restore stopped half way (see above), so this install is not usable now. The backup is fine: fix the cause, then run $0 --replace $backup"
}

main() {
	replace=0 given=""
	while [ $# -gt 0 ]; do
		case "$1" in
		--replace) replace=1 ;;
		-h | --help) usage; exit 0 ;;
		-*) die "unknown option: $1 (see --help)" ;;
		*)
			[ -z "$given" ] || die "name one backup folder (see --help)"
			given="$1"
			;;
		esac
		shift
	done
	[ -n "$given" ] || die "name the backup folder to restore (see --help)"
	backup=$(cd "$given" 2>/dev/null && pwd) || die "no such folder: $given"

	# Every check comes before the first change.
	say "Checking $backup"
	for file in manifest postgres-apilens.dump clickhouse.tar; do
		grep -q "  $file\$" "$backup/SHA256SUMS" 2>/dev/null ||
			die "not a complete apiLens backup: $backup. Nothing was changed"
	done
	sums=$(cd "$backup" && sha256 -c SHA256SUMS 2>&1) || {
		printf '%s\n' "$sums" | grep -v ': OK$' >&2 || true
		die "this backup is damaged (see above). Nothing was changed. Use another copy of it, or another backup"
	}
	[ "$(getenv format "$backup/manifest")" = 1 ] ||
		die "these files are older than the backup and cannot read it. Nothing was changed. Update apiLens first: run the installer again"
	for store in postgres clickhouse; do
		for file in "$root/internal/migrations/$store"/[0-9]*.sql; do newest=${file##*/}; done
		[ "$(getenv "${store}_schema" "$backup/manifest")" -le "${newest%%_*}" ] ||
			die "this backup comes from a newer apiLens than these files. Nothing was changed. Update apiLens first: run the installer again"
	done

	open_install
	[ -f "$env_file" ] ||
		die "$env_file is missing. It is not in the backup: put the .env of the backed-up install there, then try again"
	id=$(key_id)
	[ "$id" = "$(getenv key_id "$backup/manifest")" ] ||
		die "$env_file is not the one this backup needs: its APILENS_IDENTITY__KEY_ENCRYPTION_KEY is another key, so nobody with two-factor sign-in could get in. Nothing was changed. Put the .env of the backed-up install there, then try again"

	say "Starting Postgres and ClickHouse"
	docker compose up -d --wait postgres clickhouse ||
		die "the databases did not start (see above). Nothing was restored. See why: cd $compose_dir && docker compose logs postgres clickhouse"

	if [ "$replace" != 1 ]; then
		people=0
		migrated=$(pg apilens "SELECT to_regclass('public.organizations') IS NOT NULL") || die "could not read Postgres (see above). Nothing was changed"
		if [ "$migrated" = t ]; then
			people=$(pg apilens "SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM organizations)") ||
				die "could not read Postgres (see above). Nothing was changed"
		fi
		rows=$(ch "SELECT ifNull(sum(total_rows), 0) FROM system.tables WHERE database = 'apilens' AND name != 'goose_db_version'") ||
			die "could not read ClickHouse (see above). Nothing was changed"
		if [ "$people" != 0 ] || [ "$rows" != 0 ]; then
			die "this install already has data ($people accounts and organizations, $rows rows in ClickHouse). Nothing was changed. To DELETE it and restore the backup instead: $0 --replace $backup"
		fi
	fi

	say "Stopping apiLens"
	# Valkey too: it holds only short-lived state, some of it about the old data.
	docker compose stop web apilens spicedb valkey || die "could not stop apiLens (see above). Nothing was changed"
	trap cleanup EXIT
	trap half_way HUP INT TERM

	# postgres-spicedb.dump is not loaded: its rows carry the transaction numbers
	# of the old server, which a new one cannot see. "migrate" rebuilds SpiceDB
	# from the apilens database when apiLens starts, as on every start.
	say "Restoring Postgres"
	for sql in "DROP DATABASE IF EXISTS spicedb WITH (FORCE)" "DROP DATABASE IF EXISTS apilens WITH (FORCE)" "CREATE DATABASE apilens"; do
		pg postgres "$sql" || half_way
	done
	docker compose exec -T postgres pg_restore -U apilens -d apilens --single-transaction --exit-on-error \
		<"$backup/postgres-apilens.dump" || half_way
	# A volume created with another .env still has that one's password.
	# shellcheck disable=SC2016 # the container expands it
	printf '%s\n' "ALTER ROLE apilens PASSWORD :'password'" |
		docker compose exec -T postgres sh -c \
			'psql -U apilens -d postgres -v ON_ERROR_STOP=1 -v password="$POSTGRES_PASSWORD" -q' || half_way

	say "Restoring ClickHouse"
	name="apilens-restore-$(date -u +%Y%m%dT%H%M%SZ).tar"
	ch_file="/var/lib/clickhouse/backups/$name"
	# As the server's own user, which has to read it and to write there later.
	# shellcheck disable=SC2016 # the container expands it
	docker compose exec -T -u clickhouse clickhouse sh -c 'mkdir -p "${1%/*}" && cat >"$1"' sh "$ch_file" \
		<"$backup/clickhouse.tar" || half_way
	ch "DROP DATABASE IF EXISTS apilens SYNC" --max_table_size_to_drop 0 || half_way
	ch "RESTORE DATABASE apilens FROM File('$name')" >/dev/null || half_way

	say "Starting apiLens"
	docker compose up -d --wait ||
		die "the data is restored, but apiLens did not start. See why: cd $compose_dir && docker compose logs"

	created=$(getenv created "$backup/manifest")
	say "Restored: apiLens runs again, as it was at $created"
	printf '\n  Changes made after that moment are gone. API keys revoked and people removed\n'
	printf '  since then have access again: remove them once more.\n\n'
}

main "$@"
