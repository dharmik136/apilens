// The "Connect an app" wizard (/project/<p>/connect): the frameworks it offers, the install line
// and code it shows for each, and the live status it derives from the connect-status route. Pure,
// so the snippets and the status rules are unit tested (connect.test.ts). Snippets follow the
// setup guides in apps/docs/setup-guides, one per framework.
import { INGEST_URL_PLACEHOLDER, sdkBaseUrl } from "./install";
import { otelVariables } from "./opentelemetry";
import { JAVA_DEPENDENCY, JAVA_INSTALL, JAVA_INSTALL_NOTE, NODE_INSTALL, NODE_INSTALL_NOTE } from "./sdk-source";

export type ConnectLanguage = "python" | "node" | "java" | "go" | "dotnet";

export interface FrameworkOption {
  id: string;
  label: string;
  language: ConnectLanguage;
  /** A mark in components/connect/framework-logo.tsx; frameworks without one show a code icon. */
  logo: string | null;
}

export const CONNECT_LANGUAGES: readonly { id: ConnectLanguage; label: string; logo: string }[] = [
  { id: "python", label: "Python", logo: "python" },
  { id: "node", label: "Node.js", logo: "nodedotjs" },
  { id: "java", label: "Java", logo: "openjdk" },
  { id: "go", label: "Go", logo: "go" },
  { id: "dotnet", label: ".NET", logo: "dotnet" },
];

export const FRAMEWORKS: readonly FrameworkOption[] = [
  { id: "fastapi", label: "FastAPI", language: "python", logo: "fastapi" },
  { id: "django", label: "Django", language: "python", logo: "django" },
  { id: "flask", label: "Flask", language: "python", logo: "flask" },
  { id: "starlette", label: "Starlette", language: "python", logo: null },
  { id: "litestar", label: "Litestar", language: "python", logo: null },
  { id: "blacksheep", label: "BlackSheep", language: "python", logo: null },
  { id: "express", label: "Express", language: "node", logo: "express" },
  { id: "fastify", label: "Fastify", language: "node", logo: "fastify" },
  { id: "nestjs", label: "NestJS", language: "node", logo: "nestjs" },
  { id: "koa", label: "Koa", language: "node", logo: "koa" },
  { id: "hono", label: "Hono", language: "node", logo: "hono" },
  { id: "spring", label: "Spring", language: "java", logo: "spring" },
  { id: "nethttp", label: "net/http", language: "go", logo: "go" },
  { id: "aspnetcore", label: "ASP.NET Core", language: "dotnet", logo: "dotnet" },
];

export const frameworksOf = (language: ConnectLanguage) => FRAMEWORKS.filter((f) => f.language === language);
export const frameworkOf = (id: string) => FRAMEWORKS.find((f) => f.id === id) ?? FRAMEWORKS[0];

/** The environment choices in step 1; "custom" takes a typed name. */
export const ENVIRONMENT_PRESETS = ["production", "staging", "development"] as const;
export const ENVIRONMENT_LABEL: Record<string, string> = { production: "Production", staging: "Staging", development: "Development", custom: "Custom…" };

const MAX_SLUG = 63;

/**
 * The app slug the ingest edge files `name` under (internal/controlplane/apps/normalize.go):
 * lowercase, runs of spaces, `-` and `_` become one dash, other characters dropped. Null when
 * nothing usable is left, which the edge refuses as invalid_app_name.
 */
export function appSlug(name: string): string | null {
  let out = "";
  let dash = false;
  for (const ch of name.trim().toLowerCase()) {
    if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")) {
      out += ch;
      dash = false;
    } else if ((ch === "-" || ch === "_" || /\s/.test(ch)) && !dash && out.length > 0) {
      out += "-";
      dash = true;
    }
  }
  out = out.replace(/-+$/, "");
  if (out.length > MAX_SLUG) out = out.slice(0, MAX_SLUG).replace(/-+$/, "");
  return /^[a-z0-9][a-z0-9-]*$/.test(out) ? out : null;
}

/** An environment name the edge accepts (projects.EnvironmentPattern): lowercase letters, digits, `-`, `_`. */
export function isEnvironmentName(v: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(v);
}

export interface ConnectSnippetInput {
  framework: string;
  /** The raw key, or a placeholder when the user cannot create one. */
  apiKey: string;
  appName: string;
  environment: string;
  /** `APILENS_PUBLIC_INGEST_URL`; every snippet names it, since the SDKs have no default address. */
  ingestUrl: string;
}

