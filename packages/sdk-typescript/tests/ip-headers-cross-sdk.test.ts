// The cross-SDK table of captured headers under the client IP options: header
// names and values, and what every SDK must send for them without a client IP
// (`no_ip`) and with an anonymised one (`anonymized`). The canonical copy is
// testdata/privacy/ip_headers.json. Every SDK checks all the copies, so a
// change to one SDK fails until the others follow.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it } from "vitest";

import { resolveIpPolicy, type IpOptions } from "../src/ip.js";
import { serializeHeaders } from "../src/sanitize.js";

interface Case {
  header: string;
  value: string;
  no_ip: string;
  anonymized: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..", "..");
const CANONICAL_PATH = join(ROOT, "testdata", "privacy", "ip_headers.json");
const COPIES = [
  "packages/sdk-python/tests/data/ip_headers.json",
  "packages/sdk-typescript/tests/data/ip_headers.json",
  "packages/sdk-java/src/test/resources/ip_headers.json",
];
const cases = (JSON.parse(readFileSync(join(here, "data", "ip_headers.json"), "utf8")) as { cases: Case[] }).cases;

describe("cross-SDK table of headers that carry an address", () => {
  beforeEach(() => {
    delete process.env.APILENS_CAPTURE_IP;
    delete process.env.APILENS_ANONYMIZE_IP;
  });

  for (const copy of COPIES) {
    it.skipIf(!existsSync(CANONICAL_PATH))(`${copy} is the canonical one`, () => {
      expect(readFileSync(join(ROOT, copy)).equals(readFileSync(CANONICAL_PATH))).toBe(true);
    });
  }

  for (const c of cases) {
    it(`sends the expected value: ${c.header}: ${c.value}`, () => {
      const send = (options: IpOptions): unknown =>
        JSON.parse(serializeHeaders({ [c.header]: c.value }, { ipPolicy: resolveIpPolicy(options) }));
      const name = c.header.toLowerCase();
      expect(send({})).toEqual({ [name]: c.value });
      expect(send({ captureIp: false })).toEqual({ [name]: c.no_ip });
      expect(send({ anonymizeIp: true })).toEqual({ [name]: c.anonymized });
      expect(send({ captureIp: false, anonymizeIp: true })).toEqual({ [name]: c.no_ip });
    });
  }
});
