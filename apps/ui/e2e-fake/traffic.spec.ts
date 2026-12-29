// Traffic (#592) against the fake identity (e2e-fake/fake-identity.ts), which plays the query
// role: `GET /traffic/summary`, `/traffic/timeseries` and `/traffic/endpoints` answer what
// `/__fake/traffic` seeded, per environment; `/__fake/query-down` makes them answer 503. No email
// is sent by any test here.
import AxeBuilder from "./axe";
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const PAGE = "/project/shop/traffic";

const bucket = (i: number) => new Date(Date.UTC(2026, 10, 5, 10, 0) + i * 15 * 60_000).toISOString();

const SUMMARY = {
  from: "",
  to: "",
  requests: 12_400,
  client_errors: 310,
  server_errors: 62,
  error_rate: 0.03,
  p50_ms: 38.2,
  p95_ms: 412.6,
  p99_ms: 1240,
  requests_per_minute: 8.61,
  current_per_minute: 12,
  apdex: 0.912,
};

const POINTS = [
  { ts: bucket(0), requests: 3000, client_errors: 60, server_errors: 0, p95_ms: 380 },
  { ts: bucket(1), requests: 3400, client_errors: 100, server_errors: 12, p95_ms: 420 },
  { ts: bucket(2), requests: 2600, client_errors: 50, server_errors: 40, p95_ms: 610 },
  { ts: bucket(3), requests: 3400, client_errors: 100, server_errors: 10, p95_ms: 300 },
];

const ENDPOINTS = [
  { method: "GET", path: "/orders/{id}", requests: 8200, client_errors: 290, server_errors: 2, error_rate: 0.035, p50_ms: 31, p95_ms: 220.4, apdex: 0.97 },
  { method: "POST", path: "/charge", requests: 4200, client_errors: 20, server_errors: 60, error_rate: 0.019, p50_ms: 410, p95_ms: 1820, apdex: 0.61 },
];

const PRODUCTION = {
  summary: { ...SUMMARY, requests: 9000, client_errors: 90, server_errors: 9, p95_ms: 388, apdex: 0.95 },
  points: POINTS.slice(0, 2),
  endpoints: ENDPOINTS.slice(0, 1).map((e) => ({ ...e, requests: 9000 })),
};

async function seed(envs: Record<string, unknown> = { "": { summary: SUMMARY, points: POINTS, endpoints: ENDPOINTS }, production: PRODUCTION }) {
  const res = await fetch(`${IDENTITY}/__fake/traffic`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", envs }),
  });
  expect(res.status).toBe(204);
}

async function queryDown(down: boolean) {
  await fetch(`${IDENTITY}/__fake/query-down`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", down }),
  });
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

async function signIn(page: Page, next = PAGE) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: allEnvs(next) }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

/** The totals over the chart: requests, error share, p95 and consumers. */
const totals = (page: Page) => page.locator(".tr-totals__line");
const plot = (page: Page) => page.getByRole("group", { name: /^Requests over time: / });
const endpointsTable = (page: Page) => page.getByRole("table", { name: "Endpoints" });
/** The endpoints with traffic; routes declared without any have a group of their own. */
const endpointRows = (page: Page) => endpointsTable(page).locator("tbody").first().locator("tr");
const timeRange = (page: Page) => page.getByRole("region", { name: "Filters" }).getByRole("button", { name: /^Time range: / });
/** The title row's App or Environment select. */
const scopeSelect = (page: Page, field: "App" | "Environment") => page.getByRole("group", { name: "Scope" }).getByRole("button", { name: new RegExp(`^${field}: `) });

/** Waits until the client drew the chart at its real width: from then on the page answers clicks and keys. */
const drawn = (page: Page) => expect(plot(page)).toHaveAttribute("data-measured", /^\d+$/);

async function pickRange(page: Page, name: string) {
  await drawn(page);
  await timeRange(page).click();
  await page.getByRole("dialog", { name: "Time range" }).getByRole("radio", { name }).click();
}

async function pickScope(page: Page, field: "App" | "Environment", name: string | RegExp) {
  await drawn(page);
  await scopeSelect(page, field).click();
  await page.getByRole("dialog", { name: `${field}s` }).getByRole("link", { name }).click();
}

/** The chart's tooltip at bucket `i` (0-based), reached with the keyboard. */
async function tipAt(page: Page, i: number) {
  await drawn(page);
  await plot(page).focus();
  await page.keyboard.press("Home");
  for (let k = 0; k < i; k++) await page.keyboard.press("ArrowRight");
  return plot(page).locator(".exc-tip");
}

/** The request log behind the App and Environment selects' values; null puts the default back. */
async function seedRequests(rows: Record<string, unknown>[] | null) {
  const res = await fetch(`${IDENTITY}/__fake/requests`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", rows: rows?.map((r, i) => ({ ...REQUEST, id: `req_${i}`, timestamp: new Date(Date.now() - (i + 1) * 60_000).toISOString(), ...r })) ?? null }),
  });
  expect(res.status).toBe(204);
}

const REQUEST = {
  method: "GET",
  path: "/orders/{id}",
  raw_path: "/orders/1",
  status_code: 200,
  response_time_ms: 42,
  request_size: 0,
  response_size: 12,
  environment: "production",
  ip_address: "203.0.113.7",
  consumer_id: "",
  consumer_name: "",
  consumer_group: "",
  sampled: true,
  trace_id: "",
};

async function seedConsumers(summary?: { consumers: number; new: number; returning: number }) {
  await fetch(`${IDENTITY}/__fake/consumers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "shop", summary }) });
}

/** Keeps the sidebar open; folded, it shows its links only while hovered. */
const openSidebar = (page: Page) => page.addInitScript(() => localStorage.setItem("apilens.sidebar.mode", "expanded"));

/** Clicks the middle of a cell, whatever lies on top there, as a person would. */
async function clickCell(page: Page, row: number, column: string) {
  const cell = endpointRows(page).nth(row).locator(`td[data-label="${column}"]`);
  await cell.scrollIntoViewIfNeeded();
  const box = await cell.boundingBox();
  if (!box) throw new Error(`the ${column} cell has no box`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Puts back shop's one app. */
const resetApps = () => fetch(`${IDENTITY}/__fake/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apps: [] }) });

