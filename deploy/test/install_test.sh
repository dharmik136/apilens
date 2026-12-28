#!/usr/bin/env bash
# Runs deploy/install.sh with a fake `docker` and `curl`, so it needs neither
# Docker nor the network. Needs git. Usage: deploy/test/install_test.sh
# INSTALL_SH=dash (or another shell) picks the shell the installer runs in.
set -euo pipefail

deploy="$(cd "$(dirname "$0")/.." && pwd)"
sh="${INSTALL_SH:-sh}"
# What an install without options comes from.
default=dharmik136/apilens
registry="ghcr.io/${default%%/*}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
unset APILENS_DIR APILENS_REF APILENS_REPO APILENS_EMAIL APILENS_ORG APILENS_BUILD APILENS_VERSION \
  APILENS_IMAGE_REGISTRY APILENS_BIND_ADDR APILENS_WEB_PORT APILENS_INGEST_PORT

mkdir "$tmp/bin"
cat >"$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
echo "docker $*" >>"$FAKE_LOG"
case "$*" in
"compose run "*check-secrets*) exit "${FAKE_SECRETS:-0}" ;;
"compose pull "*) exit "${FAKE_PULL:-0}" ;;
"image inspect "*/apilens:*) echo "$FAKE_REV_API" ;;
"image inspect "*/web:*) echo "$FAKE_REV_WEB" ;;
esac
FAKE
cat >"$tmp/bin/curl" <<'FAKE'
#!/usr/bin/env bash
echo "curl ${*: -1}" >>"$FAKE_LOG"
while [ $# -gt 0 ]; do
  if [ "$1" = -o ]; then cp "$FAKE_TARBALL" "$2"; fi
  shift
done
FAKE
chmod +x "$tmp/bin/docker" "$tmp/bin/curl"

# The "repository": this deploy/ folder, committed.
repo="$tmp/repo"
mkdir -p "$repo/deploy/compose" "$repo/deploy/docker"
cp "$deploy/install.sh" "$repo/deploy/"
cp "$deploy/compose/compose.yaml" "$deploy/compose/.env.example" "$repo/deploy/compose/"
cp "$deploy/docker/Dockerfile" "$repo/deploy/docker/"
git -C "$repo" init -q
git -C "$repo" add -A
git -C "$repo" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm init
head="$(git -C "$repo" rev-parse HEAD)"
git -C "$repo" archive --format=tar.gz --prefix=apilens/ -o "$tmp/src.tgz" HEAD
other=0123456789abcdef0123456789abcdef01234567

passed=0
failed=0
ok() {
  if "${@:2}"; then passed=$((passed + 1)); else
    failed=$((failed + 1))
    echo "FAIL: $1"
    sed 's/^/    /' "$tmp/log" "$tmp/out"
  fi
}
ran() { grep -qF -- "$1" "$tmp/log"; }
said() { grep -qF -- "$1" "$tmp/out"; }
not() { ! "$@"; }
envline() { grep -qxF -- "$1" "$env_file"; }

# checkout [VAR=value...] installs from a fresh copy of the repository.
checkout() {
  root="$(mktemp -d "$tmp/checkout.XXXX")"
  cp -R "$repo/." "$root/"
  env_file="$root/deploy/compose/.env"
  again "$@"
}
# again [VAR=value...] re-runs the installer in the same checkout.
again() {
  : >"$tmp/log"
  status=0
  env PATH="$tmp/bin:$PATH" FAKE_LOG="$tmp/log" FAKE_REV_API="$head" FAKE_REV_WEB="$head" "$@" \
    "$sh" "$root/deploy/install.sh" </dev/null >"$tmp/out" 2>&1 || status=$?
}
# piped DIR [VAR=value...] installs the way `curl ... | sh` does.
piped() {
  root="$1"
  env_file="$root/deploy/compose/.env"
  : >"$tmp/log"
  status=0
  (cd "$tmp" && env PATH="$tmp/bin:$PATH" FAKE_LOG="$tmp/log" FAKE_TARBALL="$tmp/src.tgz" APILENS_DIR="$root" \
    FAKE_REV_API="$head" FAKE_REV_WEB="$head" "${@:2}" "$sh" <"$deploy/install.sh") >"$tmp/out" 2>&1 || status=$?
}

# Images and files from the same commit: the published images run.
checkout
ok "matching images: succeeds" test "$status" = 0
ok "matching images: not built" ran "up -d --wait --no-build"
ok "new install: loopback" envline "APILENS_BIND_ADDR=127.0.0.1"
ok "new install: says it is local" said "this machine only"
ok "new install: no placeholder left" not grep -q change-me "$env_file"
ok "new install: checks the secrets" ran "check-secrets"
ok "new install: default source" envline "APILENS_REPO=$default"
ok "new install: default registry" envline "APILENS_IMAGE_REGISTRY=$registry"

# Images from another commit: built from the files instead.
for v in FAKE_REV_API FAKE_REV_WEB; do
  for rev in "$other" ""; do
    checkout "$v=$rev"
    ok "mismatch $v='$rev': built" ran "up -d --wait --build"
    ok "mismatch $v='$rev': warns" said "were not built from this version of the files"
  done
done

checkout FAKE_PULL=1
ok "images that cannot be pulled: built" ran "up -d --wait --build"

# A version pinned in an existing .env keeps running, with a warning.
checkout
sed -i.bak 's/^APILENS_VERSION=.*/APILENS_VERSION=2.0.0/' "$env_file"
again FAKE_REV_API="$other"
ok "pinned mismatch: succeeds" test "$status" = 0
ok "pinned mismatch: image kept" ran "up -d --wait --no-build"
ok "pinned mismatch: names the fix" said "--ref"

# An .env from before APILENS_BIND_ADDR: untouched, ports stay as they were.
checkout
grep -vE '^APILENS_(BIND_ADDR|REPO|IMAGE_REGISTRY)=' "$env_file" >"$tmp/old.env"
cp "$tmp/old.env" "$env_file"
again
ok "existing install: .env untouched" cmp -s "$tmp/old.env" "$env_file"
ok "existing install: told about open ports" said "open on every network interface"
ok "existing install: checks the default images" ran "$registry/apilens:edge"

checkout APILENS_BIND_ADDR=0.0.0.0
ok "APILENS_BIND_ADDR is written" envline "APILENS_BIND_ADDR=0.0.0.0"

# Refused secrets stop the install before anything is pulled or started.
checkout FAKE_SECRETS=1
ok "refused secrets: fails" test "$status" != 0
ok "refused secrets: nothing pulled" not ran "compose pull"
ok "refused secrets: nothing started" not ran "compose up"

# Downloaded source: the commit comes from the archive.
piped "$tmp/dl"
ok "download: succeeds" test "$status" = 0
ok "download: default repository" ran "https://codeload.github.com/$default/tar.gz/main-sandbox"
ok "download: matching images run" ran "up -d --wait --no-build"
piped "$tmp/dl" FAKE_REV_WEB="$other"
ok "download: mismatched images are built" ran "up -d --wait --build"

# Files from before the check-secrets service: refused by name, before they
# replace anything.
old="$tmp/old-src"
cp -R "$repo" "$old"
printf 'services: {}\n' >"$old/deploy/compose/compose.yaml"
git -C "$old" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qam old
git -C "$old" archive --format=tar.gz --prefix=apilens-old/ -o "$tmp/old.tgz" HEAD
cp "$tmp/dl/deploy/compose/compose.yaml" "$tmp/before.yaml"
piped "$tmp/dl" FAKE_TARBALL="$tmp/old.tgz" APILENS_REF=old
ok "older files: fails" test "$status" != 0
ok "older files: says why" said "at old is older than this installer"
ok "older files: the install is untouched" cmp -s "$tmp/before.yaml" "$tmp/dl/deploy/compose/compose.yaml"
ok "older files: nothing started" not ran "compose up"
echo "not an archive" >"$tmp/broken.tgz"
piped "$tmp/dl" FAKE_TARBALL="$tmp/broken.tgz"
ok "broken download: fails" test "$status" != 0
ok "broken download: says why" said "could not unpack the download"

# A fork: its source, its registry, and the next plain run stays on it.
piped "$tmp/fork" APILENS_REPO=Acme/lens
ok "fork: downloads the fork" ran "https://codeload.github.com/Acme/lens/tar.gz/"
ok "fork: repository kept" envline "APILENS_REPO=Acme/lens"
ok "fork: registry follows" envline "APILENS_IMAGE_REGISTRY=ghcr.io/acme"
ok "fork: checks its images" ran "ghcr.io/acme/apilens:edge"
piped "$tmp/fork"
ok "fork: a plain re-run stays on it" ran "https://codeload.github.com/Acme/lens/tar.gz/"
piped "$tmp/dl" APILENS_REPO=acme/lens
ok "moved to a fork: repository" envline "APILENS_REPO=acme/lens"
ok "moved to a fork: registry" envline "APILENS_IMAGE_REGISTRY=ghcr.io/acme"
piped "$tmp/bad" APILENS_REPO=lens
ok "a repository without an owner is refused" test "$status" != 0

# Every file that names the default agrees, and so does every documented command.
"$sh" "$deploy/install.sh" --help >"$tmp/out" 2>&1
ok "--help: default repository" said "default $default)"
ok ".env.example: default repository" grep -qx "APILENS_REPO=$default" "$deploy/compose/.env.example"
ok ".env.example: default registry" grep -qx "APILENS_IMAGE_REGISTRY=$registry" "$deploy/compose/.env.example"
ok "compose.yaml: default registry" test "$(grep -o 'APILENS_IMAGE_REGISTRY:-[^}]*' "$deploy/compose/compose.yaml" | sort -u)" = \
  "APILENS_IMAGE_REGISTRY:-$registry"
ok "Helm chart: default registry" grep -qx "imageRegistry: $registry" "$deploy/helm/apilens/values.yaml"
for f in README.md deploy/README.md deploy/install.sh apps/docs/next.config.mjs \
  "apps/docs/content/(docs)/(self-host)/self-host/install.mdx"; do
  urls="$(grep -oE 'https://[^ "`)]*/install\.sh' "$deploy/../$f" | grep -vE '<owner>|/blob/' | sort -u || true)"
  ok "$f: downloads the installer of $default" test "$urls" = \
    "https://raw.githubusercontent.com/$default/main-sandbox/deploy/install.sh"
done

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
