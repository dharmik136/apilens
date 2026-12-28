#!/usr/bin/env bash
# Runs the Node.js or Java install commands the dashboard prints (src/lib/sdk-source.ts), unchanged,
# in a clean container, then uses the installed SDK. git serves the source repository's URL from
# this checkout, so the commit under test is what gets built; that the real URL and branch exist is
# checked separately. Needs docker and Node.js 22.6+. Usage: check-install-commands.sh node|java
set -euo pipefail

language="${1:?usage: check-install-commands.sh node|java}"
root="$(cd "$(dirname "$0")/../../.." && pwd)"
NODE_IMAGE="node:22-bookworm@sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63"
MAVEN_IMAGE="maven:3-eclipse-temurin-17@sha256:82f665df438fc87e2e50e7d04c347f3574125fceb384b7864942ecfffd3113d1"

printed() {
  (cd "$root" && node --experimental-strip-types --no-warnings --input-type=module \
    -e 'const s = await import("./apps/ui/src/lib/sdk-source.ts"); console.log(s[process.argv[1]]);' "$1")
}

url="$(printed SDK_SOURCE_URL)"
branch="$(printed SDK_SOURCE_BRANCH)"
git ls-remote --exit-code --heads "$url" "$branch"

case "$language" in
  node)
    image="$NODE_IMAGE"
    install="$(printed NODE_INSTALL)"
    before='npm init -y >/dev/null'
    after='node -e "if (typeof require(\"apilens-js-sdk\").useApiLens !== \"function\") process.exit(1)"
node --input-type=module -e "await import(\"apilens-js-sdk\")"'
    ;;
  java)
    image="$MAVEN_IMAGE"
    install="$(printed JAVA_INSTALL)"
    before="mkdir -p src/main/java
cat >src/main/java/App.java <<'APP'
class App {
  Object config = ai.apilens.ApiLensConfig.builder().apiKey(\"k\").build();
}
APP
cat >pom.xml <<'POM'
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>app</artifactId>
  <version>1</version>
  <properties><maven.compiler.release>17</maven.compiler.release></properties>
  <dependencies>
$(printed JAVA_DEPENDENCY)
  </dependencies>
</project>
POM"
    after='mvn -B -q compile'
    ;;
  *)
    echo "unknown language: $language" >&2
    exit 2
    ;;
esac

echo "Running:"
echo "$install"
# Passed as an argument, not on stdin, which npm could read from.
script="$(cat <<EOS
set -euo pipefail
git config --global --add safe.directory '*'
git -c init.defaultBranch=$branch init -q --bare /source.git
git -C /source.git fetch -q --depth 1 file:///checkout HEAD:refs/heads/$branch
git config --global url."file:///source.git".insteadOf "$url"
mkdir -p /work/app
cd /work/app
$before
$install
$after
EOS
)"
docker run --rm -v "$root:/checkout:ro" "$image" bash -c "$script"
echo "The printed $language commands work."
