import { describe, expect, it } from "vitest";
import { FRAMEWORKS, STILL_WAITING_MS, appSlug, connectQuery, connectSnippet, connectState, connectStateText, frameworksOf, isEnvironmentName, parseConnectParams } from "./connect";
import { INGEST_URL_PLACEHOLDER } from "./install";
import { JAVA_DEPENDENCY, JAVA_INSTALL, NODE_INSTALL } from "./sdk-source";

const ingest = "https://ingest.example.com";
const base = { apiKey: "apl_live_x", appName: "payments-api", environment: "production", ingestUrl: ingest };

describe("appSlug", () => {
  it("follows the edge's normalisation", () => {
    expect(appSlug("payments-api")).toBe("payments-api");
    expect(appSlug("Orders API")).toBe("orders-api");
    expect(appSlug("  my__app  name ")).toBe("my-app-name");
    expect(appSlug("Café!")).toBe("caf");
    expect(appSlug("-lead")).toBe("lead");
  });
  it("is null when nothing usable is left", () => {
    expect(appSlug("")).toBeNull();
    expect(appSlug("!!!")).toBeNull();
    expect(appSlug("   ")).toBeNull();
  });
  it("caps the slug at 63 characters", () => {
    expect(appSlug("a".repeat(80))?.length).toBe(63);
  });
});

describe("isEnvironmentName", () => {
  it("accepts lowercase names", () => {
    expect(isEnvironmentName("production")).toBe(true);
    expect(isEnvironmentName("qa_2")).toBe(true);
  });
  it("refuses empty, capitals and spaces", () => {
    expect(isEnvironmentName("")).toBe(false);
    expect(isEnvironmentName("Prod")).toBe(false);
    expect(isEnvironmentName("my env")).toBe(false);
  });
});

