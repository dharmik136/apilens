/**
 * Client IP privacy (`captureIp` / `anonymizeIp`). The vectors are those of
 * the Python SDK's tests/test_ip_privacy.py and the Java SDK's IpPrivacyTest.
 */
import "reflect-metadata";

import { Controller, Get, Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";
import Koa from "koa";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CaptureCore } from "../src/capture.js";
import { ApiLensClient, normalizeRecord } from "../src/client.js";
import { useApiLens } from "../src/express.js";
import { instrumentFastify } from "../src/fastify.js";
import { instrumentHono } from "../src/hono.js";
import { anonymizeIp, applyIpPolicy, isIpHeader, resolveIpPolicy, type IpOptions } from "../src/ip.js";
import { instrumentKoa } from "../src/koa.js";
import { ApiLensModule } from "../src/nestjs.js";
import { Redactor, serializeHeaders } from "../src/sanitize.js";
import type { ApiLensExpressConfig } from "../src/types.js";

type Call = { url: string; body: Record<string, any> };

const calls: Call[] = [];
const cleanups: Array<() => unknown> = [];

function config(extra: ApiLensExpressConfig = {}): ApiLensExpressConfig {
  return {
    apiKey: "test-api-key",
    appId: "test-app",
    compress: false,
    logger: {},
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(String(options?.body || "{}")) });
      return new Response(null, { status: 202 });
    },
    ...extra,
  };
}

function sent(path: string, key: string): Array<Record<string, any>> {
  return calls
    .filter((c) => new URL(c.url).pathname === path)
    .flatMap((c) => (c.body[key] || []) as Array<Record<string, any>>);
}

function clearEnv(): void {
  delete process.env.APILENS_CAPTURE_IP;
  delete process.env.APILENS_ANONYMIZE_IP;
}

beforeEach(() => {
  clearEnv();
  calls.length = 0;
});

afterEach(async () => {
  clearEnv();
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
  await ApiLensClient.shutdown();
});

describe("anonymizeIp", () => {
  it.each([
    ["203.0.113.42", "203.0.113.0"],
    ["10.1.2.255", "10.1.2.0"],
    ["203.0.113.0", "203.0.113.0"],
    [" 198.51.100.7 ", "198.51.100.0"],
    ["198.51.100.7:51234", "198.51.100.0"],
  ])("zeroes the last octet of %s", (raw, expected) => {
    expect(anonymizeIp(raw)).toBe(expected);
  });

  it.each([
    ["2001:db8:85a3:8d3:1319:8a2e:370:7348", "2001:db8:85a3::"],
    ["2001:0db8:85a3:ffff::1", "2001:db8:85a3::"],
    ["::1", "::"],
    ["[2001:db8:abcd:12::1]:443", "2001:db8:abcd::"],
    ["fe80::1:2:3:4%eth0", "fe80::"],
    ["::ffff:203.0.113.42", "203.0.113.0"],
    ["::FFFF:CB00:712A", "203.0.113.0"],
    ["0:1:2:3:4:5:6:7", "0:1:2::"],
    ["2001:db8:0:1::1", "2001:db8::"],
  ])("keeps 48 bits of %s", (raw, expected) => {
    expect(anonymizeIp(raw)).toBe(expected);
  });

  it.each([
    "", "   ", "unknown", "not-an-ip", "300.1.2.3", "1.2.3", "2001:db8::zz", "[2001:db8::1", "_hidden",
    "01.2.3.4", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1::2::3", ":::", "::ffff:1.2.3.256",
  ])("drops the invalid %j", (raw) => {
    expect(anonymizeIp(raw)).toBe("");
  });

  it("takes the first entry of a forwarded list", () => {
    expect(anonymizeIp("203.0.113.42, 10.0.0.1, 10.0.0.2")).toBe("203.0.113.0");
    expect(anonymizeIp("2001:db8:1:2::9, 203.0.113.42")).toBe("2001:db8:1::");
  });
});

describe("IP policy", () => {
  const apply = (...options: IpOptions[]): string =>
    applyIpPolicy("203.0.113.42", resolveIpPolicy(...options));

  it("keeps the IP by default", () => {
    expect(apply({})).toBe("203.0.113.42");
  });

  it("captureIp: false drops the IP even when anonymising", () => {
    expect(apply({ captureIp: false })).toBe("");
    expect(apply({ captureIp: false, anonymizeIp: true })).toBe("");
  });

  it.each(["false", "0", " NO ", "off", "disabled"])("APILENS_CAPTURE_IP=%s wins over code", (value) => {
    process.env.APILENS_CAPTURE_IP = value;
    expect(apply({ captureIp: true })).toBe("");
  });

  it.each(["1", "TRUE", "yes", "on", "enabled"])("APILENS_ANONYMIZE_IP=%s wins over code", (value) => {
    process.env.APILENS_ANONYMIZE_IP = value;
    expect(apply({ anonymizeIp: false })).toBe("203.0.113.0");
  });

  it("the environment cannot loosen code", () => {
    process.env.APILENS_CAPTURE_IP = "true";
    process.env.APILENS_ANONYMIZE_IP = "false";
    expect(apply({ captureIp: false })).toBe("");
    expect(apply({ anonymizeIp: true })).toBe("203.0.113.0");
  });

  it("the strictest of several option sets wins", () => {
    expect(apply({ captureIp: true }, { captureIp: false })).toBe("");
    expect(apply({ anonymizeIp: true }, { anonymizeIp: false })).toBe("203.0.113.0");
  });

  it("an unparseable variable throws when the client is created", () => {
    process.env.APILENS_CAPTURE_IP = "maybe";
    expect(() => new ApiLensClient(config())).toThrow(/APILENS_CAPTURE_IP: expected a boolean/);
  });
});

