// The places that say how to send data, rendered as the server renders them: Connect an app (its
// Install step), Project settings → SDK setup, and the dialog that shows a new API key. The
// commands and code have their own tests (lib/connect.test.ts, lib/install.test.ts,
// lib/api-keys.test.ts); these check that they are shown with the install's own ingest URL, and
// that the page asks for that URL when it is not set. The same goes for the API address in the
// new-key dialog's instructions for AI agents (lib/mcp-connect.test.ts).
import { type ReactNode, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RevealKey } from "@/components/project-settings/api-keys";
import { SdkSetup } from "@/components/project-settings/sdk-setup";
import { FRAMEWORKS, connectSnippet } from "@/lib/connect";
import type { CreatedApiKey } from "@/lib/identity";
import { INGEST_URL_MISSING, INGEST_URL_PLACEHOLDER, KEY_PLACEHOLDER } from "@/lib/install";
import { API_URL_MISSING, agentSnippets } from "@/lib/mcp-connect";
import { CapabilitiesProvider } from "@/lib/permissions";
import { ConnectWizard } from "./connect-wizard";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

const INGEST = "https://ingest.example.com";
const API = "https://api.example.com";
const isOtel = (f: { language: string }) => f.language === "go" || f.language === "dotnet";
const IDS = FRAMEWORKS.filter((f) => !isOtel(f)).map((f) => f.id);
const OTEL_IDS = FRAMEWORKS.filter(isOtel).map((f) => f.id);

/** The text of a page, without its markup. */
function shown(page: ReactNode): string {
  return renderToStaticMarkup(createElement(CapabilitiesProvider, { capabilities: { shop: ["project.read"] }, project: "shop" }, page))
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

function wizard(framework: string, ingestUrl: string): string {
  nav.search = `step=install&app=payments-api&env=production&fw=${framework}`;
  return shown(createElement(ConnectWizard, { project: "shop", projectName: "Shop", org: "acme", orgName: "Acme", ingestUrl, appSlugs: [], laterHref: "/project/shop/traffic" }));
}

const NEW_KEY: CreatedApiKey = {
  id: "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
  name: "Production",
  prefix: "apl_live_abcdefg",
  key: "apl_live_abcdefghijklmnop",
  scopes: ["ingest"],
  can_create_apps: true,
  app_ids: null,
  apps_seen: null,
  last_used_at: null,
  created_at: "2026-11-01T10:00:00Z",
  expires_at: null,
  revoked_at: null,
  environments: null,
  allowed_origins: null,
  last_used_ip: null,
  last_used_sdk: null,
  rate_limit_per_minute: null,
  rotated_from: null,
  rotated_to: null,
};

const newKey = (ingestUrl: string, scopes = NEW_KEY.scopes, apiUrl = API) =>
  shown(createElement(RevealKey, { apiKey: { ...NEW_KEY, scopes }, slugs: new Map<string, string>(), ingestUrl, apiUrl, onDone: () => {} }));

const setup = (ingestUrl: string) => shown(createElement(SdkSetup, { project: "shop", projectName: "Shop", load: { apps: [], ingest: null, ingestUrl } }));

describe("Connect an app: Install", () => {
  it.each(IDS)("%s shows its commands and its code with the install's ingest URL", (framework) => {
    const page = wizard(framework, INGEST);
    const s = connectSnippet({ framework, apiKey: KEY_PLACEHOLDER, appName: "payments-api", environment: "production", ingestUrl: INGEST });
    for (const part of [s.install, s.installNote, s.dependency, s.code]) {
      if (part) expect(page).toContain(part);
    }
    expect(page).toContain(`${INGEST}/v1`);
    expect(page).not.toContain(INGEST_URL_PLACEHOLDER);
  });

  it.each(IDS)("%s asks for the ingest URL, above the code, when it is not set", (framework) => {
    const page = wizard(framework, "");
    expect(page).toContain(INGEST_URL_MISSING);
    expect(page.indexOf(`${INGEST_URL_PLACEHOLDER}/v1`)).toBeGreaterThan(page.indexOf(INGEST_URL_MISSING));
  });
});

describe("Connect an app: Install, with OpenTelemetry", () => {
  it.each(OTEL_IDS)("%s shows its commands, its variables with the install's ingest URL, and its code", (framework) => {
    const page = wizard(framework, INGEST);
    const s = connectSnippet({ framework, apiKey: KEY_PLACEHOLDER, appName: "payments-api", environment: "production", ingestUrl: INGEST });
    for (const part of [s.install, s.installNote, s.variables, s.code]) expect(page).toContain(part);
    expect(page).toContain(`${INGEST}/otlp`);
    expect(page).toContain("Waiting for payments-api’s first request");
    expect(page).not.toContain(INGEST_URL_PLACEHOLDER);
  });

  it.each(OTEL_IDS)("%s asks for the ingest URL when it is not set", (framework) => {
    const page = wizard(framework, "");
    expect(page).toContain(INGEST_URL_MISSING);
    expect(page).toContain(`${INGEST_URL_PLACEHOLDER}/otlp`);
  });
});

describe("Project settings: SDK setup", () => {
  it("shows the install's ingest URL", () => {
    const page = setup(INGEST);
    expect(page).toContain(`base_url="${INGEST}/v1"`);
    expect(page).not.toContain(INGEST_URL_PLACEHOLDER);
  });

  it("asks for the ingest URL when it is not set", () => {
    const page = setup("");
    expect(page).toContain("Not set");
    expect(page).toContain(INGEST_URL_MISSING);
    expect(page).toContain(`base_url="${INGEST_URL_PLACEHOLDER}/v1"`);
  });
});

describe("Access → API keys: a new key", () => {
  it("comes with the install's ingest URL", () => {
    const page = newKey(INGEST);
    expect(page).toContain(`export APILENS_API_KEY=${NEW_KEY.key}\nexport APILENS_BASE_URL=${INGEST}/v1\n`);
    expect(page).not.toContain(INGEST_URL_PLACEHOLDER);
  });

  it("asks for the ingest URL, above the lines to copy, when it is not set", () => {
    const page = newKey("");
    expect(page).toContain(INGEST_URL_MISSING);
    expect(page.indexOf(`export APILENS_BASE_URL=${INGEST_URL_PLACEHOLDER}/v1`)).toBeGreaterThan(page.indexOf(INGEST_URL_MISSING));
  });

  it("that can read comes with the instructions for an AI agent", () => {
    const page = newKey(INGEST, ["read"]);
    for (const { code } of agentSnippets(API, NEW_KEY.key)) expect(page).toContain(code);
    expect(page).not.toContain(API_URL_MISSING);
    expect(newKey(INGEST)).not.toContain("Connect an AI agent");
  });

  it("asks for the API address, above the command, when it is not set", () => {
    const page = newKey(INGEST, ["read"], "");
    expect(page).toContain(API_URL_MISSING);
    expect(page.indexOf(agentSnippets("", NEW_KEY.key)[0].code)).toBeGreaterThan(page.indexOf(API_URL_MISSING));
  });
});
