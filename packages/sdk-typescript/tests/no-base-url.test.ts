/**
 * There is no default ingest address. Without `baseUrl` or `APILENS_BASE_URL`
 * the SDK makes no network call, starts no timer and warns once, while the app
 * runs as usual. An address from code or the environment delivers as before.
 */
import { Socket } from "node:net";

import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiLensClient } from "../src/client.js";
import { useApiLens } from "../src/express.js";
import type { ApiLensClientConfig } from "../src/types.js";

const URL_SET = "https://ingest.example.com/v1";
const record = { method: "GET", path: "/orders", status_code: 200, response_time_ms: 1 };
const NAMES = [
  "APILENS_BASE_URL",
  "APILENS_SEND_HEARTBEAT",
  "APILENS_SEND_METADATA",
  "APILENS_CAPTURE_SPANS",
];
const saved: Record<string, string | undefined> = {};
const fetchImpl = vi.fn(async (_url: unknown, _init?: unknown) => new Response("{}", { status: 200 }));
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function resetWarning(): void {
  const state = (globalThis as unknown as Record<symbol, { warned: boolean }>)[Symbol.for("apilens.noBaseUrl")];
  state.warned = false;
}

beforeEach(() => {
  // A production-like environment: nothing switched off, no address set.
  for (const name of NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchImpl);
  resetWarning();
});

afterEach(async () => {
  vi.useRealTimers();
  await ApiLensClient.shutdown();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const name of NAMES) {
    if (saved[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = saved[name];
    }
  }
});

function expectOneWarning(): void {
  expect(logger.error).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(String(logger.warn.mock.calls[0][0])).toMatch(/baseUrl.*APILENS_BASE_URL/);
}

describe("no ingest address", () => {
  const cases: Array<[string, ApiLensClientConfig]> = [
    ["unset", {}],
    ["empty", { baseUrl: "" }],
    ["blank", { baseUrl: "  " }],
    ["undefined", { baseUrl: undefined }],
    ["unset, inline mode", { flushMode: "inline" }],
  ];
  it.each(cases)("%s: no network call, no timer, one warning", async (_name, config) => {
    const connect = vi.spyOn(Socket.prototype, "connect");
    vi.useFakeTimers();
    const client = new ApiLensClient({ apiKey: "k", appId: "orders", logger, ...config });
    client.start();
    expect(vi.getTimerCount()).toBe(0);
    expect(client.isEnabled()).toBe(false);
    expect(client.capture(record)).toBe(false);
    expect(client.reportMetadata(() => ({ routes: [] }))).toBe(false);
    expect(await client.sendMetadata({ routes: [] })).toBe(false);
    expect(await client.sendHeartbeat()).toBe(false);
    expect(await client.flushInline()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();
    await client.handleShutdown();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expectOneWarning();
  });

  it("warns once for many clients", async () => {
    for (let i = 0; i < 3; i += 1) {
      await new ApiLensClient({ apiKey: "k", logger }).handleShutdown();
    }
    expectOneWarning();
  });

  it("does not warn when the SDK is disabled", async () => {
    await new ApiLensClient({ apiKey: "k", enabled: false, logger }).handleShutdown();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("leaves an Express app working", async () => {
    const app = express();
    useApiLens(app, { apiKey: "k", appId: "orders", logger });
    app.get("/orders", (_req, res) => {
      res.json({ ok: true });
    });
    await request(app).get("/orders").expect(200, { ok: true });
    await ApiLensClient.shutdown();
    expect(fetchImpl).not.toHaveBeenCalled();
    expectOneWarning();
  });
});

describe("an ingest address", () => {
  const cases: Array<[string, string | undefined, ApiLensClientConfig]> = [
    ["from code, over the environment", "https://other.example.com/v1", { baseUrl: URL_SET }],
    ["from the environment", URL_SET, {}],
    ["from the environment when the option is empty", URL_SET, { baseUrl: "" }],
  ];
  it.each(cases)("%s delivers", async (_name, env, config) => {
    if (env) {
      process.env.APILENS_BASE_URL = env;
    }
    const client = new ApiLensClient({ apiKey: "k", sendHeartbeat: false, logger, ...config });
    client.capture(record);
    expect(await client.flushAll()).toBe(1);
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([`${URL_SET}/requests`]);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