describe("forwarding headers", () => {
  it.each([
    "x-forwarded-for", "forwarded", "x-forwarded", "forwarded-for", "x-original-forwarded-for",
    "x-vercel-forwarded-for", "x-vercel-proxied-for", "x-real-ip", "x-client-ip", "client-ip",
    "x-cluster-client-ip", "cf-connecting-ip", "cf-connecting-ipv6", "cf-pseudo-ipv4", "true-client-ip",
    "fastly-client-ip", "fly-client-ip", "do-connecting-ip", "x-nf-client-connection-ip",
    "x-appengine-user-ip", "x-azure-clientip", "x-azure-socketip", "x-envoy-external-address",
    "cloudfront-viewer-address", "x-remote-addr", "remote_addr", "x-originating-ip",
  ])("recognises %s", (name) => {
    expect(isIpHeader(name)).toBe(true);
  });

  it.each([
    "host", "user-agent", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port", "x-request-id",
    "x-vercel-ip-country", "cf-ipcountry", "x-membership", "x-zip", "content-type",
  ])("leaves %s alone", (name) => {
    expect(isIpHeader(name)).toBe(false);
  });

  const headers = {
    "X-Forwarded-For": ["203.0.113.42, 2001:db8:1:2::9", "unknown"],
    Forwarded: 'for=203.0.113.42;proto=https, for="[2001:db8:1:2::9]:4711"',
    "X-Forwarded-Proto": "https",
  };

  it("are unchanged without a policy, or with the default one", () => {
    const plain = serializeHeaders(headers);
    expect(JSON.parse(plain)["x-forwarded-for"]).toBe("203.0.113.42, 2001:db8:1:2::9, unknown");
    expect(serializeHeaders(headers, { ipPolicy: resolveIpPolicy({}) })).toBe(plain);
  });

  it("are redacted when no IP may be sent", () => {
    expect(JSON.parse(serializeHeaders(headers, { ipPolicy: resolveIpPolicy({ captureIp: false }) }))).toEqual({
      "x-forwarded-for": "[redacted]",
      forwarded: "[redacted]",
      "x-forwarded-proto": "https",
    });
  });

  it("are anonymised entry by entry; what is not an address is redacted", () => {
    expect(JSON.parse(serializeHeaders(headers, { ipPolicy: resolveIpPolicy({ anonymizeIp: true }) }))).toEqual({
      "x-forwarded-for": "203.0.113.0, 2001:db8:1::, [redacted]",
      forwarded: "[redacted], [redacted]",
      "x-forwarded-proto": "https",
    });
  });

  it("stay redacted whole when the app's own pattern names them", () => {
    const out = serializeHeaders(headers, {
      redactor: new Redactor({ headers: ["^x-forwarded-for$"] }),
      ipPolicy: resolveIpPolicy({ anonymizeIp: true }),
    });
    expect(JSON.parse(out)["x-forwarded-for"]).toBe("[redacted]");
  });
});

describe("client", () => {
  it("applies the policy to every record the app queues itself", () => {
    const client = new ApiLensClient(config({ anonymizeIp: true }));
    client.stop();
    const record = {
      method: "GET", path: "/x", status_code: 200, response_time_ms: 1, ip_address: "203.0.113.42",
    };
    client.capture(record);
    client.captureMany([record]);
    client.captureRecord(normalizeRecord(record, "test", "", "test-app"));
    expect(client.queue.map((r) => r.ip_address)).toEqual(["203.0.113.0", "203.0.113.0", "203.0.113.0"]);
  });

  it("an adapter follows the policy of the client it is given", () => {
    const client = new ApiLensClient(config({ captureIp: false }));
    expect(new CaptureCore({ client, captureIp: true }).ipPolicy.captureIp).toBe(false);
  });

  it("the metadata report carries the effective policy", () => {
    process.env.APILENS_ANONYMIZE_IP = "true";
    const core = new CaptureCore(config({ captureIp: false, anonymizeIp: false }));
    expect(core.metadataConfig).toMatchObject({ capture_ip: false, anonymize_ip: true });
  });
});

// ── Every adapter ───────────────────────────────────────────────────────────

/** `GET /fail` through one framework; the handler throws. */
type Send = (headers: Record<string, string>) => Promise<unknown>;

@Controller()
class FailController {
  @Get("fail")
  fail(): never {
    throw new TypeError("card declined");
  }
}

function fail(): never {
  throw new TypeError("card declined");
}

