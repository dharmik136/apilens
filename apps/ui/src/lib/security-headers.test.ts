import { describe, expect, it } from "vitest";
import { API_POLICY, createNonce, httpsOnly, pagePolicy, securityHeaders } from "./security-headers";

const HTTPS = { publicUrl: "https://apilens.example.com", publicApiUrl: "https://api.example.com", publicIngestUrl: "https://api.example.com" };
const HTTP = { publicUrl: "http://localhost:3000", publicApiUrl: "http://localhost:8080", publicIngestUrl: "http://localhost:8080" };

const headers = (pathname: string, urls = HTTPS) => securityHeaders({ pathname, urls, nonce: "bm9uY2U=", dev: false, extraHosts: [] });
const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `));

describe("createNonce", () => {
  it("is a new value each time, in the form Next reads from the policy", () => {
    const nonces = new Set(Array.from({ length: 50 }, createNonce));
    expect(nonces.size).toBe(50);
    for (const n of nonces) expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});

describe("pagePolicy", () => {
  const policy = pagePolicy({ nonce: "bm9uY2U=", dev: false, extraHosts: [] });

  it("runs only scripts with the nonce, and never inline ones or eval", () => {
    expect(directive(policy, "script-src")).toBe("script-src 'self' 'nonce-bm9uY2U=' 'strict-dynamic'");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("allows inline styles as attributes only", () => {
    expect(directive(policy, "style-src")).toBe("style-src 'self' 'nonce-bm9uY2U='");
    expect(directive(policy, "style-src-attr")).toBe("style-src-attr 'unsafe-inline'");
    expect(policy.match(/unsafe-inline/g)).toHaveLength(1);
  });

  it("starts from nothing and keeps the page out of other sites' frames", () => {
    for (const d of ["default-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]) {
      expect(policy.split("; ")).toContain(d);
    }
  });

  it("lets extra hosts serve images, fonts and requests, never scripts or styles", () => {
    const host = "https://avatars.example.com";
    const extra = pagePolicy({ nonce: "bm9uY2U=", dev: false, extraHosts: [host] });
    const allowed = extra.split("; ").filter((d) => d.includes(host)).map((d) => d.split(" ")[0]);
    expect(allowed).toEqual(["img-src", "font-src", "connect-src"]);
  });
});

describe("securityHeaders", () => {
  it("gives data the policy that allows nothing", () => {
    expect(headers("/api/projects/shop/requests")["Content-Security-Policy"]).toBe(API_POLICY);
    expect(headers("/apix")["Content-Security-Policy"]).toContain("script-src");
  });

  it("sends no referrer from pages whose address can hold a token", () => {
    for (const p of ["/verify", "/auth/callback", "/invite/inv_1", "/unsubscribe/t", "/api/auth/email/verify-link", "/sign-in"]) {
      expect(headers(p)["Referrer-Policy"], p).toBe("no-referrer");
    }
    expect(headers("/project/shop/traffic")["Referrer-Policy"]).toBe("same-origin");
  });

  it("keeps passkeys working", () => {
    const policy = headers("/sign-in")["Permissions-Policy"];
    expect(policy).toContain("publickey-credentials-get=(self)");
    expect(policy).toContain("publickey-credentials-create=(self)");
  });

  it("asks for https only on an install that is on https", () => {
    expect(headers("/sign-in")["Strict-Transport-Security"]).toBe("max-age=31536000");
    expect(headers("/sign-in", HTTP)).not.toHaveProperty("Strict-Transport-Security");
  });
});

describe("httpsOnly", () => {
  it("waits while the same host still serves the API or ingest over http", () => {
    expect(httpsOnly({ ...HTTPS, publicApiUrl: "http://apilens.example.com:8080" })).toBe(false);
    expect(httpsOnly({ ...HTTPS, publicIngestUrl: "http://apilens.example.com:8080" })).toBe(false);
  });

  it("ignores plain http on other hosts, and an address that is not set", () => {
    expect(httpsOnly({ ...HTTPS, publicApiUrl: "http://apilens:8080", publicIngestUrl: "" })).toBe(true);
  });
});
