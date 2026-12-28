// The Node.js and Java SDKs are in no public registry, so the pages show how to build them from
// source. This file is the one place that names the repository. It imports nothing, because the CI
// job "sdk-install-commands" loads it with plain Node and runs these exact commands in clean containers.

/** The repository the SDKs are built from; APILENS_LINKS_SDK_SOURCE overrides it at build time, like lib/links.ts. */
export const SDK_SOURCE_URL = process.env.APILENS_LINKS_SDK_SOURCE?.trim() || "https://github.com/dharmik136/apilens.git";

/** The branch of {@link SDK_SOURCE_URL} that holds the SDKs. */
export const SDK_SOURCE_BRANCH = "main-sandbox";

/** Next to the app, not in it, so the checkout is never committed with it. */
const CHECKOUT = "../apilens-src";
const CLONE = `git clone --depth 1 --branch ${SDK_SOURCE_BRANCH} ${SDK_SOURCE_URL} ${CHECKOUT}`;

/** Builds `apilens-js-sdk` and installs it in the app in the current folder. */
export const NODE_INSTALL = [
  CLONE,
  `(cd ${CHECKOUT} && npx --yes pnpm@11 install --frozen-lockfile --filter apilens-js-sdk)`,
  `(cd ${CHECKOUT} && npx --yes pnpm@11 --filter apilens-js-sdk build)`,
  `npm pack ${CHECKOUT}/packages/sdk-typescript`,
  "npm install ./apilens-js-sdk-*.tgz",
].join("\n");

export const NODE_INSTALL_NOTE = "The package isn’t on npm, so this builds it from source. Run it in your app’s folder. It needs git and Node.js 22.13 or later. Commit the .tgz file: your package.json points at it.";

/** Builds the Java SDK into the local Maven repository. */
export const JAVA_INSTALL = [CLONE, `mvn -f ${CHECKOUT}/packages/sdk-java/pom.xml install -DskipTests`].join("\n");

export const JAVA_INSTALL_NOTE = "The SDK isn’t on Maven Central, so this builds it into your local Maven repository. Run it in your app’s folder, and again on each machine that builds the app. It needs git, Maven and JDK 17 or later.";

/** The dependency to add once {@link JAVA_INSTALL} ran. The version is the one in packages/sdk-java/pom.xml. */
export const JAVA_DEPENDENCY = [
  "<dependency>",
  "  <groupId>ai.apilens</groupId>",
  "  <artifactId>apilens-java-sdk</artifactId>",
  "  <version>0.1.0</version>",
  "</dependency>",
].join("\n");
