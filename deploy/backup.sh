#!/bin/sh
# Backs up a running apiLens Compose install into one new folder. apiLens keeps
# running meanwhile.
#
#   ./deploy/backup.sh              into backups/ of this checkout
#   ./deploy/backup.sh /mnt/disk    into another folder
#
# The backup does NOT hold deploy/compose/.env and cannot be restored without
# it: a key in that file decrypts the two-factor secrets and the keys that sign
# people in. Keep a copy of .env somewhere safe, apart from the backups.
#
# deploy/restore.sh puts a backup back.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=deploy/backup-common.sh
. "$root/deploy/backup-common.sh"

usage() {
	cat <<'USAGE'
Backs up a running apiLens (Docker Compose) into one new folder. apiLens keeps running.

Usage: backup.sh [FOLDER]

  FOLDER   where to put the backup (default: backups/ in this checkout)

The backup does not hold deploy/compose/.env and cannot be restored without it.
Keep a copy of that file somewhere safe, apart from the backups.
USAGE
}

part="" ch_file=""

# A failed run leaves neither half a backup nor its copy in the ClickHouse volume.
cleanup() {
	status=$?
	trap - EXIT
	if [ -n "$ch_file" ]; then docker compose exec -T clickhouse rm -f "$ch_file" </dev/null || true; fi
	if [ "$status" != 0 ] && [ -n "$part" ]; then rm -rf "$part"; fi
	exit "$status"
}

main() {
	case "${1:-}" in
	-h | --help) usage; exit 0 ;;
	-*) die "unknown option: $1 (see --help)" ;;
	esac
	[ $# -le 1 ] || die "name one folder (see --help)"

	# Everything written from here on is for this user's eyes only.
	umask 077
	to="${1:-$root/backups}"
	mkdir -p "$to" || die "cannot create $to"
	to=$(cd "$to" && pwd)

	open_install
	[ -f "$env_file" ] || die "no apiLens install here: $env_file is missing"
	for service in postgres clickhouse; do
		[ -n "$(docker compose ps -q --status running "$service")" ] ||
			die "$service is not running. Start apiLens first: cd $compose_dir && docker compose up -d --wait"
	done
	id=$(key_id)

	name="apilens-backup-$(date -u +%Y%m%dT%H%M%SZ)"
	created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
	# The folder gets its real name only once it is complete.
	mkdir "$to/$name.partial" || die "cannot write to $to"
	part="$to/$name.partial"
	trap cleanup EXIT
	trap 'exit 130' INT
	trap 'exit 143' HUP TERM

	# Postgres before ClickHouse: deleting a project clears ClickHouse first and
	# then marks itself done in Postgres. In this order a deletion caught half way
	# is finished after a restore; in the other it would be forgotten.
	say "Saving Postgres"
	pg_schema=$(pg apilens "SELECT max(version_id) FROM goose_db_version") || die "could not read Postgres (see above)"
	for db in apilens spicedb; do
		file="$part/postgres-$db.dump"
		docker compose exec -T postgres pg_dump -U apilens -Fc "$db" </dev/null >"$file" ||
			die "could not save the Postgres database $db (see above)"
		# Read it back to the end: a dump cut short must not pass for a good one.
		docker compose exec -T postgres pg_restore -f /dev/null <"$file" ||
			die "the copy of the Postgres database $db cannot be read back (see above). Is $to full?"
	done

	say "Saving ClickHouse"
	ch_schema=$(ch "SELECT max(version_id) FROM apilens.goose_db_version") || die "could not read ClickHouse (see above)"
	# ClickHouse writes the backup next to its data first. A full disk would stop
	# apiLens, so make sure that it fits, both there and here.
	fits=$(ch "SELECT (SELECT min(free_space) FROM system.disks) > (SELECT 1.1 * sum(bytes_on_disk) FROM system.parts WHERE database = 'apilens')") ||
		die "could not read ClickHouse (see above)"
	[ "$fits" = 1 ] || die "not enough free space on the disk with the ClickHouse data: the backup needs as much again. Free some space, then try again"
	ch_file="/var/lib/clickhouse/backups/$name.tar"
	ch "BACKUP DATABASE apilens TO File('$name.tar')" >/dev/null || die "could not save ClickHouse (see above)"
	size=$(docker compose exec -T clickhouse stat -c %s "$ch_file" </dev/null) || die "could not read the ClickHouse backup (see above)"
	[ "$(df -Pk "$part" | awk 'NR == 2 { print $4 }')" -gt $((size / 1024 + 1024)) ] ||
		die "not enough free space in $to: the ClickHouse data takes $((size / 1048576 + 1)) MB. Free some space or name another folder"
	docker compose exec -T clickhouse cat "$ch_file" </dev/null >"$part/clickhouse.tar" ||
		die "could not copy the ClickHouse backup to $to (see above)"
	[ "$(wc -c <"$part/clickhouse.tar")" -eq "$size" ] || die "the ClickHouse backup did not arrive complete in $to. Try again"

	commit=unknown
	if [ -e "$root/.git" ]; then commit=$(git -C "$root" rev-parse HEAD 2>/dev/null) || commit=unknown; fi
	cat >"$part/manifest" <<MANIFEST
format=1
created=$created
version=$(getenv APILENS_VERSION "$env_file")
commit=$commit
postgres_schema=$pg_schema
clickhouse_schema=$ch_schema
key_id=$id
MANIFEST
	cat >"$part/README.txt" <<README
apiLens backup of $created

THE FILE .env IS NOT IN HERE, AND THIS BACKUP CANNOT BE RESTORED WITHOUT IT.
It is deploy/compose/.env in the apiLens folder. The key in it called
APILENS_IDENTITY__KEY_ENCRYPTION_KEY decrypts the two-factor secrets and the
keys that sign people in. Keep a copy of that file somewhere safe, but not next
to this folder: whoever has both can sign in as anyone.

To restore, on a server with Docker:
  1. Put the saved .env back as deploy/compose/.env in the apiLens folder.
  2. Run ./deploy/restore.sh with the path of this folder.

postgres-apilens.dump   accounts, organizations, projects, API keys, settings
postgres-spicedb.dump   the permissions as SpiceDB stored them, for reference:
                        a restore rebuilds them from postgres-apilens.dump
clickhouse.tar          requests, errors, logs, traces and session replays
manifest                when it was made, and by which version
SHA256SUMS              checksums, which restore.sh checks first
README
	(cd "$part" && sha256 README.txt manifest postgres-apilens.dump postgres-spicedb.dump clickhouse.tar >SHA256SUMS) ||
		die "could not write the checksums to $to"
	mv "$part" "$to/$name" || die "could not finish the backup in $to"
	part=""

	say "Backup finished: $to/$name ($(du -sh "$to/$name" | cut -f 1))"
	printf '\n  %sKeep a copy of %s somewhere safe, apart from the backup.%s\n' "$Y" "$env_file" "$R"
	printf '  It is not in the backup, and the backup cannot be restored without it.\n\n'
	printf '  Copy the folder to another machine: on this disk it does not survive this disk.\n'
	printf '  To restore it: ./deploy/restore.sh %s\n\n' "$to/$name"
	if [ "$(getenv APILENS_REPLAY__STORAGE__BACKEND "$env_file")" = s3 ]; then
		warn "session replays are stored in your S3 bucket, not in this backup: back up the bucket too"
	fi
}

main "$@"
