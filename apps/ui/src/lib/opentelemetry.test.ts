import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { connectSnippet } from "./connect";
import { otelVariables } from "./opentelemetry";

const settings = { apiKey: "apl_live_x-Y_1", appName: "payments-api", environment: "staging", ingestUrl: "https://ingest.example.com/" };

describe("otelVariables", () => {
  it("prints the app, the environment, the install's address and the key header", () => {
    expect(otelVariables(settings).split("\n")).toEqual([
      'export OTEL_SERVICE_NAME="payments-api"',
      'export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=staging"',
      'export OTEL_EXPORTER_OTLP_ENDPOINT="https://ingest.example.com/otlp"',
      'export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"',
      'export OTEL_EXPORTER_OTLP_HEADERS="X-API-Key=apl_live_x-Y_1"',
    ]);
  });

  it("encodes a header value so that an SDK reads it back whole", () => {
    const apiKey = 'a,b=c d%20;e"f\\g';
    const printed = /^export OTEL_EXPORTER_OTLP_HEADERS="(.*)"$/m.exec(otelVariables({ ...settings, apiKey }))?.[1] ?? "";
    // As the OpenTelemetry specification says: split the list at commas, cut at the first "=", percent-decode.
    const list = printed.split(",").map((pair) => [pair.slice(0, pair.indexOf("=")), decodeURIComponent(pair.slice(pair.indexOf("=") + 1))]);
    expect(list).toEqual([["X-API-Key", apiKey]]);
  });

  it("quotes for the shell", () => {
    expect(otelVariables({ ...settings, appName: 'a"$b`c\\d' })).toContain('export OTEL_SERVICE_NAME="a\\"\\$b\\`c\\\\d"');
  });
});

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//"));
const repoLines = (path: string) => lines(readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), "utf8"));

describe("the code for Go and .NET", () => {
  it.each([
    ["nethttp", "go/main.go"],
    ["aspnetcore", "dotnet/Program.cs"],
  ])("%s: the wizard and the guide show what test/e2e runs", (framework, program) => {
    const { install, code } = connectSnippet({ ...settings, framework });
    const tested = repoLines(`test/e2e/testdata/opentelemetry/${program}`);
    const guide = repoLines("apps/docs/content/(docs)/(sdks)/setup-guides/opentelemetry.mdx");
    expect(tested).toEqual(expect.arrayContaining(lines(code)));
    expect(guide).toEqual(expect.arrayContaining([...lines(install), ...lines(code)]));
  });
});