test.afterEach(async () => {
  await resetApps();
  await queryDown(false);
  // Other specs read shop's traffic from the requests the fake edge stored.
  await seed({});
  await seedRequests(null);
  await seedConsumers();
});

test("shows the totals, the status-split chart and the endpoints", async ({ page }) => {
  await openSidebar(page);
  await seed();
  await seedConsumers({ consumers: 2, new: 1, returning: 1 });
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Traffic");
  await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Traffic" })).toHaveAttribute("aria-current", "page");

  await expect(totals(page)).toHaveText("12,400 requests · 0.5% errors · 413 ms p95 · 2 consumers");
  const legend = page.locator(".exc-legend__item");
  await expect(legend.locator(".exc-legend__lv")).toHaveText(["Success", "Warning", "Error"]);
  await expect(legend.locator(".exc-legend__n")).toHaveText(["12k", "310", "62"]);
  for (const [i, n] of ["12,028", "310", "62"].entries()) await expect(legend.nth(i)).toHaveAttribute("title", `${n} requests`);

  // One bar per bucket, its values in the tooltip; the levels differ in color too.
  await expect(plot(page)).toHaveAttribute("aria-label", "Requests over time: 12,400 requests from 10:00 to 11:00 UTC");
  await expect(plot(page).locator("g[data-bucket]")).toHaveCount(4);
  const tip = await tipAt(page, 1);
  await expect(tip.locator(".exc-tip__when")).toHaveText("05 Nov 26, 10:15 – 10:30");
  await expect(tip.locator(".exc-tip__lv")).toHaveText(["Requests", "Success", "Warning", "Error"]);
  await expect(tip.locator(".exc-tip__n")).toHaveText(["3,400", "3,288", "100", "12"]);
  await expect(plot(page).locator(".exc-focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  const fill = (cls: string) => plot(page).locator(cls).first().evaluate((el) => getComputedStyle(el).fill);
  expect(new Set([await fill(".exc-ok"), await fill(".exc-4xx"), await fill(".exc-5xx")]).size).toBe(3);

  await expect(endpointsTable(page).getByRole("columnheader")).toHaveText(["Method", "Endpoint", "Requests", "4xx", "5xx", "p95", "Apdex"]);
  const rows = endpointRows(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole("cell")).toHaveText(["GET", "/orders/{id}", "8,200", "290 (3.5%)", "2 (<0.1%)", "220 ms", "0.97"]);
  await expect(rows.nth(1).getByRole("cell")).toHaveText(["POST", "/charge", "4,200", "20 (0.5%)", "60 (1.4%)", "1.82 s", "0.61"]);

  const a11y = await new AxeBuilder({ page }).include(".tr").analyze();
  expect(a11y.violations).toEqual([]);

  // p50 starts hidden; the Columns menu shows it.
  await expect(rows.locator('[data-col="p50"]').first()).toBeHidden();
  await page.getByRole("toolbar", { name: "Traffic actions" }).getByRole("button", { name: "Columns" }).click();
  await page.getByRole("dialog", { name: "Columns" }).getByRole("checkbox", { name: "p50" }).check();
  await expect(endpointsTable(page).getByRole("columnheader", { name: "p50" })).toBeVisible();
  await expect(rows.locator('[data-col="p50"]')).toHaveText(["31 ms", "410 ms"]);
});

test("draws the chart at its measured width on first load, never blank", async ({ page }) => {
  await seed();
  await signIn(page);
  const expectDrawnToFit = async () => {
    // The client measured the plot box and draws at its real width (v1 drew at width(-1) and late).
    await drawn(page);
    const { measured, box, viewBox } = await plot(page).evaluate((el) => ({
      measured: Number(el.getAttribute("data-measured")),
      box: Math.round(el.getBoundingClientRect().width),
      viewBox: el.querySelector("svg")?.getAttribute("viewBox"),
    }));
    expect(measured).toBeGreaterThan(0);
    expect(Math.abs(measured - box)).toBeLessThanOrEqual(1);
    expect(viewBox).toBe(`0 0 ${measured} 60`);
    return measured;
  };
  const before = await expectDrawnToFit();
  await expect(plot(page).locator(".exc-ok")).toHaveCount(4);
  for (const bar of await plot(page).locator(".exc-ok").all()) {
    const b = await bar.boundingBox();
    expect(b && b.width > 1 && b.height > 1).toBe(true);
  }

  // Resizing redraws at the new width.
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(plot(page)).not.toHaveAttribute("data-measured", String(before));
  await expect(async () => void (await expectDrawnToFit())).toPass({ timeout: 5000 });
});

test("labels 3–5 times under their bars, in the display time zone (#1004)", async ({ page }) => {
  await seed();
  await signIn(page);
  await drawn(page);
  // Four 15-minute buckets from 10:00 UTC.
  await expect(plot(page)).toHaveAttribute("aria-label", /from 10:00 to 11:00 UTC$/);
  const labels = page.locator(".exc-tick");
  const ticks = await labels.allTextContents();
  expect(ticks.length).toBeGreaterThanOrEqual(3);
  expect(ticks.length).toBeLessThanOrEqual(5);
  expect(ticks.slice(0, 2)).toEqual(["10:00", "10:15"]);
  for (const i of [0, 1]) {
    const label = await labels.nth(i).boundingBox();
    const bar = await plot(page).locator(".exc-ok").nth(i).boundingBox();
    if (!label || !bar) throw new Error("no label or bar");
    expect(Math.abs(label.x + label.width / 2 - bar.x - bar.width / 2)).toBeLessThanOrEqual(1.5);
  }
});

test("draws the chart before JavaScript runs", async ({ browser }) => {
  // Server-rendered at the fixed viewBox, stretched to the box: the first paint already has bars.
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await seed();
  await signIn(page);
  await expect(plot(page).locator("svg")).toHaveAttribute("viewBox", "0 0 960 60");
  await expect(plot(page).locator(".exc-ok")).toHaveCount(4);
  await context.close();
});

test("opens an endpoint's requests in Explore from its row, keeping the scope", async ({ page }) => {
  await seed();
  await signIn(page, `${PAGE}?range=7d`);
  const link = endpointsTable(page).getByRole("link", { name: "/charge", exact: true });
  await expect(link).toHaveAttribute("href", "/project/shop/explore?range=7d&method=POST&path=%2Fcharge");
  // The link covers its row: a click anywhere on the row follows it, but for the error counts and
  // p95, which open their own requests in Explore (#977).
  for (const column of ["Requests", "Method"]) {
    await clickCell(page, 1, column);
    await page.waitForURL((url) => url.pathname === "/project/shop/explore" && url.searchParams.has("filter"));
    const scope = new URL(page.url()).searchParams;
    expect(scope.get("range")).toBe("7d");
    expect(scope.getAll("filter")).toEqual(["method:eq:POST", "path:eq:/charge"]);
    await page.goBack();
  }
});

test("filters by range and environment, kept in the URL", async ({ page }) => {
  await seed();
  await seedRequests([{}]);
  await signIn(page);
  await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 24 hours");
  await pickRange(page, "Last 1 hour");
  await page.waitForURL(/range=1h/);
  await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 60 minutes");

  await expect(scopeSelect(page, "Environment")).toHaveAccessibleName("Environment: All environments");
  await pickScope(page, "Environment", /^production/);
  await page.waitForURL(/range=1h&env=production/);
  await expect(scopeSelect(page, "Environment")).toHaveAccessibleName("Environment: production");
  await expect(totals(page)).toHaveText(/^9,000 requests · 0\.1% errors · 388 ms p95/);
  await expect(plot(page)).toHaveAttribute("aria-label", "Requests over time: 6,400 requests from 10:00 to 10:30 UTC");
  await expect(plot(page).locator("g[data-bucket]")).toHaveCount(2);
  await expect(endpointRows(page)).toHaveCount(1);
  await expect(endpointsTable(page).getByRole("link", { name: "/orders/{id}", exact: true })).toHaveAttribute(
    "href",
    "/project/shop/explore?range=1h&env=production&method=GET&path=%2Forders%2F%7Bid%7D",
  );
  // Another range keeps the environment.
  await pickRange(page, "Last 7 days");
  await page.waitForURL((url) => `${url.pathname}${url.search}` === "/project/shop/traffic?range=7d&env=production");
});

test("without a range or environment in the URL: the range covering the first data, production, then the last choice (#993)", async ({ page }) => {
  const ingested = (last_at: string | null) =>
    fetch(`${IDENTITY}/__fake/ingested`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "shop", last_at }) });
  await seed();
  // A project whose first request arrived 30 minutes ago reads the last hour, in production.
  await ingested(new Date(Date.now() - 30 * 60_000).toISOString());
  try {
    const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next: PAGE }) });
    const { code } = (await res.json()) as { code: string };
    await page.goto(`/auth/callback?code=${code}`);
    await page.waitForURL((url) => url.pathname === PAGE);
    await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 60 minutes");
    await expect(scopeSelect(page, "Environment")).toHaveAccessibleName("Environment: production");
    await expect(totals(page)).toHaveText(/^9,000 requests/);
    // A picked range is always named in the URL, so 24 hours stays 24 hours.
    await pickRange(page, "Last 24 hours");
    await page.waitForURL((url) => `${url.pathname}${url.search}` === "/project/shop/traffic?range=24h&env=production");
    await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 24 hours");

    // Three days of data: the last 7 days.
    await ingested(new Date(Date.now() - 3 * 86_400_000).toISOString());
    await page.goto(PAGE);
    await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 7 days");

    // The last environment chosen is remembered for the project, "All environments" too.
    await pickScope(page, "Environment", "Show all environments");
    await page.waitForURL((url) => url.searchParams.get("env") === "all");
    await page.goto(PAGE);
    await page.waitForURL((url) => url.searchParams.get("env") === "all");
    await expect(scopeSelect(page, "Environment")).toHaveAccessibleName("Environment: All environments");
    await expect(totals(page)).toHaveText(/^12,400 requests · 0\.5% errors · 413 ms p95/);
  } finally {
    await ingested(null);
  }
});

