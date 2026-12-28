#!/bin/sh
# apiLens one-step installer: self-hosts apiLens with Docker Compose.
#
#   curl -fsSL https://raw.githubusercontent.com/dharmik136/apilens/main-sandbox/deploy/install.sh | sh
#
# or, from a checkout of the repository:
#
#   ./deploy/install.sh
#
# It downloads the source (unless run from a checkout), writes
# deploy/compose/.env with fresh random secrets, starts the stack and waits
# until it is healthy. Run it again to upgrade: existing secrets are kept.
#
# Options (each also has an environment variable):
#   --dir DIR        where to install (APILENS_DIR, default ./apilens)
#   --ref REF        git branch or tag to install (APILENS_REF, default main-sandbox)
#   --repo OWNER/NAME  GitHub repository to install from (APILENS_REPO, default
#                    dharmik136/apilens). Kept in .env for the next run, with
#                    the image registry: APILENS_IMAGE_REGISTRY, default
#                    ghcr.io/OWNER
#   --email EMAIL    create EMAIL as the first owner and print a sign-in link
#                    (APILENS_EMAIL); no email is sent
#   --org SLUG       organization the first owner gets (APILENS_ORG, default "default")
#   --build          build the images from source instead of pulling them (APILENS_BUILD=1)
#   -h, --help       show this help
#
# Ports: APILENS_WEB_PORT (dashboard, default 3000) and APILENS_INGEST_PORT
# (API and ingest, default 8080) are written to .env on the first install. So is
# APILENS_BIND_ADDR, the host address they listen on: 127.0.0.1 by default, for a
# TLS proxy on this machine; 0.0.0.0 opens them to the network.

# Everything runs inside main, so a download cut short runs nothing.
set -eu

DEFAULT_REPO="dharmik136/apilens"

# Colours only on a terminal, and never with NO_COLOR.
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
	B=$(printf '\033[1m') D=$(printf '\033[2m') G=$(printf '\033[32m') C=$(printf '\033[36m')
	Y=$(printf '\033[33m') E=$(printf '\033[31m') R=$(printf '\033[0m')
else
	B='' D='' G='' C='' Y='' E='' R=''
fi

say() { printf '%s==>%s %s\n' "$B" "$R" "$*"; }
warn() { printf '%swarning:%s %s\n' "$Y" "$R" "$*" >&2; }
die() {
	printf '%serror:%s %s\n' "$E" "$R" "$*" >&2
	exit 1
}

usage() {
	cat <<USAGE
apiLens installer: self-host apiLens with Docker Compose.

Usage: install.sh [--dir DIR] [--ref REF] [--repo OWNER/NAME] [--email EMAIL]
                  [--org SLUG] [--build]

  --dir DIR      where to install (APILENS_DIR, default ./apilens)
  --ref REF      git branch or tag to install (APILENS_REF, default main-sandbox)
  --repo OWNER/NAME  install from this repository (APILENS_REPO, default $DEFAULT_REPO)
  --email EMAIL  create EMAIL as the first owner and print a sign-in link (APILENS_EMAIL)
  --org SLUG     the first owner's organization (APILENS_ORG, default "default")
  --build        build the images from source instead of pulling them (APILENS_BUILD=1)

Ports: APILENS_WEB_PORT (default 3000), APILENS_INGEST_PORT (default 8080).
USAGE
}

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required: $2"; }

# secret prints N random bytes, hex (or base64 with "b64").
secret() {
	if command -v openssl >/dev/null 2>&1; then
		if [ "${2:-}" = b64 ]; then openssl rand -base64 "$1"; else openssl rand -hex "$1"; fi
	elif [ "${2:-}" = b64 ]; then
		head -c "$1" /dev/urandom | base64 | tr -d '\n'
	else
		head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'
	fi
}

# setenv KEY VALUE FILE replaces KEY's line in FILE (no sed -i: it differs on macOS).
setenv() {
	awk -v k="$1" -v v="$2" 'BEGIN { done = 0 }
		index($0, k "=") == 1 { print k "=" v; done = 1; next }
		{ print }
		END { if (!done) print k "=" v }' "$3" >"$3.tmp" && mv "$3.tmp" "$3"
}

# getenv KEY FILE prints KEY's value in FILE (the last one wins, as in Compose).
getenv() { sed -n "s/^$1=//p" "$2" | tail -n 1; }

