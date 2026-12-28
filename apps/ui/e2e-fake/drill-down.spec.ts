// Drill-down from Traffic to Explore (#977, decision D3 of #963) against the fake identity
// (e2e-fake/fake-identity.ts): the endpoints table's rows and its 4xx, 5xx and p95 cells each open
// Explore on exactly the requests they count, with the range, the window picked on the chart and
// every filter. Explore answers what `/__fake/requests` seeded, filtered by method, route template,
// status, app and time window as the API does, so a route template from analytics finds its
// requests. No email is sent here.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const SHOP_APP = "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
const BILLING_APP = "8a2d3b4c-5e6f-4a71-9bac-1d2e3f4a5b6c";

const bucket = (i: number) => new Date(Date.UTC(2026, 10, 5, 10, 0) + i * 15 * 60_000).toISOString();
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

async function post(path: string, body: unknown) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

// Explore's log: requests to a route template (raw URLs differ) and to another endpoint.
function row(i: number, extra: Record<string, unknown> = {}) {
  return {
    id: `req_${i}`,
    timestamp: ago(200 + i * 60),
    app_id: SHOP_APP,
    method: "GET",
    path: "/orders/{id}",
    raw_path: `/orders/${1000 + i}`,
    status_code: 200,
    response_time_ms: 42,
    request_size: 0,
    response_size: 1234,
    environment: "production",
    ip_address: "203.0.113.7",
    consumer_id: "c_acme",
    consumer_name: "Acme Corp",
    consumer_group: "",
    sampled: true,
    trace_id: `t${i}`,
    ...extra,
  };
}
const ROWS = [
  row(0),
  row(1, { status_code: 404 }),
  row(2, { status_code: 503, response_time_ms: 900 }),
  row(3, { method: "POST", path: "/charge", raw_path: "/charge", status_code: 404, app_id: BILLING_APP }),
  row(4, { status_code: 404, consumer_id: "c_beta", consumer_name: "" }),
];

/** The raw URLs the Explore log lists, in order. */
const loggedPaths = (page: Page) => page.getByRole("grid", { name: "Requests" }).locator(".exl-body [role=row] .exl-cell--path bdi");

/** Waits for Explore and returns the scope it opened with; it leaves out its default range, 24h. */
async function exploreScope(page: Page) {
  await page.waitForURL((url) => url.pathname === "/project/shop/explore" && url.searchParams.has("filter"));
  const p = new URL(page.url()).searchParams;
  return { range: p.get("range"), from: p.get("from"), to: p.get("to"), filters: p.getAll("filter") };
}

const SUMMARY = { from: "", to: "", requests: 4000, client_errors: 40, server_errors: 40, error_rate: 0.02, p50_ms: 30, p95_ms: 300, p99_ms: 900, requests_per_minute: 2.7, apdex: 0.95 };
const POINTS = [0, 1, 2, 3].map((i) => ({ ts: bucket(i), requests: 1000, client_errors: 10, server_errors: 10, p95_ms: 300 }));
const ORDERS = { method: "GET", path: "/orders/{id}", app_id: SHOP_APP, requests: 3000, client_errors: 30, server_errors: 40, error_rate: 0.023, p50_ms: 31, p95_ms: 220.4, apdex: 0.97 };
const CHARGE = { method: "POST", path: "/charge", app_id: BILLING_APP, requests: 1000, client_errors: 10, server_errors: 0, error_rate: 0.01, p50_ms: 400, p95_ms: 1820, apdex: 0.6 };

/** Opens Traffic of production with `query`, over the two apps' endpoints. */
async function openTraffic(page: Page, query: string) {
  await post("/__fake/apps", { apps: [{ id: SHOP_APP, slug: "shop", name: "Shop" }, { id: BILLING_APP, slug: "billing", name: "Billing" }] });
  await post("/__fake/traffic", { project: "shop", envs: { production: { summary: SUMMARY, points: POINTS, endpoints: [ORDERS, CHARGE] } } });
  await signIn(page, `/project/shop/traffic?${query}`);
}
/** The endpoints table's row of `path`. */
const rowOf = (page: Page, path: string) => page.getByRole("table", { name: "Endpoints" }).locator("tbody tr").filter({ hasText: path });

test.beforeEach(async () => {
  await post("/__fake/requests", { project: "shop", rows: ROWS });
});

test.afterEach(async () => {
  await post("/__fake/requests", { project: "shop", rows: null });
  await post("/__fake/traffic", { project: "shop", envs: {} });
  await post("/__fake/apps", { apps: [] });
});

test("4xx, 5xx and p95 cells open the row's requests in Explore, in the page's range, environment and app", async ({ page }) => {
  await openTraffic(page, "range=6h&env=production");
  const orders = rowOf(page, "/orders/{id}");
  const scope = { range: "6h", from: null, to: null };

  // The route template matches in Explore: the 4xx of every /orders/<id> of Shop, not /charge.
  await orders.getByRole("link", { name: "30 4xx responses in Explore" }).click();
  expect(await exploreScope(page)).toEqual({ ...scope, filters: ["env:eq:production", `app:eq:${SHOP_APP}`, "method:eq:GET", "status:eq:4xx", "path:eq:/orders/{id}"] });
  await expect(loggedPaths(page)).toHaveText(["/orders/1001", "/orders/1004"]);

  await page.goBack();
  await orders.getByRole("link", { name: "40 5xx responses in Explore" }).click();
  expect(await exploreScope(page)).toEqual({ ...scope, filters: ["env:eq:production", `app:eq:${SHOP_APP}`, "method:eq:GET", "status:eq:5xx", "path:eq:/orders/{id}"] });
  await expect(loggedPaths(page)).toHaveText(["/orders/1002"]);

  // A row of another app opens that app's requests; without 5xx there is nothing to open.
  await page.goBack();
  const charge = rowOf(page, "/charge");
  await expect(charge.getByRole("link", { name: /5xx responses/ })).toHaveCount(0);
  await charge.getByRole("link", { name: "10 4xx responses in Explore" }).click();
  expect(await exploreScope(page)).toEqual({ ...scope, filters: ["env:eq:production", `app:eq:${BILLING_APP}`, "method:eq:POST", "status:eq:4xx", "path:eq:/charge"] });
  await expect(loggedPaths(page)).toHaveText(["/charge"]);
});

