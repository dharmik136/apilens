// Endpoint settings (#593): expected status codes, the slow-request threshold and leaving an
// endpoint out of the metrics, against the fake identity (e2e-fake/fake-identity.ts), which keeps
// them per app. The page they were on is gone and no screen changes them now, though the API still
// does: these tests fail until a control is back. No email is sent by any test here.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const PAGE = "/project/shop/endpoints/GET/%2Forders%2F%7Bid%7D";

const bucket = (i: number) => new Date(Date.UTC(2026, 10, 5, 10, 0) + i * 15 * 60_000).toISOString();
const ts = (i: number) => ({ ts: bucket(i) });

const REQUESTS = {
  summary: { requests: 8200, successful: 7908, client_errors: 290, server_errors: 2, requests_per_minute: 5.69 },
  points: [
    { ...ts(0), requests: 2000, successful: 1900, client_errors: 100, server_errors: 0 },
    { ...ts(1), requests: 2200, successful: 2110, client_errors: 88, server_errors: 2 },
    { ...ts(2), requests: 1800, successful: 1750, client_errors: 50, server_errors: 0 },
    { ...ts(3), requests: 2200, successful: 2148, client_errors: 52, server_errors: 0 },
  ],
  consumers: [
    { consumer_id: "c_acme", consumer_name: "Acme Corp", requests: 5100, successful: 5000, client_errors: 98, server_errors: 2 },
    { consumer_id: "c_globex", consumer_name: "", requests: 1200, successful: 1100, client_errors: 100, server_errors: 0 },
  ],
};

const ERRORS = {
  summary: { requests: 8200, client_errors: 290, server_errors: 2, client_error_rate: 0.0354, server_error_rate: 0.000244 },
  points: [
    { ...ts(0), requests: 2000, client_errors: 100, server_errors: 0, client_error_rate: 0.05, server_error_rate: 0 },
    { ...ts(1), requests: 2200, client_errors: 88, server_errors: 2, client_error_rate: 0.04, server_error_rate: 0.0009 },
    { ...ts(2), requests: 1800, client_errors: 50, server_errors: 0, client_error_rate: 0.0278, server_error_rate: 0 },
  ],
  statuses: [
    { status_code: 404, count: 210, share: 0.0256, consumers: 4, last_seen: "2026-11-05T10:44:00Z" },
    { status_code: 422, count: 80, share: 0.0098, consumers: 2, last_seen: "2026-11-05T10:40:00Z" },
    { status_code: 500, count: 2, share: 0.000244, consumers: 1, last_seen: "2026-11-05T10:20:00Z" },
  ],
  validation_errors: [{ loc: "query.limit", msg: "Input should be less than or equal to 100", type: "less_than_equal", count: 80, consumers: 2, last_seen: "2026-11-05T10:40:00Z" }],
  exceptions: [
    {
      fingerprint: "5787a1eaf68e6d73",
      exception_type: "KeyError",
      message: "'currency'",
      top_frame: "orders.py:get_order",
      count: 2,
      consumers: 1,
      first_seen: "2026-11-05T10:05:00Z",
      last_seen: "2026-11-05T10:20:00Z",
      stack_trace: 'Traceback (most recent call last):\n  File "orders.py", line 42, in get_order\n    total = order["currency"]\nKeyError: \'currency\'',
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
    },
    // Same type, another top in-app frame: a group of its own.
    {
      fingerprint: "0932d6799a356d51",
      exception_type: "KeyError",
      message: "'currency'",
      top_frame: "refunds.py:refund",
      count: 1,
      consumers: 1,
      first_seen: "2026-11-05T10:10:00Z",
      last_seen: "2026-11-05T10:10:00Z",
      stack_trace: 'Traceback (most recent call last):\n  File "refunds.py", line 7, in refund\n    amount = order["currency"]\nKeyError: \'currency\'',
      trace_id: "",
    },
  ],
};

const LATENCY = {
  summary: { requests: 8200, avg_ms: 48.2, max_ms: 2310, p50_ms: 31, p75_ms: 64, p90_ms: 140, p95_ms: 220.4, p99_ms: 980, apdex: 0.97 },
  points: [
    { ...ts(0), requests: 2000, p50_ms: 30, p75_ms: 60, p95_ms: 200 },
    { ...ts(1), requests: 2200, p50_ms: 33, p75_ms: 70, p95_ms: 260 },
    { ...ts(2), requests: 1800, p50_ms: 29, p75_ms: 58, p95_ms: 190 },
  ],
  histogram: [0, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].map((from, i, all) => ({
    from_ms: from,
    ...(i < all.length - 1 ? { to_ms: all[i + 1] } : {}),
    count: [0, 4, 30, 400, 1800, 2600, 1900, 900, 400, 120, 40, 6, 0, 0][i],
  })),
};

const SIZE_EDGES = [0, 1, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304];
const sizes = (counts: number[]) => SIZE_EDGES.map((from, i) => ({ from_bytes: from, ...(i < SIZE_EDGES.length - 1 ? { to_bytes: SIZE_EDGES[i + 1] } : {}), count: counts[i] }));

const TRANSFER = {
  summary: { requests: 8200, request_bytes: 1_572_864, response_bytes: 23_068_672, avg_request_bytes: 192, avg_response_bytes: 2813 },
  points: [
    { ...ts(0), requests: 2000, request_bytes: 400_000, response_bytes: 5_600_000 },
    { ...ts(1), requests: 2200, request_bytes: 420_000, response_bytes: 6_200_000 },
    { ...ts(2), requests: 1800, request_bytes: 350_000, response_bytes: 5_100_000 },
    { ...ts(3), requests: 2200, request_bytes: 402_864, response_bytes: 6_168_672 },
  ],
  request_size_histogram: sizes([6000, 2100, 100, 0, 0, 0, 0, 0, 0, 0]),
  response_size_histogram: sizes([0, 200, 1500, 5800, 700, 0, 0, 0, 0, 0]),
};