test("the range and environment travel with the sidebar (#992)", async ({ page }) => {
  await openSidebar(page);
  await seed();
  await signIn(page, "/project/shop/traffic?range=7d&env=production");
  await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 7 days");
  const views = page.getByRole("navigation", { name: "Pages" });
  await expect(views.getByRole("link", { name: "Explore" })).toHaveAttribute("href", "/project/shop/explore?range=7d&env=production");
  await expect(page.getByRole("link", { name: "Access", exact: true })).toHaveAttribute("href", "/project/shop/access?range=7d&env=production");
  await expect(page.getByRole("link", { name: "Project settings" })).toHaveAttribute("href", "/project/shop/settings?range=7d&env=production");

  await views.getByRole("link", { name: "Explore" }).click();
  await page.waitForURL((url) => url.pathname === "/project/shop/explore" && url.searchParams.has("filter"));
  const scope = new URL(page.url()).searchParams;
  expect(scope.get("range")).toBe("7d");
  expect(scope.getAll("filter")).toEqual(["env:eq:production"]);
  // And back.
  await views.getByRole("link", { name: "Traffic" }).click();
  await page.waitForURL((url) => url.pathname === PAGE);
  await expect(timeRange(page)).toHaveAccessibleName("Time range: Last 7 days");
  await expect(scopeSelect(page, "Environment")).toHaveAccessibleName("Environment: production");
});