test("the p95 cell opens the requests at p95 or slower", async ({ page }) => {
  await openTraffic(page, `range=7d&env=production&app=${SHOP_APP}`);
  await rowOf(page, "/orders/{id}").getByRole("link", { name: "p95 220 ms: requests at p95 or slower in Explore" }).click();
  expect(await exploreScope(page)).toEqual({
    range: "7d",
    from: null,
    to: null,
    filters: ["env:eq:production", `app:eq:${SHOP_APP}`, "method:eq:GET", "path:eq:/orders/{id}", "latency:gt:220"],
  });
  await expect(loggedPaths(page)).toHaveText(["/orders/1002"]);
});

test("a window picked on the chart, by Enter, click or drag, narrows Traffic and goes along to Explore", async ({ page }) => {
  await post("/__fake/requests", { project: "shop", rows: [...ROWS, row(5, { status_code: 404, timestamp: "2026-11-05T10:20:00Z" })] });
  await openTraffic(page, "range=24h&env=production");
  const plot = page.getByRole("group", { name: /^Requests over time: / });
  const item = page.getByRole("menu", { name: "Selected range" }).getByRole("menuitem", { name: "Filter requests to selected range" });
  const picked = async () => {
    await page.waitForURL((url) => url.pathname === "/project/shop/traffic" && url.searchParams.has("from"));
    return Object.fromEntries(new URL(page.url()).searchParams);
  };
  /** Back on the whole range, once the chart shows it again and answers (#1040). */
  const whole = async () => {
    await expect(plot).toHaveAttribute("aria-label", /4,000 requests from 10:00 to 11:00 UTC$/);
    await expect(plot).toHaveAttribute("data-measured", /^\d+$/);
  };

  await whole();
  await plot.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  const second = { from: "2026-11-05T10:15:00Z", to: "2026-11-05T10:30:00Z" };
  expect(await picked()).toEqual({ range: "24h", env: "production", ...second });

  // The number counts that window only, and so does Explore.
  await expect(plot).not.toHaveAttribute("aria-label", /4,000 requests/);
  await rowOf(page, "/orders/{id}").getByRole("link", { name: /4xx responses in Explore/ }).click();
  expect(await exploreScope(page)).toEqual({ range: null, ...second, filters: ["env:eq:production", `app:eq:${SHOP_APP}`, "method:eq:GET", "status:eq:4xx", "path:eq:/orders/{id}"] });
  await expect(loggedPaths(page)).toHaveText(["/orders/1005"]);

  const at = async (share: number) => {
    const r = await plot.boundingBox();
    if (!r) throw new Error("no chart");
    return [r.x + r.width * share, r.y + r.height / 2] as const;
  };
  // A click takes one bar: the last of four, as wide as the one before it.
  await page.goto("/project/shop/traffic?range=24h&env=production");
  await whole();
  await page.mouse.click(...(await at(0.9)));
  await item.click();
  expect(await picked()).toEqual({ range: "24h", env: "production", from: "2026-11-05T10:45:00Z", to: "2026-11-05T11:00:00Z" });

  // A drag takes every bar it crosses.
  await page.goto("/project/shop/traffic?range=24h&env=production");
  await whole();
  await page.mouse.move(...(await at(0.1)));
  await page.mouse.down();
  await page.mouse.move(...(await at(0.4)), { steps: 5 });
  await page.mouse.up();
  await item.click();
  expect(await picked()).toEqual({ range: "24h", env: "production", from: "2026-11-05T10:00:00Z", to: "2026-11-05T10:30:00Z" });
});

test("an endpoint's row opens its requests in Explore with its scope, the consumer too", async ({ page }) => {
  await openTraffic(page, "range=6h&env=production&status=4xx&consumer=c_beta");
  await rowOf(page, "/orders/{id}").getByRole("link", { name: "/orders/{id}", exact: true }).click();
  expect(await exploreScope(page)).toEqual({
    range: "6h",
    from: null,
    to: null,
    filters: ["env:eq:production", `app:eq:${SHOP_APP}`, "method:eq:GET", "status:eq:4xx", "path:eq:/orders/{id}", "consumer:eq:c_beta"],
  });
  await expect(loggedPaths(page)).toHaveText(["/orders/1004"]);
});

test("under a status filter an error count opens only the codes it counts", async ({ page }) => {
  await post("/__fake/requests", { project: "shop", rows: [...ROWS, row(6, { status_code: 500 })] });
  await openTraffic(page, "range=6h&env=production&status=4xx,503");
  await rowOf(page, "/orders/{id}").getByRole("link", { name: /5xx responses in Explore/ }).click();
  expect((await exploreScope(page)).filters).toEqual(["env:eq:production", `app:eq:${SHOP_APP}`, "method:eq:GET", "status:eq:503", "path:eq:/orders/{id}"]);
  // The 503, not the 500.
  await expect(loggedPaths(page)).toHaveText(["/orders/1002"]);
});
