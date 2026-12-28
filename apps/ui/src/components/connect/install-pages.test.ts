// The two pages that say how to send data, rendered as the server renders them: Connect an app (its
// Install step) and Project settings → SDK setup. The commands and code have their own tests
// (lib/connect.test.ts, lib/install.test.ts); these check that the pages show them with the
// install's own ingest URL, and ask for that URL when it is not set.
import { type ReactNode, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SdkSetup } from "@/components/project-settings/sdk-setup";
import { FRAMEWORKS, connectSnippet } from "@/lib/connect";
import { INGEST_URL_MISSING, INGEST_URL_PLACEHOLDER, KEY_PLACEHOLDER } from "@/lib/install";
import { CapabilitiesProvider } from "@/lib/permissions";
import { ConnectWizard } from "./connect-wizard";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

const INGEST = "https://ingest.example.com";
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

  it.each(IDS)("%s asks for the ingest URL when it is not set", (framework) => {
    const page = wizard(framework, "");
    expect(page).toContain(INGEST_URL_MISSING);
    expect(page).toContain(`${INGEST_URL_PLACEHOLDER}/v1`);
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
