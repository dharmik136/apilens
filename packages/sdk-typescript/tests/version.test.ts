/** The version the SDK reports is the package's own, in the source and in every built file. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build, type Options } from "tsup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SDK_VERSION } from "../src/client.js";
import tsupConfig from "../tsup.config.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};
const config = tsupConfig as Options;

describe("SDK version", () => {
  it("is the package version", () => {
    expect(SDK_VERSION).toBe(version);
  });

  describe("in the build", () => {
    const outDir = mkdtempSync(join(tmpdir(), "apilens-sdk-build-"));

    beforeAll(async () => {
      await build({ ...config, config: false, dts: false, sourcemap: false, silent: true, outDir });
    }, 60_000);
    afterAll(() => rmSync(outDir, { recursive: true, force: true }));

    const files = (config.entry as string[]).flatMap((entry) => {
      const name = entry.replace(/^src\/(.+)\.ts$/, "$1");
      return [`${name}.js`, `${name}.cjs`];
    });

    it("covers every built file", () => {
      expect(readdirSync(outDir).sort()).toEqual([...files].sort());
    });

    it.each(files)("%s carries the package version", (file) => {
      const code = readFileSync(join(outDir, file), "utf8");
      expect(code).toContain(`SDK_VERSION = ${JSON.stringify(version)}`);
      expect(code).not.toContain("__SDK_VERSION__");
    });
  });
});