test("pages the endpoints table in the URL, starting again at page 1 when the scope changes", async ({ page }) => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...ENDPOINTS[0], path: `/items/${String(i).padStart(2, "0")}`, requests: 1000 - i }));
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints: many }, production: { ...PRODUCTION, endpoints: many.slice(0, 3) } });
  await seedRequests([{}]);
  await signIn(page);
  const pages = page.getByRole("navigation", { name: "Endpoints pages" });
  await expect(pages).toContainText("Showing 1–25 of 30");
  await expect(endpointsTable(page).locator("tbody tr")).toHaveCount(25);
  await pages.getByRole("link", { name: /Next/ }).click();
  await page.waitForURL(/page=2/);
  await expect(pages).toContainText("Showing 26–30 of 30");
  await expect(endpointsTable(page).locator("tbody tr")).toHaveCount(5);
  await expect(endpointsTable(page).getByRole("link", { name: "/items/29" })).toBeVisible();
  // A page past the end shows the last page.
  await page.goto(allEnvs(`${PAGE}?page=9`));
  await expect(pages).toContainText("Showing 26–30 of 30");
  // A narrower scope drops the page; one page of rows has no controls.
  await pickScope(page, "Environment", /^production/);
  await page.waitForURL((url) => url.searchParams.get("env") === "production" && !url.searchParams.has("page"));
  await expect(endpointsTable(page).locator("tbody tr")).toHaveCount(3);
  await expect(pages).toHaveCount(0);
});

test("sorts the endpoints table by any column, in the URL, with aria-sort (#1001)", async ({ page }) => {
  const many = [
    ...ENDPOINTS,
    { method: "GET", path: "/users", requests: 600, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 12, p95_ms: 90, apdex: 0.99 },
    { method: "GET", path: "/health", requests: 0, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 0, p95_ms: 0, apdex: null },
  ];
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints: many } });
  await signIn(page, `${PAGE}?range=6h`);
  const table = endpointsTable(page);
  const paths = () => table.locator("tbody .tr-ep code");
  const header = (name: string) => table.getByRole("columnheader", { name, exact: true });

  // Busiest first by default, as the API lists them.
  await expect(header("Requests")).toHaveAttribute("aria-sort", "descending");
  await expect(header("p95")).not.toHaveAttribute("aria-sort", /./);
  await expect(paths()).toHaveText(["/orders/{id}", "/charge", "/users", "/health"]);

  // A column sorts largest first, then the other way; the scope stays in the URL.
  await header("p95").getByRole("link").click();
  await page.waitForURL((url) => url.searchParams.get("sort") === "p95" && url.searchParams.get("dir") === "desc" && url.searchParams.get("range") === "6h");
  await expect(header("p95")).toHaveAttribute("aria-sort", "descending");
  await expect(header("Requests")).not.toHaveAttribute("aria-sort", /./);
  await expect(paths()).toHaveText(["/charge", "/orders/{id}", "/users", "/health"]);
  await header("p95").getByRole("link").click();
  await page.waitForURL((url) => url.searchParams.get("dir") === "asc");
  await expect(header("p95")).toHaveAttribute("aria-sort", "ascending");
  await expect(paths()).toHaveText(["/health", "/users", "/orders/{id}", "/charge"]);

  // Apdex sorts worst first; endpoints without a score go last.
  await header("Apdex").getByRole("link").click();
  await page.waitForURL((url) => url.searchParams.get("sort") === "apdex");
  await expect(header("Apdex")).toHaveAttribute("aria-sort", "ascending");
  await expect(paths()).toHaveText(["/charge", "/orders/{id}", "/users", "/health"]);

  // Endpoint sorts A to Z; a sorted link survives a reload.
  await header("Endpoint").getByRole("link").click();
  await page.waitForURL((url) => url.searchParams.get("sort") === "endpoint");
  await page.reload();
  await expect(header("Endpoint")).toHaveAttribute("aria-sort", "ascending");
  await expect(paths()).toHaveText(["/charge", "/health", "/orders/{id}", "/users"]);

  const a11y = await new AxeBuilder({ page }).include("table.tr-table").analyze();
  expect(a11y.violations).toEqual([]);
});

test("sorts before paging and starts again at page 1 (#1001)", async ({ page }) => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...ENDPOINTS[0], path: `/items/${String(i).padStart(2, "0")}`, requests: 1000 - i, p95_ms: 10 + i }));
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints: many } });
  await signIn(page, `${PAGE}?page=2`);
  await endpointsTable(page).getByRole("columnheader", { name: "p95", exact: true }).getByRole("link").click();
  await page.waitForURL((url) => url.searchParams.get("sort") === "p95" && !url.searchParams.has("page"));
  // The slowest of all 30 heads page 1, not the slowest of the first 25.
  await expect(endpointsTable(page).locator("tbody .tr-ep code").first()).toHaveText("/items/29");
});

test("collapses routes declared without traffic into one group under the table (#1003)", async ({ page }) => {
  const declared = (method: string, path: string) => ({ method, path, requests: 0, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 0, p95_ms: 0, apdex: null, discovered_only: true });
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints: [...ENDPOINTS, declared("GET", "/health"), declared("DELETE", "/orders/{id}")] } });
  await signIn(page);
  // Only the endpoints with traffic are rows: no "0 / 0 ms / n/a" row reads like a fast endpoint.
  await expect(endpointRows(page)).toHaveCount(2);
  const health = endpointsTable(page).getByRole("link", { name: "/health" });
  await expect(health).toHaveCount(0);

  await drawn(page);
  const toggle = endpointsTable(page).getByRole("button", { name: "Declared routes without traffic 2 Your apps declared these, but none was called in the last 24 hours." });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const rows = endpointsTable(page).getByRole("rowgroup", { name: "2 declared routes without traffic" }).getByRole("row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole("cell")).toHaveText(["GET", "/health", "No requests"]);
  await expect(rows.nth(1).getByRole("cell")).toHaveText(["DELETE", "/orders/{id}", "No requests"]);
  // The drill-down keeps the page's scope (D4 of #963).
  await expect(health).toHaveAttribute("href", "/project/shop/explore?range=24h&method=GET&path=%2Fhealth");

  const a11y = await new AxeBuilder({ page }).include(".tr-sec--table").analyze();
  expect(a11y.violations).toEqual([]);
});

