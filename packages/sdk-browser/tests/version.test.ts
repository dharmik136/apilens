import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import pkg from "../package.json";

// What the SDK reports is checked against package.json in contract.test.ts.
it("package.json and the release-please manifest name the same version", () => {
  const path = join(process.cwd(), "..", "..", ".release-please-manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  expect(manifest["packages/sdk-browser"]).toBe(pkg.version);
});
