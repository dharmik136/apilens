// What an Incident's failures have in common (ticket 21) against the fake identity: a trait every
// failure shares is said once, a dimension where they spread is a table with the values out of
// proportion to their traffic flagged, and a response message offers server-caused to people who
// can respond.
// `/__fake/alerts {breakdowns}` seeds what the refresh job caches.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";

async function post(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, next: string, extra: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next, ...extra }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

const value = (label: string, failureShare: number, trafficShare: number, extra: Record<string, unknown> = {}) => ({
  value: label,
  label,
  failures: Math.round(failureShare * 100),
  failure_share: failureShare,
  traffic_share: trafficShare,
  lift: failureShare / trafficShare,
  highlighted: failureShare / trafficShare >= 2,
  ...extra,
});

const concentrated = {
  dimensions: [
    { dimension: "release", values: [value("v2.1", 0.9, 0.1), value("v2.0", 0.1, 0.9)] },
    { dimension: "consumer", values: [value("Acme Corp", 0.5, 0.1), value("Globex", 0.5, 0.1)] },
    {
      dimension: "message",
      values: [value("Insufficient disk space", 0.7, 0.2, { app_id: "0a1b2c3d-0000-4000-8000-000000000001", fingerprint: "aaaaaaaaaaaaaaaa", status_code: 412, server_caused: "suggested" }), value("Cart is locked", 0.3, 0.3)],
    },
  ],
};

const spread = { dimensions: [{ dimension: "release", values: [value("v1", 0.2, 0.2), value("v2", 0.2, 0.2), value("v3", 0.2, 0.2), value("v4", 0.2, 0.2), value("v5", 0.2, 0.2)] }] };

test.beforeEach(async () => {
  await post("/__fake/alerts", { reset: true });
  await post("/__fake/sections", { incidents: true });
  await post("/__fake/alerts", { rule: { name: "Checkout 5xx", metric: "server_errors" } });
  await post("/__fake/alerts", { trigger: { rule: "Checkout 5xx", value: 12, minutes_ago: 30 } });
});

test.afterEach(() => post("/__fake/sections", {}));

test("a release out of proportion to its traffic is flagged and comes first", async ({ page }) => {
  await post("/__fake/alerts", { breakdowns: { rule: "Checkout 5xx", value: concentrated } });
  await signIn(page, "/project/shop/incidents/1");

  const release = page.getByRole("table", { name: "Failures by release" });
  await expect(release.getByRole("row")).toHaveCount(3);
  await expect(release.getByRole("row").nth(1)).toContainText("v2.1");
  await expect(release.getByRole("row").nth(1)).toContainText("9.0× usual");
  await expect(release.getByRole("row").nth(1)).toContainText("90%");
  await expect(release.getByRole("row").nth(2)).not.toContainText("usual");
  await expect(page.getByRole("table", { name: "Failures by consumer" }).getByRole("row").nth(1)).toContainText("Acme Corp");
});

test("a trait every failure shares is said once, not as a table", async ({ page }) => {
  await post("/__fake/alerts", { breakdowns: { rule: "Checkout 5xx", value: { dimensions: [{ dimension: "status", values: [value("503", 1, 0.01)] }] } } });
  await signIn(page, "/project/shop/incidents/1");
  await expect(page.getByLabel("Every failure had")).toContainText("503");
  await expect(page.getByRole("table", { name: "Failures by status code" })).toHaveCount(0);
});

test("evenly spread failures flag nothing", async ({ page }) => {
  await post("/__fake/alerts", { breakdowns: { rule: "Checkout 5xx", value: spread } });
  await signIn(page, "/project/shop/incidents/1");
  const release = page.getByRole("table", { name: "Failures by release" });
  await expect(release.getByRole("row")).toHaveCount(6);
  await expect(release).not.toContainText("usual");
});

test("an Incident whose Breakdowns are not computed yet says so", async ({ page }) => {
  await signIn(page, "/project/shop/incidents/1");
  await expect(page.getByRole("heading", { name: "What the failures have in common" })).toBeVisible();
  await expect(page.getByText("This fills in a few minutes after the incident opens.")).toBeVisible();
});

test("a person who can respond marks a response message server-caused", async ({ page }) => {
  await post("/__fake/alerts", { breakdowns: { rule: "Checkout 5xx", value: concentrated } });
  await signIn(page, "/project/shop/incidents/1");
  await expect(page.getByRole("table", { name: "Failures by response message" })).toContainText("Insufficient disk space");
  await page.getByRole("button", { name: "Confirm server-caused: Insufficient disk space" }).click();
  await expect(page.getByRole("button", { name: /Confirm server-caused/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject server-caused: Insufficient disk space" })).toBeVisible();
});

test("viewers see the message without the choice", async ({ page }) => {
  await post("/__fake/alerts", { breakdowns: { rule: "Checkout 5xx", value: concentrated } });
  await signIn(page, "/project/shop/incidents/1", { role: "viewer" });
  await expect(page.getByRole("table", { name: "Failures by response message" })).toContainText("Insufficient disk space");
  await expect(page.getByRole("button", { name: /server-caused/i })).toHaveCount(0);
});