test("finds an endpoint by path in the filter bar, keeping the scope and sort (#1003)", async ({ page }) => {
  const declared = { method: "GET", path: "/orders/export", requests: 0, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 0, p95_ms: 0, apdex: null, discovered_only: true };
  const many = [...ENDPOINTS, { method: "GET", path: "/users", requests: 600, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 12, p95_ms: 90, apdex: 0.99 }, declared];
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints: many } });
  await signIn(page, `${PAGE}?range=6h&sort=p95&dir=asc`);
  const paths = () => endpointRows(page).locator(".tr-ep code");
  await expect(paths()).toHaveText(["/users", "/orders/{id}", "/charge"]);

  await drawn(page);
  await page.getByRole("combobox", { name: "Filter traffic" }).click();
  await page.getByRole("listbox", { name: "Fields" }).getByRole("option", { name: "Endpoint", exact: true }).click();
  const value = page.getByRole("combobox", { name: "Value for Endpoint" });
  const found = page.getByRole("listbox", { name: "Endpoint values" });
  await value.fill("/nothing");
  await expect(found).toContainText("Nothing matches “/nothing”.");
  await expect(found.getByRole("option")).toHaveCount(0);
  // Any case; the declared routes are searched too.
  await value.fill("ORDERS");
  await expect(found.locator(".exp-menu__text")).toHaveText(["/orders/{id}", "/orders/export"]);
  await value.press("Enter");
  const at = (path: string | null) => (url: URL) =>
    url.searchParams.get("path") === path && url.searchParams.get("range") === "6h" && url.searchParams.get("env") === "all" && url.searchParams.get("sort") === "p95" && url.searchParams.get("dir") === "asc";
  await page.waitForURL(at("/orders/{id}"));
  await expect(paths()).toHaveText(["/orders/{id}"]);

  // Removing the filter keeps the rest.
  await page.getByRole("list", { name: "Active filters" }).getByRole("button", { name: "Remove filter: Endpoint is /orders/{id}" }).click();
  await page.waitForURL(at(null));
  await expect(paths()).toHaveText(["/users", "/orders/{id}", "/charge"]);

  const a11y = await new AxeBuilder({ page }).include(".tr-sec--table").analyze();
  expect(a11y.violations).toEqual([]);
});

test("stays live with a pause", async ({ page }) => {
  await seed();
  await signIn(page);
  await drawn(page);
  const live = page.getByRole("toolbar", { name: "Traffic actions" }).getByRole("button", { name: "Live", exact: true });
  await expect(live).toHaveText("Live");
  await expect(live).toHaveAttribute("aria-pressed", "true");
  await live.click();
  await expect(live).toHaveText("Paused");
  await expect(live).toHaveAttribute("aria-pressed", "false");
  await live.click();
  await expect(live).toHaveText("Live");
  await expect(live).toHaveAttribute("aria-pressed", "true");
});

test("says so when there is no traffic in the scope", async ({ page }) => {
  await seed({ "": { summary: { ...SUMMARY, requests: 0, client_errors: 0, server_errors: 0, apdex: null }, points: [], endpoints: [] } });
  await signIn(page, `${PAGE}?range=6h`);
  await expect(page.getByRole("status").filter({ hasText: "No requests in the last 6 hours." })).toBeVisible();
  await expect(endpointsTable(page)).toHaveCount(0);
});

test("says so when the query API cannot answer, with a way to try again", async ({ page }) => {
  await seed();
  await queryDown(true);
  await signIn(page);
  const alert = page.getByRole("alert").filter({ hasText: "We couldn’t load traffic just now." });
  await expect(alert).toBeVisible();
  await queryDown(false);
  await alert.getByRole("link", { name: "Try again" }).click();
  await expect(endpointsTable(page).locator("tbody tr")).toHaveCount(2);
});

// Compared with the previous period -----------------------------------------------------------------

const PREVIOUS = { ...SUMMARY, requests: 10_000, server_errors: 20, p95_ms: 500 };
const COMPARED = {
  "": { summary: { ...SUMMARY, previous: PREVIOUS }, points: POINTS, endpoints: ENDPOINTS },
  production: { ...PRODUCTION, summary: { ...PRODUCTION.summary, previous: { ...PREVIOUS, requests: 12_000, server_errors: 60, p95_ms: 194 } } },
};
const changes = (page: Page) => totals(page).locator(".tr-change");
/** What a screen reader gets for each change. */
const spoken = (page: Page) => totals(page).locator(".tr-change + .tr-vh");

test("compares requests, errors and p95 with the previous period, under the page's filters", async ({ page }) => {
  await seed(COMPARED);
  await signIn(page);
  await expect(changes(page)).toHaveText(["▲ 24.0%", "▲ 0.3 pts worse", "▼ 17.5% better"]);
  await expect(spoken(page)).toHaveText(["up 24.0%", "up 0.3 percentage points, worse", "down 17.5%, better"]);
  for (const c of await changes(page).all()) await expect(c).toHaveAttribute("aria-hidden", "true");
  await expect(totals(page)).toContainText("vs previous 24 hours");

  // The environment's own previous period, and the range's name.
  await signIn(page, `${PAGE}?env=production&range=7d`);
  await expect(changes(page)).toHaveText(["▼ 25.0%", "▼ 0.4 pts better", "▲ 100.0% worse"]);
  await expect(totals(page)).toContainText("vs previous 7 days");
});

