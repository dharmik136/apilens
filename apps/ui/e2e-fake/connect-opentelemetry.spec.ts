// Connect an app (/project/shop/connect) for Go and .NET, which have no apiLens SDK, against the
// fake identity: the wizard shows OpenTelemetry's packages, the variables with a new key and the
// code, then waits for the first request. test/e2e/opentelemetry_e2e_test.go starts real services
// with these variables. No email is sent by any test here.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
/** `APILENS_PUBLIC_INGEST_URL` as playwright.fake.config.ts sets it. */
const INGEST_URL = "http://localhost:8080";
const CONNECT = "/project/shop/connect";

async function seedApps(apps: Record<string, unknown>[] = []) {
  await fetch(`${IDENTITY}/__fake/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apps }) });
}

/** Signs in on the wizard's second step, with the app named and staging chosen. */
async function openFrameworks(page: Page) {
  const next = `${CONNECT}?step=framework&app=payments-api&env=staging`;
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next, capabilities: ["project.read", "api_keys.create"] }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === CONNECT);
}

const block = (page: Page, title: string) => page.locator(".ins-code").filter({ has: page.locator(".hd", { hasText: title }) });

async function choose(page: Page, language: string, framework: string) {
  // The tiles are on the page before React handles clicks, so click until the choice shows.
  await expect(async () => {
    await page.getByRole("radiogroup", { name: "Language" }).getByRole("radio", { name: language, exact: true }).click();
    await expect(page.getByRole("radiogroup", { name: "Framework" }).getByRole("radio", { name: framework })).toBeChecked({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole("button", { name: "Continue" }).click();
}

test.beforeEach(() => seedApps());
test.afterAll(() => seedApps());

test("a Go app gets variables that work as they are copied, and its first request shows", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openFrameworks(page);
  await choose(page, "Go", "net/http");

  await expect(block(page, "Install")).toContainText("go get go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp");
  await expect(block(page, "main.go")).toContainText('otelhttp.NewHandler(mux, "server")');

  // The key is masked on the page and whole on the clipboard; the code holds none.
  await expect(page.getByRole("button", { name: "Show key" })).toHaveCount(1);
  await block(page, "Environment variables").getByRole("button", { name: "Copy Environment variables" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(
      new RegExp(
        [
          'export OTEL_SERVICE_NAME="payments-api"',
          'export OTEL_RESOURCE_ATTRIBUTES="deployment.environment.name=staging"',
          `export OTEL_EXPORTER_OTLP_ENDPOINT="${INGEST_URL}/otlp"`,
          'export OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"',
          'export OTEL_EXPORTER_OTLP_HEADERS="X-API-Key=apl_live_[\\w-]+"',
        ].join("\n"),
      ),
    );

  const status = page.locator(".cn-status");
  await expect(status).toContainText("Waiting for payments-api’s first request");
  await expect(page.getByRole("button", { name: "Open Traffic" })).toBeDisabled();
  await seedApps([{ id: "7a0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d", slug: "payments-api", traffic: { summary: { requests: 1 } } }]);
  await expect(status).toContainText("First request received", { timeout: 15_000 });
  await expect(page.getByRole("link", { name: "Open Traffic" })).toBeVisible();
});

test("a .NET app gets the ASP.NET Core packages and code", async ({ page }) => {
  await openFrameworks(page);
  await choose(page, ".NET", "ASP.NET Core");
  await expect(block(page, "Install")).toContainText("dotnet add package OpenTelemetry.Instrumentation.AspNetCore");
  await expect(block(page, "Environment variables")).toContainText(`OTEL_EXPORTER_OTLP_ENDPOINT="${INGEST_URL}/otlp"`);
  await expect(block(page, "Program.cs")).toContainText(".AddAspNetCoreInstrumentation()");
});
