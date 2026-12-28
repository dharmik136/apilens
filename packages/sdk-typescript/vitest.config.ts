import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  define: { __SDK_VERSION__: JSON.stringify(pkg.version) },
  resolve: {
    // Tests get supertest with servers bound to 127.0.0.1; see tests/supertest.ts.
    alias: [{ find: /^supertest$/, replacement: fileURLToPath(new URL("./tests/supertest.ts", import.meta.url)) }],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
  },
});