test("follows a refresh, and shows no change without earlier data", async ({ page }) => {
  await seed(COMPARED);
  await signIn(page);
  await drawn(page);
  const refresh = page.getByRole("toolbar", { name: "Traffic actions" }).getByRole("button", { name: "Refresh", exact: true });
  await expect(changes(page)).toHaveCount(3);

  // Equal numbers, no errors before, and no response times before.
  await seed({ "": { ...COMPARED[""], summary: { ...SUMMARY, previous: { ...SUMMARY, server_errors: 0, p95_ms: 0 } } } });
  await refresh.click();
  await expect(changes(page)).toHaveText(["no change", "▲ 0.5 pts worse"]);

  await seed();
  await refresh.click();
  await expect(changes(page)).toHaveCount(0);
  await expect(totals(page)).toHaveText(/^12,400 requests · 0\.5% errors · 413 ms p95/);
  await expect(totals(page)).not.toContainText("previous");
});

test("the changes fit beside the legend or above the chart, in both themes", async ({ page }) => {
  test.slow(); // ten sizes and themes, each checked with axe
  await seed({ ...COMPARED, "": { ...COMPARED[""], summary: { ...SUMMARY, requests: 1_234_567, server_errors: 152_345, p95_ms: 12_340, previous: { ...PREVIOUS, requests: 1000, server_errors: 1, p95_ms: 5000 } } } });
  await seedConsumers({ consumers: 12_345, new: 1, returning: 1 });
  await signIn(page);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1600, 1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(allEnvs(PAGE));
      await drawn(page);
      await expect(changes(page)).toHaveText(["▲ >999%", "▲ 12.2 pts worse", "▲ 146.8% worse"]);
      for (const part of await totals(page).locator(".tr-totals__part").all()) await expect(part).toBeInViewport({ ratio: 1 });
      expect(await tooWide(page), `${theme} ${width}`).toEqual(FITS);
      // No number lies over a level of the legend.
      const overlap = await page.locator(".tr-over").evaluate((over) => {
        const boxes = (sel: string) => [...over.querySelectorAll(sel)].map((el) => el.getBoundingClientRect());
        return boxes(".tr-totals__part").some((a) => boxes(".exc-legend__item").some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
      });
      expect(overlap, `${theme} ${width}`).toBe(false);
      const a11y = await new AxeBuilder({ page }).include(".tr-over").analyze();
      expect(a11y.violations).toEqual([]);
      // CI keeps `endpoint-*.png` as the screens artifact.
      if (width !== 320) await page.screenshot({ path: test.info().outputPath(`endpoint-traffic-change-${theme}-${width}.png`) });
    }
  }
});

// Phones -------------------------------------------------------------------------------------------

const PHONE = { width: 390, height: 844 };

/** How much wider than the screen the page is, and which of its parts reach past the right edge. */
const tooWide = (page: Page) =>
  page.locator(".app-main").evaluate((main) => {
    const edge = main.getBoundingClientRect().left + main.clientWidth;
    const parts: string[] = [];
    const look = (el: Element) => {
      for (const child of el.children) {
        if (child.getBoundingClientRect().right > edge + 1) parts.push(`${child.tagName.toLowerCase()}.${child.getAttribute("class") ?? ""}`);
        // What a part clips or scrolls inside itself does not widen the page.
        if (getComputedStyle(child).overflowX === "visible") look(child);
      }
    };
    look(main);
    return { by: Math.max(0, main.scrollWidth - main.clientWidth), parts };
  });
const FITS = { by: 0, parts: [] };

/** The time labels under the chart sit inside it: none is cut off or widens the page. */
async function expectTicksInside(page: Page) {
  const ticks = page.locator(".exc-tick");
  expect(await ticks.count()).toBeGreaterThanOrEqual(2);
  const box = await page.locator("section.exc").boundingBox();
  for (const t of await ticks.all()) {
    const b = await t.boundingBox();
    expect(b && box && b.x >= box.x - 1 && b.x + b.width <= box.x + box.width + 1, `the label ${await t.textContent()}`).toBe(true);
  }
}

test("stacks at phone width without sideways scrolling", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await seed();
  await signIn(page);
  await expect(endpointsTable(page).locator("tbody tr")).toHaveCount(2);
  await drawn(page);
  expect(await tooWide(page)).toEqual(FITS);
  await expectTicksInside(page);

  // The title row shows the page's whole name and every action, Live too.
  const name = page.getByRole("heading", { level: 1 }).getByText("Traffic", { exact: true });
  expect(await name.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth), "the title is cut off").toBe(true);
  const actions = page.getByRole("toolbar", { name: "Traffic actions" });
  for (const action of ["Save view", "Refresh", "Columns", "Export endpoints", "Keyboard shortcuts", "Live"]) {
    await expect(actions.getByRole("button", { name: action, exact: true })).toBeInViewport({ ratio: 1 });
  }

  // The row's ⋯ button stays on the row and opens its menu.
  const row = endpointsTable(page).locator("tbody tr").filter({ hasText: "/charge" });
  await row.hover();
  await row.getByRole("button", { name: "Actions for Endpoint" }).click();
  await expect(page.getByRole("menu", { name: "Actions for Endpoint" })).toBeInViewport({ ratio: 1 });
});

test("fits a phone before JavaScript has measured the chart", async ({ browser }) => {
  // The server draws the chart 960 px wide; the first paint must not be wider than the screen.
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: PHONE });
  const page = await context.newPage();
  await seed();
  await signIn(page);
  await expect(page.locator(".exc-ok")).toHaveCount(4);
  await expect(page.locator("[data-measured]")).toHaveCount(0);
  expect(await tooWide(page)).toEqual(FITS);
  await expectTicksInside(page);
  await context.close();
});

test("on a phone the filter menu opens on the screen, with filters set too", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await seed();
  await signIn(page, `${PAGE}?env=production&range=7d`);
  await expect(page.getByRole("button", { name: "Remove filter: Environment is production" })).toBeVisible();
  await page.getByRole("combobox", { name: "Filter traffic" }).click();
  await expect(page.getByRole("listbox", { name: "Fields" })).toBeInViewport({ ratio: 1 });
  expect(await tooWide(page)).toEqual(FITS);
});