describe("connectSnippet", () => {
  it("has an install line and code for every framework, with the app and environment, and the key only in the environment", () => {
    for (const f of FRAMEWORKS) {
      const s = connectSnippet({ ...base, framework: f.id });
      expect(s.install, f.id).not.toBe("");
      expect(s.file, f.id).not.toBe("");
      expect(s.code, f.id).not.toBe("");
      expect(s.code, f.id).not.toContain("apl_live_x");
      if (s.variables === undefined) {
        expect(s.env, f.id).toBe("export APILENS_API_KEY=apl_live_x");
        expect(s.code, f.id).toContain("APILENS_API_KEY");
      } else {
        // OpenTelemetry: the key is one of the variables it starts with.
        expect(s.env, f.id).toBeUndefined();
        expect(s.variables, f.id).toContain("apl_live_x");
      }
      const settings = s.variables ?? s.code;
      expect(settings, f.id).toContain("payments-api");
      expect(settings, f.id).toContain("production");
    }
  });
  it.each(FRAMEWORKS.map((f) => [f.id, f.language] as const))("%s installs from a place that has the package", (framework, language) => {
    const s = connectSnippet({ ...base, framework });
    if (language === "python") {
      expect(s.install).toBe(`pip install "apilenss[${framework}]"`);
      expect(s.installNote).toBeUndefined();
      return;
    }
    if (language === "go" || language === "dotnet") {
      // OpenTelemetry's own packages, one command per line.
      const command = language === "go" ? /^go get go\.opentelemetry\.io\/[a-z/]+$/ : /^dotnet add package OpenTelemetry\.[A-Za-z.]+$/;
      for (const line of s.install.split("\n")) expect(line).toMatch(command);
      expect(s.installNote).toContain("connects with OpenTelemetry");
      return;
    }
    // Neither npm nor Maven Central has the SDK: build it from source.
    expect(s.install).toBe(language === "node" ? NODE_INSTALL : JAVA_INSTALL);
    expect(s.install).not.toMatch(/npm install apilens-js-sdk/);
    expect(s.installNote).toMatch(/needs git/i);
    expect(s.dependency).toBe(language === "java" ? JAVA_DEPENDENCY : undefined);
  });
  it("uses the FastAPI middleware's env option", () => {
    const s = connectSnippet({ ...base, framework: "fastapi" });
    expect(s.install).toBe('pip install "apilenss[fastapi]"');
    expect(s.code).toContain('env="production"');
    expect(s.code).toContain('api_key=os.environ["APILENS_API_KEY"]');
    expect(s.code.startsWith("import os")).toBe(true);
  });
  it("always names the install's own ingest URL, for every framework", () => {
    const otlp = 'OTEL_EXPORTER_OTLP_ENDPOINT="https://ingest.example.com/otlp"';
    const line: Record<string, string> = { python: 'base_url="https://ingest.example.com/v1"', node: 'baseUrl: "https://ingest.example.com/v1"', java: "apilens.base-url=https://ingest.example.com/v1", go: otlp, dotnet: otlp };
    for (const f of FRAMEWORKS) {
      const want = f.id === "django" ? 'APILENS_BASE_URL = "https://ingest.example.com/v1"' : line[f.language];
      const s = connectSnippet({ ...base, framework: f.id });
      expect(s.variables ?? s.code, f.id).toContain(want);
    }
  });
  it("shows the placeholder when the ingest URL is unknown, never another address", () => {
    for (const f of FRAMEWORKS) {
      const { code, variables } = connectSnippet({ ...base, framework: f.id, ingestUrl: "" });
      expect(`${variables ?? ""}\n${code}`.match(/https?:\/\/[^\s"]+/g), f.id).toEqual([`${INGEST_URL_PLACEHOLDER}/${variables ? "otlp" : "v1"}`]);
    }
  });
  it("quotes values safely", () => {
    expect(connectSnippet({ ...base, framework: "express", appName: 'a"b' }).code).toContain('appId: "a\\"b"');
  });
});

describe("frameworksOf", () => {
  it("lists each language's frameworks", () => {
    expect(frameworksOf("python").map((f) => f.id)).toEqual(["fastapi", "django", "flask", "starlette", "litestar", "blacksheep"]);
    expect(frameworksOf("java").map((f) => f.id)).toEqual(["spring"]);
  });
});

describe("connectState", () => {
  const app = { id: "1", slug: "payments-api", name: "payments-api" };
  it("doesn't call an app that only existed before the step opened connected", () => {
    expect(connectState({ app, connected: false, received: false, rejection: null }, 1000)).toBe("starting");
    expect(connectState({ app, connected: true, received: false, rejection: null }, 1000)).toBe("connected");
  });
  it("starts, then shows the checklist after two minutes", () => {
    expect(connectState(null, 0)).toBe("starting");
    expect(connectState({ app: null, received: false, rejection: null }, STILL_WAITING_MS - 1)).toBe("starting");
    expect(connectState({ app: null, received: false, rejection: null }, STILL_WAITING_MS)).toBe("still-waiting");
  });
  it("is connected once the app exists", () => {
    expect(connectState({ app, received: false, rejection: null }, STILL_WAITING_MS * 2)).toBe("connected");
  });
  it("puts a refusal before connected, and a first request before everything", () => {
    const rejection = { reason: "app_create_forbidden", records: 4 };
    expect(connectState({ app, received: false, rejection }, 0)).toBe("refused");
    expect(connectState({ app, received: true, rejection }, 0)).toBe("received");
  });
  it("words every state", () => {
    expect(connectStateText("starting", "payments-api").message).toBe("Waiting for payments-api to start");
    expect(connectStateText("received", "payments-api").detail).toBe("From payments-api");
  });
  it("asks an OpenTelemetry app for a request, since it sends nothing when it starts", () => {
    expect(connectStateText("starting", "payments-api", true)).toEqual({ message: "Waiting for payments-api’s first request", detail: "Send it one request" });
    expect(connectStateText("received", "payments-api", true)).toEqual(connectStateText("received", "payments-api"));
  });
});

describe("parseConnectParams", () => {
  it("reads a full URL", () => {
    expect(parseConnectParams(new URLSearchParams("step=install&app=payments-api&env=staging&fw=django"))).toEqual({ step: "install", app: "payments-api", environment: "staging", framework: "django" });
  });
  it("falls back for bad or missing parts", () => {
    expect(parseConnectParams({})).toEqual({ step: "app", app: "", environment: "production", framework: "fastapi" });
    expect(parseConnectParams({ step: "nope" }).step).toBe("app");
    expect(parseConnectParams({ env: "Prod Env", fw: "rails" })).toMatchObject({ environment: "production", framework: "fastapi" });
  });
  it("opens step app when a later step has no usable app name", () => {
    expect(parseConnectParams({ step: "install" }).step).toBe("app");
    expect(parseConnectParams({ step: "framework", app: "!!!" }).step).toBe("app");
    expect(parseConnectParams({ step: "framework", app: "Orders API" }).step).toBe("framework");
  });
});

describe("connectQuery", () => {
  it("round-trips through parseConnectParams", () => {
    const p = { step: "install" as const, app: "payments-api", environment: "qa", framework: "express" };
    expect(parseConnectParams(new URLSearchParams(connectQuery(p).slice(1)))).toEqual(p);
  });
  it("leaves the default framework out of step app", () => {
    expect(connectQuery({ step: "app", app: "", environment: "production", framework: "fastapi" })).toBe("?step=app&env=production");
  });
});