# registry_of OWNER/NAME prints where images.yml in that repository publishes.
registry_of() { printf 'ghcr.io/%s' "${1%%/*}" | tr '[:upper:]' '[:lower:]'; }

# images_match VERSION COMMIT REGISTRY succeeds when the pulled images were
# built from COMMIT, the commit the files come from. An image Compose does not
# use under its published name (a compose.override.yaml) is not checked.
images_match() {
	for image in apilens web; do
		rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
			"$3/$image:$1" 2>/dev/null) || continue
		if [ -z "$2" ] || [ "$rev" != "$2" ]; then return 1; fi
	done
}

main() {
	dir="${APILENS_DIR:-./apilens}"
	ref="${APILENS_REF:-main-sandbox}"
	repo="${APILENS_REPO:-}"
	email="${APILENS_EMAIL:-}"
	org="${APILENS_ORG:-default}"
	build="${APILENS_BUILD:-0}"
	web_port="${APILENS_WEB_PORT:-3000}"
	ingest_port="${APILENS_INGEST_PORT:-8080}"
	bind="${APILENS_BIND_ADDR:-127.0.0.1}"

	while [ $# -gt 0 ]; do
		case "$1" in
		--dir) dir="${2:?--dir needs a value}"; shift 2 ;;
		--ref) ref="${2:?--ref needs a value}"; shift 2 ;;
		--repo) repo="${2:?--repo needs a value}"; shift 2 ;;
		--email) email="${2:?--email needs a value}"; shift 2 ;;
		--org) org="${2:?--org needs a value}"; shift 2 ;;
		--build) build=1; shift ;;
		-h | --help) usage; exit 0 ;;
		*) die "unknown option: $1 (see --help)" ;;
		esac
	done

	need docker "install Docker from https://docs.docker.com/get-docker/"
	docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon: is it running, and may this user use it?"
	docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (the 'docker compose' plugin)"

	# On a terminal, offer to create the first owner now, before the long part.
	if [ -z "$email" ] && [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
		printf '%sEmail for the first owner%s (Enter to skip and sign up in the browser): ' "$B" "$R"
		read -r email </dev/tty || email=""
	fi
	case "$email" in
	"" | *@*.*) ;;
	*) die "not an email address: $email" ;;
	esac

	case "$repo" in
	"" | ?*/?*) ;;
	*) die "not a GitHub repository (OWNER/NAME): $repo" ;;
	esac

	# Run from a checkout: use it. Otherwise download the source.
	here=$(cd "$(dirname "$0")" 2>/dev/null && pwd) || here=""
	if [ -n "$here" ] && [ -f "$here/compose/compose.yaml" ] && [ -f "$here/docker/Dockerfile" ]; then
		root=$(cd "$here/.." && pwd)
		say "Using the checkout at $root"
		commit=""
		if [ -e "$root/.git" ]; then commit=$(git -C "$root" rev-parse HEAD 2>/dev/null) || commit=""; fi
	else
		need curl "install curl"
		need tar "install tar"
		root="$dir"
		# An install from another repository keeps upgrading from it.
		source_repo="$repo"
		if [ -z "$source_repo" ] && [ -f "$root/deploy/compose/.env" ]; then
			source_repo=$(getenv APILENS_REPO "$root/deploy/compose/.env")
		fi
		source_repo="${source_repo:-$DEFAULT_REPO}"
		if [ -f "$root/deploy/compose/compose.yaml" ]; then
			say "Updating $root to $source_repo at $ref"
		else
			say "Downloading apiLens ($source_repo at $ref, about 45 MB) into $root"
		fi
		mkdir -p "$root"
		root=$(cd "$root" && pwd)
		# To a file first, so a stalled or cut connection is retried instead of
		# leaving a half-unpacked tree; a transfer under 1 KB/s for 30s counts as stalled.
		tgz=$(mktemp "${TMPDIR:-/tmp}/apilens.XXXXXX")
		trap 'rm -f "$tgz"' EXIT
		curl -fSL --retry 5 --retry-delay 2 --speed-limit 1024 --speed-time 30 \
			--progress-bar -o "$tgz" "https://codeload.github.com/$source_repo/tar.gz/$ref" ||
			die "could not download $source_repo at $ref"
		# GitHub's archives name their commit in the tar header.
		commit=$(gzip -dc "$tgz" 2>/dev/null | head -c 1024 | tr '\0' '\n' |
			sed -n 's/^52 comment=\([0-9a-f]\{40\}\)$/\1/p')
		# Look before unpacking over an install: older files (--ref) lack the
		# check-secrets service this script runs.
		top=$(tar -tzf "$tgz" 2>/dev/null | head -n 1)
		[ -n "$top" ] || die "could not unpack the download"
		tar -xzOf "$tgz" "${top%%/*}/deploy/compose/compose.yaml" 2>/dev/null | grep -q '^  check-secrets:' ||
			die "$source_repo at $ref is older than this installer; use the deploy/install.sh in a clone of that version"
		tar -xzf "$tgz" -C "$root" --strip-components=1 || die "could not unpack the download"
		rm -f "$tgz"
	fi

	compose_dir="$root/deploy/compose"
	env_file="$compose_dir/.env"
	cd "$compose_dir"

	if [ -f "$env_file" ]; then
		say "Keeping the secrets in $env_file"
		# Naming another repository moves this install to it, images included.
		if [ -n "$repo" ] && [ "$repo" != "$(getenv APILENS_REPO "$env_file")" ]; then
			say "Installing from $repo from now on"
			setenv APILENS_REPO "$repo" "$env_file"
			setenv APILENS_IMAGE_REGISTRY "${APILENS_IMAGE_REGISTRY:-$(registry_of "$repo")}" "$env_file"
		fi
	else
		say "Writing $env_file with new secrets"
		cp .env.example "$env_file"
		for k in POSTGRES_PASSWORD CLICKHOUSE_PASSWORD VALKEY_PASSWORD SESSION_SECRET SPICEDB_PRESHARED_KEY; do
			setenv "$k" "$(secret 32)" "$env_file"
		done
		setenv APILENS_IDENTITY__KEY_ENCRYPTION_KEY "$(secret 32 b64)" "$env_file"
		setenv APILENS_WEB_PORT "$web_port" "$env_file"
		setenv APILENS_INGEST_PORT "$ingest_port" "$env_file"
		setenv APILENS_BIND_ADDR "$bind" "$env_file"
		repo="${repo:-$DEFAULT_REPO}"
		setenv APILENS_REPO "$repo" "$env_file"
		setenv APILENS_IMAGE_REGISTRY "${APILENS_IMAGE_REGISTRY:-$(registry_of "$repo")}" "$env_file"
		setenv APILENS_PUBLIC_URL "http://localhost:$web_port" "$env_file"
		setenv APILENS_PUBLIC_INGEST_URL "http://localhost:$ingest_port" "$env_file"
		setenv APILENS_IDENTITY__ISSUER "http://localhost:$ingest_port" "$env_file"
	fi
	chmod 600 "$env_file"
	# Read the ports back: a re-run keeps what the first install wrote.
	web_port=$(getenv APILENS_WEB_PORT "$env_file")
	ingest_port=$(getenv APILENS_INGEST_PORT "$env_file")
	bind=$(getenv APILENS_BIND_ADDR "$env_file")

	# Placeholder secrets stop a new install here, before the long part.
	docker compose run --rm -T --quiet-pull check-secrets </dev/null ||
		die "the secrets in $env_file were not accepted (see above)"

	# Prefer the published images; build from source when they cannot be pulled,
	# or when they were built from another commit than the files.
	if [ "$build" != 1 ]; then
		say "Pulling images"
		# Name the services: a bare pull (or --ignore-buildable) skips images
		# that can be built, so it succeeds without them.
		if ! docker compose pull --quiet apilens web >/dev/null 2>&1; then
			warn "could not pull the apiLens images; building them from source (takes a few minutes)"
			build=1
		else
			version="${APILENS_VERSION:-$(getenv APILENS_VERSION "$env_file")}"
			version="${version:-edge}"
			registry="${APILENS_IMAGE_REGISTRY:-$(getenv APILENS_IMAGE_REGISTRY "$env_file")}"
			# Without the variable, compose.yaml falls back to the default registry.
			if images_match "$version" "$commit" "${registry:-$(registry_of "$DEFAULT_REPO")}"; then
				:
			elif [ "$version" = edge ]; then
				warn "the published images were not built from this version of the files; building them from source (takes a few minutes)"
				build=1
			else
				# A version pinned in .env is the operator's choice: keep it.
				warn "the $version images (APILENS_VERSION) were not built from these files; for matching files run the installer with --ref set to the tag of that release, such as v$version"
			fi
		fi
	fi
	if [ "$build" = 1 ]; then
		say "Building and starting apiLens"
		docker compose up -d --wait --build ||
			die "apiLens did not start. See why: cd $compose_dir && docker compose logs"
	else
		say "Starting apiLens"
		docker compose up -d --wait --no-build ||
			die "apiLens did not start. See why: cd $compose_dir && docker compose logs"
	fi

	link=""
	if [ -n "$email" ]; then
		say "Creating $email as owner of \"$org\""
		out=$(docker compose run --rm -T --entrypoint /apilens apilens seed \
			-org-slug="$org" -project-slug="$org" -user-email="$email") ||
			die "could not create the first owner"
		link=$(printf '%s\n' "$out" | tail -n 1 | sed -n 's/.*"magic_link":"\([^"]*\)".*/\1/p' | sed 's/\\u0026/\&/g')
		key=$(printf '%s\n' "$out" | tail -n 1 | sed -n 's/.*"api_key":"\([^"]*\)".*/\1/p')
	fi

	# The summary: where to go, how to sign in, where the secrets are.
	short() { case "$1" in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
	cdir=$(short "$compose_dir")
	cenv=$(short "$env_file")
	section() { printf '\n  %s%s%s\n' "$B" "$1" "$R"; }
	row() { printf '    %s%-10s%s %s\n' "$D" "$1" "$R" "$2"; }

	printf '\n  %s✔ apiLens is ready%s\n' "$G$B" "$R"
	printf '  %sFolder  %s%s   %s(run the commands below in it)%s\n' "$D" "$R" "$cdir" "$D" "$R"

	section "Open the dashboard"
	printf '    %shttp://localhost:%s%s\n' "$C" "$web_port" "$R"
	case "$bind" in
	127.* | "[::1]")
		row "Network" "this machine only; put a TLS proxy in front to share it, or set"
		row "" "APILENS_BIND_ADDR=0.0.0.0 in .env and run: docker compose up -d"
		;;
	"" | 0.0.0.0 | "[::]")
		row "Network" "${Y}open on every network interface, without TLS.$R With a TLS proxy on"
		row "" "this machine, set APILENS_BIND_ADDR=127.0.0.1 in .env and run:"
		row "" "docker compose up -d"
		;;
	esac

	section "Sign in"
	if [ -n "$link" ]; then
		row "Email" "$email"
		row "Link" "$C$link$R"
		row "" "${D}opens once, within 15 minutes$R"
	else
		row "Account" "Create one in the dashboard with your email."
		row "Code" "No email is sent until SMTP is set up; read the 6-digit code with:"
		row "" "${C}docker compose logs apilens | grep -i \"not delivered\"$R"
	fi
	row "Password" "none: apiLens signs in with an email code, a link or a passkey"
	if [ -n "$link" ]; then
		row "New link" "${C}docker compose run --rm --entrypoint /apilens apilens \\$R"
		row "" "${C}  user magic-link -email=$email$R"
	fi

	section "Send data"
	if [ -n "${key:-}" ]; then
		row "API key" "$key"
	else
		row "API key" "create one in the dashboard: Access → API keys"
	fi
	row "Ingest" "http://localhost:$ingest_port/v1   ${D}OpenTelemetry: /otlp$R"

	section "Passwords and secrets"
	row "File" "$cenv   ${D}only you can read it$R"
	row "Holds" "POSTGRES_PASSWORD, CLICKHOUSE_PASSWORD, VALKEY_PASSWORD,"
	row "" "SESSION_SECRET, SPICEDB_PRESHARED_KEY,"
	row "" "APILENS_IDENTITY__KEY_ENCRYPTION_KEY"
	row "Show" "${C}grep -E 'PASSWORD|SECRET|_KEY=' .env$R"
	row "" "${Y}Back it up with your data: losing it signs everyone out.$R"

	section "Manage"
	row "Status" "docker compose ps"
	row "Logs" "docker compose logs -f apilens"
	row "Stop" "docker compose down        ${D}data is kept; down -v deletes it$R"
	row "Upgrade" "run the installer again    ${D}secrets and data are kept$R"
	row "Docs" "https://github.com/$DEFAULT_REPO/blob/main-sandbox/deploy/README.md"
	printf '\n'
}

main "$@"