test("on a phone the filters wait in the drawer, behind one button (#1004)", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await seed();
  await signIn(page);
  const filters = page.getByRole("toolbar", { name: "Traffic", exact: true }).getByRole("button", { name: "Show filters" });
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  const panel = page.getByRole("region", { name: "Filters" });
  await expect(panel).not.toBeInViewport();
  await filters.click();
  await expect(panel).toBeInViewport();
  await expect(panel.getByRole("button", { name: "Time range: Last 24 hours" })).toBeInViewport({ ratio: 1 });
});

test("on a phone the declared routes stay folded until opened (#1003)", async ({ page }) => {
  const declared = { method: "GET", path: "/health", requests: 0, client_errors: 0, server_errors: 0, error_rate: 0, p50_ms: 0, p95_ms: 0, apdex: null, discovered_only: true };
  await page.setViewportSize(PHONE);
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints: [...ENDPOINTS, declared] } });
  await signIn(page);
  const toggle = endpointsTable(page).getByRole("button", { name: /^Declared routes without traffic/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(endpointsTable(page).getByRole("link", { name: "/health" })).toHaveCount(0);
  await toggle.click();
  await expect(endpointsTable(page).getByRole("link", { name: "/health" })).toBeVisible();
  expect(await tooWide(page)).toEqual(FITS);
});

// The endpoint row menu (#600) ---------------------------------------------------------------

const rowMenu = (page: Page, ep: string) => page.getByRole("menu", { name: `Settings for ${ep}` });

async function openRowMenu(page: Page, ep: string) {
  await endpointsTable(page).getByRole("button", { name: `Settings for ${ep}` }).click();
  const menu = rowMenu(page, ep);
  await expect(menu).toBeVisible();
  // The settings load when the menu opens.
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toBeEnabled();
  return menu;
}

test("the row menu marks 404 as expected and takes it back", async ({ page }) => {
  await seed();
  await signIn(page);
  const trigger = endpointsTable(page).getByRole("button", { name: "Settings for GET /orders/{id}" });
  await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  let menu = await openRowMenu(page, "GET /orders/{id}");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByRole("menuitemcheckbox")).toHaveText(["Mark 404 as expected", "Exclude from metrics"]);
  await expect(menu.getByRole("menuitem", { name: /^Response time threshold/ })).toContainText("App default");
  const a11y = await new AxeBuilder({ page }).include(".org-pop").analyze();
  expect(a11y.violations).toEqual([]);

  const mark = menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" });
  await expect(mark).toHaveAttribute("aria-checked", "false");
  await mark.click();
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "GET /orders/{id} no longer counts 404 responses as client errors." })).toBeVisible();

  menu = await openRowMenu(page, "GET /orders/{id}");
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" }).click();
  await expect(page.getByRole("status").filter({ hasText: "GET /orders/{id} counts 404 responses as client errors again." })).toBeVisible();
  menu = await openRowMenu(page, "GET /orders/{id}");
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("the row menu sets the response time threshold in a small form", async ({ page }) => {
  await seed();
  await signIn(page);
  const menu = await openRowMenu(page, "POST /charge");
  await menu.getByRole("menuitem", { name: /^Response time threshold/ }).click();
  const form = page.getByRole("dialog", { name: "Response time threshold for POST /charge" });
  await expect(form).toBeVisible();
  const field = form.getByRole("textbox", { name: "Response time threshold (ms)" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");

  await field.fill("0");
  await form.getByRole("button", { name: "Save threshold" }).click();
  await expect(form.getByRole("alert")).toHaveText("Enter whole milliseconds from 1 to 600,000, or leave it empty for the app default.");
  await expect(field).toHaveAttribute("aria-invalid", "true");

  await field.fill("1500");
  await form.getByRole("button", { name: "Save threshold" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "POST /charge counts requests slower than 1,500 ms as slow." })).toBeVisible();

  // Reopened, the menu and its form show the saved threshold.
  const again = await openRowMenu(page, "POST /charge");
  await expect(again.getByRole("menuitem", { name: /^Response time threshold/ })).toContainText("1,500 ms");
  await again.getByRole("menuitem", { name: /^Response time threshold/ }).click();
  await expect(page.getByRole("textbox", { name: "Response time threshold (ms)" })).toHaveValue("1500");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(rowMenu(page, "POST /charge")).toBeVisible();
});

test("the row menu excludes an endpoint from metrics", async ({ page }) => {
  await seed();
  await signIn(page);
  const menu = await openRowMenu(page, "POST /charge");
  await menu.getByRole("menuitemcheckbox", { name: "Exclude from metrics" }).click();
  await expect(page.getByRole("status").filter({ hasText: "POST /charge is excluded from metrics." })).toBeVisible();
  // The table reads itself again and leaves the endpoint out.
  await expect(endpointsTable(page).locator("tbody tr")).toHaveCount(1);
  await expect(endpointsTable(page).getByRole("link", { name: "/charge", exact: true })).toHaveCount(0);

  // The message leads to where it can be included again.
  await page.getByRole("status").filter({ hasText: "is excluded from metrics" }).getByRole("link", { name: "Include it again" }).click();
  await page.waitForURL((url) => url.searchParams.get("path") === "/charge" && url.searchParams.get("method") === "POST");
  await expect(endpointsTable(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Settings for POST /charge" }).click();
  const back = rowMenu(page, "POST /charge").getByRole("menuitemcheckbox", { name: "Exclude from metrics" });
  await expect(back).toHaveAttribute("aria-checked", "true");
  await back.click();
  await expect(page.getByRole("status").filter({ hasText: "POST /charge counts in metrics again." })).toBeVisible();
  await expect(endpointsTable(page).getByRole("link", { name: "/charge", exact: true })).toBeVisible();
});

test("the row menu is read-only without capture.manage", async ({ page }) => {
  await seed();
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: PAGE, capabilities: ["project.read"] }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === PAGE);
  await endpointsTable(page).getByRole("button", { name: "Settings for GET /orders/{id}" }).click();
  const menu = rowMenu(page, "GET /orders/{id}");
  await expect(menu.getByText("Only project admins can change endpoint settings.")).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Response time threshold/ })).toContainText("App default");
  for (const item of await menu.getByRole("menuitemcheckbox").all()) await expect(item).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: /^Response time threshold/ })).toBeDisabled();
});