export interface ConnectSnippet {
  /** The commands to run, one per line. */
  install: string;
  /** What the commands do and need, for the SDKs built from source and for OpenTelemetry. */
  installNote?: string;
  /** The key, set as an environment variable of the app's process: never in the source. Every SDK has it. */
  env?: string;
  /** The environment variables an OpenTelemetry app starts with, in place of `env`: the key is among them. */
  variables?: string;
  /** What to add to the build file after `install` ran (Java). */
  dependency?: string;
  /** The file the code goes into. */
  file: string;
  code: string;
}

const q = (s: string) => JSON.stringify(s);

/** Go and .NET have no apiLens SDK: their apps send OpenTelemetry (apps/docs setup guide `opentelemetry`). */
const otelNote = (language: string) =>
  `${language} connects with OpenTelemetry instead of an apiLens SDK. You see each request’s route, status, duration and trace, but not its body or its consumer.`;

/** The install line and the code for `framework`, with the key, app name and environment filled in. */
export function connectSnippet({ framework, apiKey, appName, environment, ingestUrl }: ConnectSnippetInput): ConnectSnippet {
  const fw = frameworkOf(framework);
  const base = sdkBaseUrl(ingestUrl);
  const env0 = `export APILENS_API_KEY=${apiKey}`;
  const app = q(appName);
  const env = q(environment);
  // Python clients built with ApiLensConfig (Flask, Starlette, Litestar, BlackSheep).
  const pyKey = 'os.environ["APILENS_API_KEY"]';
  const pyClient = `client = ApiLensClient(ApiLensConfig(api_key=${pyKey}, environment=${env}, base_url=${q(base)}))`;
  const nodeOpts = ["  apiKey: process.env.APILENS_API_KEY,", `  appId: ${app},`, `  environment: ${env},`, `  baseUrl: ${q(base)},`];
  const s = (x: Omit<ConnectSnippet, "env" | "variables">): ConnectSnippet => ({ ...x, env: env0 });
  switch (fw.id) {
    case "fastapi":
      return s({
        install: 'pip install "apilenss[fastapi]"',
        file: "main.py",
        code: [
          "import os",
          "",
          "from apilens.fastapi import ApiLensMiddleware",
          "",
          "app.add_middleware(",
          "    ApiLensMiddleware,",
          `    api_key=${pyKey},`,
          `    app_id=${app},`,
          `    env=${env},`,
          `    base_url=${q(base)},`,
          ")",
        ].join("\n"),
      });
    case "django":
      return s({
        install: 'pip install "apilenss[django]"',
        file: "settings.py",
        code: [
          "import os",
          "",
          "MIDDLEWARE = [",
          "    # ... your other middleware ...",
          '    "apilens.django.ApiLensDjangoMiddleware",  # keep last',
          "]",
          "",
          `APILENS_API_KEY = ${pyKey}`,
          `APILENS_APP_ID = ${app}`,
          `APILENS_ENVIRONMENT = ${env}`,
          `APILENS_BASE_URL = ${q(base)}`,
        ].join("\n"),
      });
    case "flask":
      return s({
        install: 'pip install "apilenss[flask]"',
        file: "app.py",
        code: ["import os", "", "from apilens import ApiLensClient, ApiLensConfig", "from apilens.flask import instrument_flask", "", pyClient, `instrument_flask(app, client, app_id=${app})`].join("\n"),
      });
    case "starlette":
      return s({
        install: 'pip install "apilenss[starlette]"',
        file: "app.py",
        code: ["import os", "", "from apilens import ApiLensClient, ApiLensConfig", "from apilens.starlette import instrument_app", "", pyClient, `instrument_app(app, client, app_id=${app})`].join("\n"),
      });
    case "litestar":
      return s({
        install: 'pip install "apilenss[litestar]"',
        file: "app.py",
        code: [
          "import os",
          "",
          "from apilens import ApiLensClient, ApiLensConfig, ApiLensPlugin",
          "",
          pyClient,
          "",
          "app = Litestar(",
          "    route_handlers=[...],",
          `    plugins=[ApiLensPlugin(client=client, app_id=${app})],`,
          ")",
        ].join("\n"),
      });
    case "blacksheep":
      return s({
        install: 'pip install "apilenss[blacksheep]"',
        file: "app.py",
        code: ["import os", "", "from apilens import ApiLensClient, ApiLensConfig", "from apilens.blacksheep import instrument_app", "", pyClient, `instrument_app(app, client, app_id=${app})`].join("\n"),
      });
    case "express":
      return s({
        install: NODE_INSTALL,
        installNote: NODE_INSTALL_NOTE,
        file: "app.js",
        code: ['import { useApiLens } from "apilens-js-sdk";', "", "// Before your routes", "useApiLens(app, {", ...nodeOpts, "});"].join("\n"),
      });
    case "fastify":
      return s({
        install: NODE_INSTALL,
        installNote: NODE_INSTALL_NOTE,
        file: "app.js",
        code: ['import { apiLensFastify } from "apilens-js-sdk/fastify";', "", "// Before your routes", "await app.register(apiLensFastify, {", ...nodeOpts, "});"].join("\n"),
      });
    case "nestjs":
      return s({
        install: NODE_INSTALL,
        installNote: NODE_INSTALL_NOTE,
        file: "app.module.ts",
        code: [
          'import { ApiLensModule } from "apilens-js-sdk/nestjs";',
          "",
          "@Module({",
          "  imports: [",
          "    ApiLensModule.forRoot({",
          ...nodeOpts.map((l) => `    ${l}`),
          "    }),",
          "  ],",
          "})",
          "export class AppModule {}",
        ].join("\n"),
      });
    case "koa":
      return s({
        install: NODE_INSTALL,
        installNote: NODE_INSTALL_NOTE,
        file: "app.js",
        code: ['import { apiLensKoa } from "apilens-js-sdk/koa";', "", "// Before your routes", "app.use(apiLensKoa({", ...nodeOpts, "}));"].join("\n"),
      });
    case "hono":
      return s({
        install: NODE_INSTALL,
        installNote: NODE_INSTALL_NOTE,
        file: "app.ts",
        code: ['import { instrumentHono } from "apilens-js-sdk/hono";', "", "// Before your routes", "instrumentHono(app, {", ...nodeOpts, "});"].join("\n"),
      });
    case "spring":
      return s({
        install: JAVA_INSTALL,
        installNote: JAVA_INSTALL_NOTE,
        dependency: JAVA_DEPENDENCY,
        file: "application.properties",
        code: ["apilens.api-key=${APILENS_API_KEY}", `apilens.app-id=${appName}`, `apilens.environment=${environment}`, `apilens.base-url=${base}`].join("\n"),
      });
    case "nethttp":
      return {
        install: [
          "go get go.opentelemetry.io/otel",
          "go get go.opentelemetry.io/otel/sdk",
          "go get go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp",
          "go get go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp",
        ].join("\n"),
        installNote: otelNote("Go"),
        variables: otelVariables({ apiKey, appName, environment, ingestUrl: ingestUrl || INGEST_URL_PLACEHOLDER }),
        file: "main.go",
        code: [
          "import (",
          '\t"context"',
          "",
          '\t"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"',
          '\t"go.opentelemetry.io/otel"',
          '\t"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"',
          '\t"go.opentelemetry.io/otel/sdk/trace"',
          ")",
          "",
          "exporter, err := otlptracehttp.New(context.Background())",
          "if err != nil {",
          "\tlog.Fatal(err)",
          "}",
          "otel.SetTracerProvider(trace.NewTracerProvider(trace.WithBatcher(exporter)))",
          "",
          "// mux is your router.",
          'log.Fatal(http.ListenAndServe(":8000", otelhttp.NewHandler(mux, "server")))',
        ].join("\n"),
      };
    case "aspnetcore":
      return {
        install: [
          "dotnet add package OpenTelemetry.Extensions.Hosting",
          "dotnet add package OpenTelemetry.Instrumentation.AspNetCore",
          "dotnet add package OpenTelemetry.Exporter.OpenTelemetryProtocol",
        ].join("\n"),
        installNote: `${otelNote(".NET")} In PowerShell, write $env:NAME = "value" instead of export NAME="value".`,
        variables: otelVariables({ apiKey, appName, environment, ingestUrl: ingestUrl || INGEST_URL_PLACEHOLDER }),
        file: "Program.cs",
        code: [
          "using OpenTelemetry.Trace;",
          "",
          "// Before builder.Build().",
          "builder.Services.AddOpenTelemetry().WithTracing(tracing => tracing",
          "    .AddAspNetCoreInstrumentation()",
          "    .AddOtlpExporter());",
        ].join("\n"),
      };
    default:
      return { install: "", file: "", code: "" };
  }
}

