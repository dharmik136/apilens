import { readFileSync } from "node:fs";

import { defineConfig } from "tsup";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/express.ts",
    "src/fastify.ts",
    "src/nestjs.ts",
    "src/koa.ts",
    "src/hono.ts",
  ],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  bundle: true,
  platform: "node",
  define: { __SDK_VERSION__: JSON.stringify(pkg.version) },
});