test("the row menu picks the app when the project has several", async ({ page }) => {
  const shop = "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
  const billing = "8a2d3b4c-5e6f-4a71-9bac-1d2e3f4a5b6c";
  await fetch(`${IDENTITY}/__fake/apps`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apps: [{ id: shop, slug: "shop", name: "Shop" }, { id: billing, slug: "billing", name: "Billing" }] }),
  });
  await seed();
  await signIn(page);
  let menu = await openRowMenu(page, "GET /orders/{id}");
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Shop", "Billing"]);
  await expect(menu.getByRole("menuitemradio", { name: "Shop" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "Billing" }).click();
  await expect(menu.getByRole("menuitemradio", { name: "Billing" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toBeEnabled();
  await menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" }).click();
  await expect(page.getByRole("status").filter({ hasText: "no longer counts 404 responses" })).toBeVisible();

  // Saved for Billing only.
  menu = await openRowMenu(page, "GET /orders/{id}");
  await expect(menu.getByRole("menuitemradio", { name: "Billing" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "Shop" }).click();
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toBeEnabled();
  await expect(menu.getByRole("menuitemcheckbox", { name: "Mark 404 as expected" })).toHaveAttribute("aria-checked", "false");
});

// The app filter and App column (#976) -------------------------------------------------------

const SHOP = "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
const BILLING = "8a2d3b4c-5e6f-4a71-9bac-1d2e3f4a5b6c";

/** Two apps with an endpoint each; Billing alone answers its own totals. */
async function seedTwoApps() {
  const billingSummary = { ...SUMMARY, requests: 4200, client_errors: 20, server_errors: 60, p95_ms: 1820, apdex: 0.61 };
  await fetch(`${IDENTITY}/__fake/apps`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apps: [{ id: SHOP, slug: "shop", name: "Shop" }, { id: BILLING, slug: "billing", name: "Billing", traffic: { summary: billingSummary, points: POINTS } }] }),
  });
  const endpoints = [
    { ...ENDPOINTS[0], app_id: SHOP },
    { ...ENDPOINTS[1], app_id: BILLING },
  ];
  await seed({ "": { summary: SUMMARY, points: POINTS, endpoints } });
  await seedRequests([{ app_id: SHOP }, { app_id: SHOP }, { app_id: BILLING }]);
}

test("filters by app, All apps by default, with an App column whose rows open scoped to their app", async ({ page }) => {
  await seedTwoApps();
  await signIn(page);

  await expect(scopeSelect(page, "App")).toHaveAccessibleName("App: All apps");
  await expect(totals(page)).toHaveText(/^12,400 requests/);
  await expect(endpointsTable(page).getByRole("columnheader")).toHaveText(["Method", "Endpoint", "App", "Requests", "4xx", "5xx", "p95", "Apdex"]);
  const rows = endpointRows(page);
  await expect(rows.nth(0).getByRole("cell").nth(2)).toHaveText("Shop");
  await expect(rows.nth(1).getByRole("cell").nth(2)).toHaveText("Billing");
  // A row is one app's endpoint: its link is that app's.
  await expect(endpointsTable(page).getByRole("link", { name: "/charge", exact: true })).toHaveAttribute("href", `/project/shop/explore?range=24h&app=${BILLING}&method=POST&path=%2Fcharge`);

  // Each cell's ⋯ button sits in its cell and opens its own menu, over the row's link.
  await drawn(page);
  for (const [field, item] of [["Method", "Show only POST"], ["Endpoint", "Show only this endpoint"], ["App", "Show only this app"]]) {
    await rows.nth(1).hover();
    const button = rows.nth(1).getByRole("button", { name: `Actions for ${field}` });
    const b = await button.boundingBox();
    const cell = await rows.nth(1).locator(`td[data-label="${field}"]`).boundingBox();
    expect(b && cell && b.x >= cell.x && b.x + b.width <= cell.x + cell.width + 1 && b.y >= cell.y - 1 && b.y + b.height <= cell.y + cell.height + 1, `the ${field} button is in its cell`).toBe(true);
    await button.click();
    await expect(page.getByRole("menu", { name: `Actions for ${field}` }).getByRole("menuitem", { name: item })).toBeVisible();
    await page.keyboard.press("Escape");
  }

  await scopeSelect(page, "App").click();
  const apps = page.getByRole("dialog", { name: "Apps" });
  await expect(apps.locator(".exs-name")).toHaveText(["Shop", "Billing"]);
  await apps.getByRole("link", { name: /^Billing/ }).click();
  await page.waitForURL(new RegExp(`app=${BILLING}`));
  await expect(scopeSelect(page, "App")).toHaveAccessibleName("App: Billing");
  await expect(totals(page)).toHaveText(/^4,200 requests · 1\.43% errors · 1\.82 s p95/);
  // One app in scope: its rows only, and no App column to repeat it.
  await expect(endpointsTable(page).getByRole("columnheader")).toHaveText(["Method", "Endpoint", "Requests", "4xx", "5xx", "p95", "Apdex"]);
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole("cell").nth(1)).toHaveText("/charge");

  const a11y = await new AxeBuilder({ page }).include(".tr").analyze();
  expect(a11y.violations).toEqual([]);

  // Another range keeps the app.
  await pickRange(page, "Last 7 days");
  await page.waitForURL((url) => `${url.pathname}${url.search}` === `/project/shop/traffic?range=7d&env=all&app=${BILLING}`);
});
