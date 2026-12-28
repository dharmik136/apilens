import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JAVA_DEPENDENCY, JAVA_INSTALL, NODE_INSTALL, SDK_SOURCE_BRANCH, SDK_SOURCE_URL } from "./sdk-source";

const repo = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("build-from-source commands", () => {
  it("clone the one source repository", () => {
    for (const commands of [NODE_INSTALL, JAVA_INSTALL]) {
      expect(commands.split("\n")[0]).toBe(`git clone --depth 1 --branch ${SDK_SOURCE_BRANCH} ${SDK_SOURCE_URL} ../apilens-src`);
    }
    expect(SDK_SOURCE_URL).toBe("https://github.com/dharmik136/apilens.git");
  });

  it("take another repository from APILENS_LINKS_SDK_SOURCE", async () => {
    vi.stubEnv("APILENS_LINKS_SDK_SOURCE", " https://git.example.com/apilens.git ");
    vi.resetModules();
    const source = await import("./sdk-source");
    expect(source.NODE_INSTALL).toContain(" https://git.example.com/apilens.git ../apilens-src");
    expect(source.JAVA_INSTALL).not.toContain("github.com");
  });

  it("name the packages as the SDKs declare them", () => {
    expect(JSON.parse(repo("packages/sdk-typescript/package.json")).name).toBe("apilens-js-sdk");
    expect(NODE_INSTALL).toContain("--filter apilens-js-sdk build");
    const version = repo("packages/sdk-java/pom.xml").match(/<artifactId>apilens-java-sdk<\/artifactId>\s*<version>([^<]+)</)?.[1];
    expect(JAVA_DEPENDENCY).toContain(`<version>${version}</version>`);
  });
});
