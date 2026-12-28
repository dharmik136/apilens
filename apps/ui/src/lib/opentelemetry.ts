// The settings "Connect an app" prints for an app that sends OpenTelemetry instead of using an
// apiLens SDK: the standard OTEL_* variables, which the OpenTelemetry SDKs read on their own. This
// file imports nothing, because test/e2e/opentelemetry_e2e_test.go loads it with plain Node and
// starts a Go and a .NET service with these exact lines.

export interface OtelSettings {
  /** The raw ingest key, or the placeholder for it. */
  apiKey: string;
  appName: string;
  environment: string;
  /** The ingest edge's address, without a path. */
  ingestUrl: string;
}

/** The edge's base address for OTLP over HTTP; exporters add `/v1/traces` to it. */
export function otlpEndpoint(ingestUrl: string): string {
  return `${ingestUrl.replace(/\/+$/, "")}/otlp`;
}

// The headers and resource attributes are lists (`a=1,b=2`) whose values the SDKs percent-decode, so
// a character that would end a value or start an escape is encoded.
const listValue = (v: string) => v.replace(/[%,;=\s"\\]/g, encodeURIComponent);

// What a shell still reads inside double quotes.
const shellQuoted = (v: string) => `"${v.replace(/["\\$`]/g, "\\$&")}"`;

/** The settings as shell lines. The protocol is named because .NET defaults to gRPC, which the edge has no receiver for. */
export function otelVariables({ apiKey, appName, environment, ingestUrl }: OtelSettings): string {
  const variables: [name: string, value: string][] = [
    ["OTEL_SERVICE_NAME", appName],
    ["OTEL_RESOURCE_ATTRIBUTES", `deployment.environment.name=${listValue(environment)}`],
    ["OTEL_EXPORTER_OTLP_ENDPOINT", otlpEndpoint(ingestUrl)],
    ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"],
    ["OTEL_EXPORTER_OTLP_HEADERS", `X-API-Key=${listValue(apiKey)}`],
  ];
  return variables.map(([name, value]) => `export ${name}=${shellQuoted(value)}`).join("\n");
}
