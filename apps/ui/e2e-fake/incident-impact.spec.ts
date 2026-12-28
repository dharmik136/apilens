// Incident Impact (ticket 20) against the fake identity: the Incident's summary counts the endpoints
// and consumers hit, its page lists the consumers, and it nudges to report Consumers when most
// failures are anonymous. `/__fake/alerts {impact}` seeds what
// the API would read from the raw requests.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";

async function post(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

const impact = (anonymousShare: number) => ({
  consumers: [
    { id: "acme", name: "Acme Corp", group: "enterprise", requests: 420, failures: 400, first_at: "2026-12-01T09:14:00Z", last_at: "2026-12-01T10:02:00Z" },
    { id: "globex", name: "Globex", group: "", requests: 90, failures: 12, first_at: "2026-12-01T09:20:00Z", last_at: "2026-12-01T09:58:00Z" },
  ],
  anonymous: { requests: 300, failures: 200, share: anonymousShare },
  endpoints: [
    { method: "POST", path: "/orders", requests: 500, failures: 420, failing_share: 0.84, p95_ms: 1250 },
    { method: "GET", path: "/cart", requests: 300, failures: 192, failing_share: 0.64, p95_ms: 310 },
  ],
  peak_failing_share: 0.97,
});

/** The page compares failures once the Breakdowns are computed; the Impact is read beside them. */
const share = (label: string, failures: number) => ({ value: label, label, failures, failure_share: failures / 612, traffic_share: 0.5, lift: failures / 306, highlighted: false });
const breakdowns = { dimensions: [{ dimension: "status", values: [share("500", 400), share("503", 212)] }] };

test.beforeEach(async () => {
  await post("/__fake/alerts", { reset: true });
  await post("/__fake/sections", { incidents: true });
  await post("/__fake/alerts", { rule: { name: "Checkout 5xx", metric: "server_errors" } });
  await post("/__fake/alerts", { trigger: { rule: "Checkout 5xx", value: 12, minutes_ago: 30 } });
});

test.afterEach(() => post("/__fake/sections", {}));

test("the incident page says who and what was hurt", async ({ page }) => {
  await post("/__fake/alerts", { impact: { rule: "Checkout 5xx", value: impact(0.33) }, breakdowns: { rule: "Checkout 5xx", value: breakdowns } });
  await signIn(page, "/project/shop/incidents/1");

  const summary = page.locator(".inc-summary");
  await expect(summary).toContainText("612 failed requests on 2 endpoints");
  await expect(summary).toContainText("2 consumers hit.");

  const consumers = page.getByRole("table", { name: "Consumers hit" });
  await expect(consumers.getByRole("row")).toHaveCount(3);
  await expect(consumers.getByRole("row").filter({ hasText: "Acme Corp" })).toContainText("400 of 420");
  await expect(consumers.getByRole("row").filter({ hasText: "Globex" })).toContainText("12 of 90");
  await expect(page.getByText(/Report Consumers from your SDK/)).toHaveCount(0);
});

test("a high anonymous share nudges to report Consumers from the SDK", async ({ page }) => {
  await post("/__fake/alerts", { impact: { rule: "Checkout 5xx", value: impact(0.62) }, breakdowns: { rule: "Checkout 5xx", value: breakdowns } });
  await signIn(page, "/project/shop/incidents/1");
  await expect(page.getByText("62% of the failures came from requests with no Consumer. Report Consumers from your SDK to see who was hurt.")).toBeVisible();
});

test("an incident with no failed responses in its window says so", async ({ page }) => {
  await post("/__fake/alerts", { breakdowns: { rule: "Checkout 5xx", value: { dimensions: [] } } });
  await signIn(page, "/project/shop/incidents/1");
  await expect(page.getByText("No failed responses to compare.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Consumers hit" })).toHaveCount(0);
});
