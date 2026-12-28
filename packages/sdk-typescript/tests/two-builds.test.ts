import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import express from "express";
import { build } from "tsup";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiLensExpressConfig } from "../src/types.js";

// Every published file is a separate bundle: the ESM and the CJS build of each
// entry point can be loaded into one process and must act as one SDK.
type Main = typeof import("../src/index.js");
type ExpressEntry = typeof import("../src/express.js");
type Call = { url: string; body: Record<string, Array<Record<string, any>>> };

let outDir: string;
let esmMain: Main;
let esmExpress: ExpressEntry;
let cjsExpress: ExpressEntry;
const servers: http.Server[] = [];

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "apilens-two-builds-"));
  await build({
    config: false,
    entry: ["src/index.ts", "src/express.ts"],
    outDir,
    format: ["esm", "cjs"],
    outExtension: ({ format }) => ({ js: format === "esm" ? ".mjs" : ".cjs" }),
    external: [/^@nestjs\//, "rxjs"],
    bundle: true,
    splitting: false,
    platform: "node",
    silent: true,
  });
  const load = (file: string) => import(/* @vite-ignore */ pathToFileURL(join(outDir, file)).href);
  esmMain = await load("index.mjs");
  esmExpress = await load("express.mjs");
  cjsExpress = createRequire(import.meta.url)(join(outDir, "express.cjs"));
}, 60_000);

afterAll(async () => {
  await rm(outDir, { recursive: true, force: true });
});

beforeEach(() => {
  delete process.env.APILENS_CAPTURE_SPANS;
});

afterEach(async () => {
  process.env.APILENS_CAPTURE_SPANS = "false";
  await esmMain.ApiLensClient.shutdown();
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function config(calls: Call[]): ApiLensExpressConfig {
  return {
    apiKey: "test-api-key",
    appId: "checkout",
    batchSize: 1000,
    compress: false,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(String(options?.body || "{}")) });
      return new Response(null, { status: 202 });
    },
  };
}

function sent(calls: Call[], path: string, key: string): Array<Record<string, any>> {
  return calls.filter((c) => new URL(c.url).pathname === path).flatMap((c) => c.body[key] || []);
}

/** An app whose one route calls `downstream` with `fetch`. */
function callingApp(downstream: string): express.Express {
  const app = express();
  app.get("/call", async (_req, res) => {
    await (await fetch(`${downstream}/stock`)).text();
    res.json({ ok: true });
  });
  return app;
}

describe("ESM and CJS builds in one process", () => {
  it("share a client between two apps and record each request once", async () => {
    const calls: Call[] = [];
    const downstream = await listen((_req, res) => res.end("ok"));
    const client = new esmMain.ApiLensClient(config(calls));

    const esmApp = callingApp(downstream);
    expect(esmExpress.useApiLens(esmApp, { client }).apilensClient).toBe(client);
    const cjsApp = callingApp(downstream);
    expect(cjsExpress.useApiLens(cjsApp, { client }).apilensClient).toBe(client);

    // Not `fetch`: its undici events are what is being counted.
    for (const app of [esmApp, cjsApp]) {
      const url = await listen(app);
      await new Promise<void>((resolve, reject) => {
        http.get(`${url}/call`, (res) => res.resume().on("end", resolve)).on("error", reject);
      });
    }
    await vi.waitFor(() => expect(client.queue).toHaveLength(2));
    await client.flushAll();

    const records = sent(calls, "/v1/requests", "requests");
    const outbound = sent(calls, "/v1/traces", "spans").filter((s) => s.kind === "http");
    expect(records).toHaveLength(2);
    expect(outbound.map((s) => s.parent_span_id).sort()).toEqual(records.map((r) => r.span_id).sort());
    expect(records.map((r) => r.deps[0].calls)).toEqual([1, 1]);
  });

  it("trace a fetch once when a client of one build replaces that of the other", async () => {
    const downstream = await listen((_req, res) => res.end("ok"));
    esmExpress.useApiLens(callingApp(downstream), config([]));
    await esmMain.ApiLensClient.shutdown();

    const calls: Call[] = [];
    const app = callingApp(downstream);
    const client = cjsExpress.useApiLens(app, config(calls)).apilensClient;
    const url = await listen(app);
    await new Promise<void>((resolve, reject) => {
      http.get(`${url}/call`, (res) => res.resume().on("end", resolve)).on("error", reject);
    });
    await vi.waitFor(() => expect(client.queue).toHaveLength(1));
    await client.flushAll();

    expect(sent(calls, "/v1/traces", "spans").filter((s) => s.kind === "http")).toHaveLength(1);
  });

  it("report a connection pool the other build's hooks found", async () => {
    vi.resetModules();
    const client = await import("../src/resources/pools.js");
    vi.resetModules();
    const adapter = await import("../src/resources/pools.js");
    adapter.trackPool({ totalCount: 2, idleCount: 1, waitingCount: 0, options: { max: 10 } }, "pg");
    try {
      expect(new client.PoolsCollector().active()).toBe(true);
    } finally {
      adapter.resetPools();
    }
  });
});