async function nest(adapter: ExpressAdapter | FastifyAdapter, options: ApiLensExpressConfig): Promise<Send> {
  @Module({ imports: [ApiLensModule.forRoot(options)], controllers: [FailController] })
  class AppModule {}
  const app: INestApplication = await NestFactory.create(AppModule, adapter, { logger: false });
  cleanups.push(() => app.close());
  await app.init();
  if (adapter instanceof FastifyAdapter) {
    await adapter.getInstance().ready();
  }
  return async (headers) => request(app.getHttpServer()).get("/fail").set(headers).expect(500);
}

const adapters: Array<[string, (options: ApiLensExpressConfig) => Send | Promise<Send>]> = [
  ["Express", (options) => {
    const app = express();
    useApiLens(app, options);
    app.get("/fail", fail);
    // Answers the error itself, so Express does not print it.
    app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).end();
    });
    return async (headers) => request(app).get("/fail").set(headers).expect(500);
  }],
  ["Fastify", (options) => {
    const app = Fastify();
    cleanups.push(() => app.close());
    instrumentFastify(app, options);
    app.get("/fail", async () => fail());
    return async (headers) => {
      expect((await app.inject({ method: "GET", url: "/fail", headers })).statusCode).toBe(500);
    };
  }],
  ["NestJS on Express", (options) => nest(new ExpressAdapter(), options)],
  ["NestJS on Fastify", (options) => nest(new FastifyAdapter(), options)],
  ["Koa", (options) => {
    const app = new Koa();
    app.silent = true;
    instrumentKoa(app, options);
    app.use(fail);
    return async (headers) => request(app.callback()).get("/fail").set(headers).expect(500);
  }],
  ["Hono", (options) => {
    const app = new Hono();
    instrumentHono(app, options);
    app.get("/fail", fail);
    app.onError((_error, c) => c.text("failed", 500));
    return async (headers) => {
      expect((await app.request("/fail", { headers })).status).toBe(500);
    };
  }],
];

const FORWARDED = {
  "x-forwarded-for": "203.0.113.42, 198.51.100.7",
  forwarded: 'for=203.0.113.42;proto=https;by=198.51.100.7, for="[2001:db8:85a3:8d3::1]:4711"',
  "x-real-ip": "203.0.113.42",
  "cf-connecting-ip": "203.0.113.42",
  "true-client-ip": "2001:db8:85a3:8d3::1",
};
const ADDRESSES = ["203.0.113.42", "198.51.100.7", "2001:db8:85a3:8d3"];

describe.each(adapters)("%s", (_name, start) => {
  beforeEach(() => {
    delete process.env.APILENS_CAPTURE_SPANS;
  });
  afterEach(() => {
    process.env.APILENS_CAPTURE_SPANS = "false";
  });

  /** The one record of a failing request, once its span and error log are sent too. */
  async function record(options: IpOptions, headers: Record<string, string> = FORWARDED): Promise<Record<string, any>> {
    const send = await start(config(options));
    await send(headers);
    await vi.waitFor(async () => {
      await ApiLensClient.getInstance().flushAll();
      expect(sent("/v1/requests", "requests")).toHaveLength(1);
      expect(sent("/v1/traces", "spans")).not.toHaveLength(0);
      expect(sent("/v1/logs", "logs")).not.toHaveLength(0);
    });
    return sent("/v1/requests", "requests")[0];
  }

  it("sends the full IP by default", async () => {
    const out = await record({});
    expect(out.ip_address).toBe("203.0.113.42");
    expect(JSON.parse(out.request_headers)).toMatchObject(FORWARDED);
  });

  it("captureIp: false sends no address in any signal", async () => {
    const out = await record({ captureIp: false });
    expect(out.ip_address).toBe("");
    expect(out.consumer_id).toBe("");
    expect(JSON.parse(out.request_headers)).toMatchObject(
      Object.fromEntries(Object.keys(FORWARDED).map((name) => [name, "[redacted]"])),
    );
    for (const address of ADDRESSES) {
      expect(JSON.stringify(calls)).not.toContain(address);
    }
  });

  it("captureIp: false drops the socket address too", async () => {
    expect((await record({ captureIp: false }, {})).ip_address).toBe("");
  });

  it("anonymizeIp sends only truncated addresses in any signal", async () => {
    const out = await record({ anonymizeIp: true });
    expect(out.ip_address).toBe("203.0.113.0");
    expect(JSON.parse(out.request_headers)).toMatchObject({
      "x-forwarded-for": "203.0.113.0, 198.51.100.0",
      forwarded: "[redacted], [redacted]",
      "x-real-ip": "203.0.113.0",
      "cf-connecting-ip": "203.0.113.0",
      "true-client-ip": "2001:db8:85a3::",
    });
    for (const address of ADDRESSES) {
      expect(JSON.stringify(calls)).not.toContain(address);
    }
  });

  it("APILENS_CAPTURE_IP=false wins over code", async () => {
    process.env.APILENS_CAPTURE_IP = "false";
    const out = await record({ captureIp: true });
    expect(out.ip_address).toBe("");
    expect(JSON.stringify(calls)).not.toContain("203.0.113.42");
  });
});