/** How often step 3 asks for the app's status, and when it starts showing the checklist. */
export const POLL_MS = 3_000;
export const STILL_WAITING_MS = 120_000;

/** What `GET /api/projects/<p>/connect-status?app=` answers when it worked. */
export interface ConnectStatusBody {
  app: { id: string; slug: string; name: string } | null;
  /** The app's SDK started (data or a heartbeat arrived) since step 3 opened. */
  connected?: boolean;
  /** A request arrived since step 3 opened, in the wizard's environment. */
  received: boolean;
  rejection: { reason: string; records: number } | null;
}

export type ConnectState = "starting" | "connected" | "still-waiting" | "refused" | "received";

/**
 * The status line of step 3. A first request since the step opened wins over everything; a refusal
 * of this app's name comes next (the data is being dropped); an app whose SDK started since the step
 * opened is connected (an app that only existed before is not); with nothing at all for two minutes
 * the checklist shows.
 */
export function connectState(body: ConnectStatusBody | null, elapsedMs: number): ConnectState {
  if (body?.received) return "received";
  if (body?.rejection) return "refused";
  if (body?.app && body.connected !== false) return "connected";
  return elapsedMs >= STILL_WAITING_MS ? "still-waiting" : "starting";
}

/** The status line's message and detail for `state`. With `opentelemetry` the app says nothing when it starts, only once it served a request. */
export function connectStateText(state: ConnectState, app: string, opentelemetry = false): { message: string; detail: string } {
  switch (state) {
    case "starting":
      return opentelemetry
        ? { message: `Waiting for ${app}’s first request`, detail: "Send it one request" }
        : { message: `Waiting for ${app} to start`, detail: "Checks every 3 s" };
    case "connected":
      return { message: `${app} is connected`, detail: "Send it one request" };
    case "still-waiting":
      return { message: "Nothing has arrived yet", detail: "Check the list below" };
    case "refused":
      return { message: "Requests are being refused", detail: "" };
    case "received":
      return { message: "First request received", detail: `From ${app}` };
  }
}