async function seed(tabs: Record<string, unknown> = { requests: REQUESTS, errors: ERRORS, latency: LATENCY, transfer: TRANSFER }) {
  const res = await fetch(`${IDENTITY}/__fake/endpoint`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", method: "GET", path: "/orders/{id}", tabs }),
  });
  expect(res.status).toBe(204);
}

/**
 * `url` reading all environments unless it names one: a URL without `env` reads the project's
 * production environment (#993), and these specs seed and check the all-environments numbers.
 */
function allEnvs(url: string): string {
  const u = new URL(url, "http://x");
  if (!u.searchParams.has("env")) u.searchParams.set("env", "all");
  return `${u.pathname}${u.search}`;
}

async function signIn(page: Page, next = PAGE, seeds: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: allEnvs(next), ...seeds }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

const tiles = (page: Page) => page.locator("dl.ep-tiles");

test.afterEach(async () => {
  await seed({});
});

test("the settings menu saves expected status codes, the threshold and exclusion", async ({ page }) => {
  await seed();
  await signIn(page, `${PAGE}?tab=errors`);
  await page.getByRole("button", { name: "Endpoint settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("GET /orders/{id} in app Shop");

  const codes = dialog.getByRole("textbox", { name: "Expected status codes" });
  const threshold = dialog.getByRole("textbox", { name: "Response time threshold (ms)" });
  await codes.fill("404, 4o9");
  await threshold.fill("0");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(dialog.getByText("“4o9” is not a status code.")).toBeVisible();
  await expect(codes).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByText("Enter whole milliseconds from 1 to 600,000")).toBeVisible();

  await codes.fill("409 404");
  await threshold.fill("250");
  await dialog.getByRole("checkbox", { name: "Exclude from dashboards" }).check();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  await expect(page.locator(".ep-badge")).toHaveText("Excluded from dashboards");
  // The Errors tab names the expected codes it leaves out.
  await expect(tiles(page).locator(".tr-tile__value").last()).toHaveText("404, 409");

  // Reopened, the dialog shows what was saved.
  await page.getByRole("button", { name: "Endpoint settings" }).click();
  await expect(codes).toHaveValue("404, 409");
  await expect(threshold).toHaveValue("250");
  await expect(dialog.getByRole("checkbox", { name: "Exclude from dashboards" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("the settings are read-only without capture.manage", async ({ page }) => {
  await seed();
  await signIn(page, PAGE, { capabilities: ["project.read"] });
  await page.getByRole("button", { name: "Endpoint settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  await expect(dialog.getByText("Only project admins can change them.")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Expected status codes" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Save settings" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

// The app filter (#976) ----------------------------------------------------------------------

const SHOP_ID = "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
const BILLING_ID = "8a2d3b4c-5e6f-4a71-9bac-1d2e3f4a5b6c";

async function twoApps() {
  const res = await fetch(`${IDENTITY}/__fake/apps`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apps: [{ id: SHOP_ID, slug: "shop", name: "Shop" }, { id: BILLING_ID, slug: "billing", name: "Billing" }] }),
  });
  expect(res.status).toBe(204);
}

/** All apps answer REQUESTS; Billing alone answers its own, smaller numbers. */
async function seedPerApp() {
  const billing = {
    requests: { ...REQUESTS, summary: { requests: 1200, successful: 1100, client_errors: 60, server_errors: 40, requests_per_minute: 0.83 }, consumers: [] },
  };
  const res = await fetch(`${IDENTITY}/__fake/endpoint`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", method: "GET", path: "/orders/{id}", tabs: { requests: REQUESTS, errors: ERRORS, latency: LATENCY }, apps: { [BILLING_ID]: billing } }),
  });
  expect(res.status).toBe(204);
}

test.describe("with several apps", () => {
  test.afterEach(async () => {
    // Other specs expect shop's single default app.
    await fetch(`${IDENTITY}/__fake/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apps: [] }) });
  });

  test("the settings dialog asks which app and saves for that app", async ({ page }) => {
    await twoApps();
    await seedPerApp();
    await signIn(page, `${PAGE}?tab=errors`);
    await page.getByRole("button", { name: "Endpoint settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Endpoint settings" });
    const app = dialog.getByRole("combobox", { name: "App" });
    await expect(app.getByRole("option")).toHaveText(["Shop", "Billing"]);
    await expect(app).toHaveValue(SHOP_ID);
    await app.selectOption({ label: "Billing" });
    await expect(dialog).toContainText("GET /orders/{id} in app Billing");
    const codes = dialog.getByRole("textbox", { name: "Expected status codes" });
    await expect(codes).toBeEnabled();
    await codes.fill("404");
    await dialog.getByRole("button", { name: "Save settings" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: "Settings saved for Billing." })).toBeVisible();

    // Billing's page shows them; Shop's does not.
    await page.goto(allEnvs(`${PAGE}?tab=errors&app=${BILLING_ID}`));
    await expect(tiles(page).locator(".tr-tile__value").last()).toHaveText("404");
    await page.goto(allEnvs(`${PAGE}?tab=errors&app=${SHOP_ID}`));
    await expect(tiles(page).locator(".tr-tile__value").last()).toHaveText("None");
    // Scoped to Billing, the dialog opens on Billing.
    await page.goto(allEnvs(`${PAGE}?app=${BILLING_ID}`));
    await page.getByRole("button", { name: "Endpoint settings" }).click();
    await expect(dialog.getByRole("combobox", { name: "App" })).toHaveValue(BILLING_ID);
    await expect(codes).toHaveValue("404");
  });
});