/** The wizard's step in the URL (`?step=`). */
export type ConnectStep = "app" | "framework" | "install";
const STEPS: readonly ConnectStep[] = ["app", "framework", "install"];

/** Everything the wizard keeps in its URL. The key never goes in it. */
export interface ConnectParams {
  step: ConnectStep;
  /** The name as typed; its slug is what the SDK sends. */
  app: string;
  environment: string;
  framework: string;
}

type ParamSource = URLSearchParams | Record<string, string | string[] | undefined>;
const param = (src: ParamSource, k: string): string => {
  const v = src instanceof URLSearchParams ? src.get(k) : src[k];
  return (Array.isArray(v) ? v[0] : v) ?? "";
};

/**
 * The wizard's state from `?step=&app=&env=&fw=`, with every bad or missing part falling back: an
 * unknown step or a later step without a usable app name opens step "app"; an environment the edge
 * would refuse is production; an unknown framework is FastAPI.
 */
export function parseConnectParams(src: ParamSource): ConnectParams {
  const app = param(src, "app").slice(0, 100);
  const env = param(src, "env").trim();
  const fw = param(src, "fw");
  const asked = param(src, "step") as ConnectStep;
  const step = STEPS.includes(asked) && (asked === "app" || appSlug(app) !== null) ? asked : "app";
  return {
    step,
    app,
    environment: isEnvironmentName(env) ? env : "production",
    framework: FRAMEWORKS.some((f) => f.id === fw) ? fw : FRAMEWORKS[0].id,
  };
}

/** The wizard's URL for `p`: the step and environment always, the app once typed, the framework from step 2. */
export function connectQuery(p: ConnectParams): string {
  const q = new URLSearchParams({ step: p.step });
  if (p.app) q.set("app", p.app);
  q.set("env", p.environment);
  if (p.step !== "app" || p.framework !== FRAMEWORKS[0].id) q.set("fw", p.framework);
  return `?${q.toString()}`;
}
