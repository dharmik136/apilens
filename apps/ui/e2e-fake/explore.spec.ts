// Explore request log (#585) and its filters (#586) against the fake identity (e2e-fake/fake-identity.ts), which plays the
// query role: `GET /requests` answers what `/__fake/requests` seeded for shop; `/__fake/query-down`
// makes it answer 503. No email is sent by any test here.
import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const PAGE = "/project/shop/explore";

type Row = Record<string, unknown>;

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

function row(i: number, extra: Row = {}): Row {
  return {
    timestamp: ago(200 + i * 420),
    app_id: "5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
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
    trace_id: `t${String(i).padStart(4, "0")}`,
    ...extra,
  };
}

const ROWS = [
  row(0),
  row(1, { method: "POST", path: "/charge", raw_path: "/charge", status_code: 502, response_time_ms: 2480, response_size: 88, consumer_id: "", consumer_name: "" }),
  row(2, { status_code: 404, response_time_ms: 640, sampled: false, response_size: 0, consumer_name: "", consumer_id: "c_beta" }),
];

async function seed(rows: Row[] | null, environments?: string[]) {
  const res = await fetch(`${IDENTITY}/__fake/requests`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", rows, environments }),
  });
  expect(res.status).toBe(204);
}

/** shop's apps (#975); [] puts back the one default app. */
async function seedApps(apps: { id: string; slug: string; name: string }[]) {
  const res = await fetch(`${IDENTITY}/__fake/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apps }) });
  expect(res.status).toBe(204);
}

async function queryDown(down: boolean) {
  await fetch(`${IDENTITY}/__fake/query-down`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "shop", down }),
  });
}

async function signIn(page: Page, next = PAGE) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
  // The filters are drawn in the browser only: once they are there, the page answers clicks and keys.
  await expect(page.locator(".exf")).toBeAttached();
}

const grid = (page: Page) => page.getByRole("grid", { name: "Requests" });
const bodyRows = (page: Page) => grid(page).locator(".exl-body [role=row]");
const rowAt = (page: Page, i: number) => grid(page).locator(`[data-index="${i}"]`);
const cell = (page: Page, i: number, col: string) => rowAt(page, i).locator(`.exl-cell--${col}`);
const footer = (page: Page) => page.locator(".exl-foot p");
const live = (page: Page) => page.getByRole("button", { name: "Live", exact: true });
const facets = (page: Page) => page.getByRole("region", { name: "Filters" });
const legend = (page: Page) => page.getByRole("group", { name: "Filter by level" });
const pills = (page: Page) => page.getByRole("list", { name: "Active filters" }).getByRole("listitem");
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Explore", exact: true });
const bar = (page: Page) => toolbar(page).getByRole("combobox");
const options = (page: Page) => toolbar(page).getByRole("option");
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Pages" });

const search = (page: Page) => new URL(page.url()).search;
const conditions = (page: Page) => new URL(page.url()).searchParams.getAll("filter").sort();
const expectConditions = (page: Page, conds: string[]) => expect.poll(() => conditions(page)).toEqual([...conds].sort());

/** Picks `field` and "is" in the filter bar, by keyboard, so the bar asks for a value. */
async function startFilter(page: Page, field: string) {
  await bar(page).fill(field);
  await bar(page).press("Enter");
  await expect(page.getByRole("combobox", { name: `Operator for ${field}` })).toBeFocused();
  await bar(page).press("Enter");
  await expect(page.getByRole("combobox", { name: `Value for ${field}` })).toBeFocused();
}

/** "28 Dec 26 10:04:05", as the Time column shows it. */
const STAMP = /^\d\d [A-Z][a-z]{2} \d\d \d\d:\d\d:\d\d$/;

test.afterEach(async () => {
  await queryDown(false);
  await seed(null);
  await seedApps([]);
});

test("shows each request's time, status, method, endpoint, latency, consumer and size", async ({ page }) => {
  await seed(ROWS);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "API requests" })).toBeVisible();
  await sidebar(page).hover();
  await expect(sidebar(page).getByRole("link", { name: "Explore" })).toHaveAttribute("aria-current", "page");
  await page.mouse.move(900, 5);

  // One app and one environment: those columns would only repeat themselves, so they are left out.
  await expect(grid(page).getByRole("columnheader")).toHaveText(["Status class", "Time (UTC)", "Status", "Method", "Endpoint", "Latency", "Consumer", "Size"]);
  await expect(bodyRows(page)).toHaveCount(3);
  await expect(rowAt(page, 0).getByRole("gridcell")).toHaveText(["", STAMP, "200", "GET", "/orders/1000", "42 ms", "Acme Corp", "1.2 KB"]);
  await expect(rowAt(page, 1).getByRole("gridcell")).toHaveText(["", STAMP, "502", "POST", "/charge", "2.48 s", "–", "88 B"]);
  await expect(rowAt(page, 2).getByRole("gridcell")).toHaveText(["", STAMP, "404", "GET", "/orders/1002Sampled out", "640 ms", "c_beta", "0 B"]);

  // Status and latency carry meaning in color: 2xx, 4xx and 5xx differ, slow and frustrated differ.
  const css = (i: number, sel: string, prop: "color" | "backgroundColor") => rowAt(page, i).locator(sel).evaluate((el, p) => getComputedStyle(el)[p], prop);
  const all = (sel: string, prop: "color" | "backgroundColor") => Promise.all([0, 1, 2].map((i) => css(i, sel, prop)));
  expect(new Set(await all(".exl-dot", "backgroundColor")).size).toBe(3);
  expect(new Set(await all(".exl-status", "color")).size).toBe(3);
  expect(await css(2, ".exl-lat--slow", "color")).not.toBe(await css(1, ".exl-lat--frustrated", "color"));
  await expect(rowAt(page, 2).locator(".exl-lat--slow")).toHaveAttribute("title", "Slower than 500 ms");
  await expect(rowAt(page, 1).locator(".exl-lat--frustrated")).toHaveAttribute("title", "Slower than 2 s");
  await expect(rowAt(page, 1).locator(".exl-dot")).toHaveAttribute("title", "502 Bad Gateway");
  await expect(rowAt(page, 0).locator("time")).toHaveAttribute("datetime", String(ROWS[0].timestamp));
  await expect(footer(page)).toHaveText("Showing 3 of 3 requests");

  const a11y = await new AxeBuilder({ page }).include(".exr").include(".exf").analyze();
  expect(a11y.violations).toEqual([]);
});

test("renders 200 rows virtualised and scrolls them at frame rate", async ({ page }) => {
  await seed(Array.from({ length: 200 }, (_, i) => row(i)));
  await signIn(page);
  // The log reads 100 rows at a time: scroll to the end once, so all 200 are loaded.
  await expect(grid(page)).toHaveAttribute("aria-rowcount", "101");
  await grid(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(grid(page)).toHaveAttribute("aria-rowcount", "201");
  await grid(page).evaluate((el) => el.scrollTo(0, 0));
  await expect(rowAt(page, 0)).toBeVisible();
  // Only the rows in view (plus overscan) are in the DOM.
  const rendered = await bodyRows(page).count();
  expect(rendered).toBeGreaterThan(5);
  expect(rendered).toBeLessThan(50);

  // Scroll through all 200 rows over ~1 s, a step per frame, timing each frame.
  const frames = await grid(page).evaluate(async (el) => {
    const times: number[] = [];
    const max = el.scrollHeight - el.clientHeight;
    let last = performance.now();
    for (let i = 1; i <= 60; i++) {
      el.scrollTop = (max * i) / 60;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const t = performance.now();
      times.push(t - last);
      last = t;
    }
    return times.sort((a, b) => a - b);
  });
  const median = frames[Math.floor(frames.length / 2)];
  const p95 = frames[Math.floor(frames.length * 0.95)];
  console.log(`request log scroll: median frame ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms over ${frames.length} frames`);
  expect(median).toBeLessThan(20);

  await expect(rowAt(page, 199)).toBeVisible();
  await expect(rowAt(page, 0)).toHaveCount(0);
  expect(await bodyRows(page).count()).toBeLessThan(50);
});

test("moves between rows with the keyboard and leaves ⌘K to the switcher", async ({ page }) => {
  await seed(Array.from({ length: 200 }, (_, i) => row(i)));
  await signIn(page);
  // One tab stop for the whole log: the first row.
  await expect(grid(page).locator('[role=row][tabindex="0"]')).toHaveCount(1);
  await rowAt(page, 0).focus();
  await page.keyboard.press("ArrowDown");
  await expect(rowAt(page, 1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(rowAt(page, 0)).toBeFocused();
  // End goes to the last loaded row, which loads the next page; End again reaches its end.
  await page.keyboard.press("End");
  await expect(rowAt(page, 99)).toBeFocused();
  await expect(rowAt(page, 99)).toBeInViewport();
  await expect(grid(page)).toHaveAttribute("aria-rowcount", "201");
  await page.keyboard.press("End");
  await expect(rowAt(page, 199)).toBeFocused();
  await expect(rowAt(page, 199)).toBeInViewport();
  await page.keyboard.press("PageUp");
  await expect(grid(page).locator(":focus")).toHaveAttribute("data-index", /^1[89]\d$/);
  await page.keyboard.press("Home");
  await expect(rowAt(page, 0)).toBeFocused();
  await expect(rowAt(page, 0)).toHaveAttribute("tabindex", "0");

  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Switch scope" })).toBeVisible();
});

test("walks back past the newest 100 by scrolling, and stays live", async ({ page }) => {
  await seed(Array.from({ length: 230 }, (_, i) => row(i, { trace_id: `t${i}`, timestamp: ago(i + 1) })));
  await signIn(page);
  await expect(grid(page)).toHaveAttribute("aria-rowcount", "101");
  await expect(footer(page)).toHaveText("Showing 100 of 230 requests");
  const toEnd = () => grid(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await toEnd();
  await expect(footer(page)).toHaveText("Showing 200 of 230 requests");
  // The next page joins below: the rows in view stay where they are.
  await expect(rowAt(page, 99)).toBeInViewport();
  await toEnd();
  await expect(footer(page)).toHaveText("Showing 230 of 230 requests");
  await toEnd();
  await expect(cell(page, 229, "path")).toHaveText("/orders/1229");
  await expect(rowAt(page, 229)).toBeInViewport();
  await expect(live(page)).toHaveAttribute("aria-pressed", "true");

  await grid(page).evaluate((el) => el.scrollTo(0, 0));
  await expect(cell(page, 0, "path")).toHaveText("/orders/1000");
});

test("reads the log again every 10 s while live, and not while paused", async ({ page }) => {
  await page.clock.install();
  await seed(ROWS);
  await signIn(page);
  await expect(bodyRows(page)).toHaveCount(3);
  await expect(live(page)).toHaveAttribute("aria-pressed", "true");
  let reads = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/projects/shop/requests") reads++;
  });

  const fresh = row(9, { timestamp: ago(1), raw_path: "/orders/new", trace_id: "tnew" });
  await seed([fresh, ...ROWS]);
  await page.clock.fastForward(10_000);
  await expect(bodyRows(page)).toHaveCount(4);
  await expect(cell(page, 0, "path")).toHaveText("/orders/new");
  expect(reads).toBe(1);

  await live(page).click();
  await expect(live(page)).toHaveAttribute("aria-pressed", "false");
  await expect(live(page)).toHaveText("Paused");
  await seed([row(8, { timestamp: ago(0), raw_path: "/orders/newer", trace_id: "tnewer" }), fresh, ...ROWS]);
  await page.clock.fastForward(30_000);
  await page.waitForTimeout(1_000);
  expect(reads).toBe(1);
  await expect(bodyRows(page)).toHaveCount(4);

  // Live again: the newer row joins on top, and the ones from before are dimmed.
  await live(page).click();
  await expect(live(page)).toHaveAttribute("aria-pressed", "true");
  await page.clock.fastForward(10_000);
  await expect(bodyRows(page)).toHaveCount(5);
  await expect(cell(page, 0, "path")).toHaveText("/orders/newer");
  await expect(rowAt(page, 0)).not.toHaveClass(/is-old/);
  await expect(grid(page).locator("[role=row].is-old")).toHaveCount(4);
});

test("switches the range, kept in the URL", async ({ page }) => {
  await seed(ROWS);
  await signIn(page);
  await facets(page).getByRole("button", { name: "Time range: Last 24 hours" }).click();
  const range = page.getByRole("dialog", { name: "Time range" });
  await expect(range.getByRole("radio", { name: "Last 24 hours" })).toBeChecked();
  await range.getByRole("radio", { name: "Last 1 hour" }).click();
  await page.waitForURL((u) => u.search === "?range=1h");
  await expect(facets(page).getByRole("button", { name: "Time range: Last 60 minutes" })).toBeVisible();
  await expect(pills(page).first()).toHaveText("Last 60 minutes");
  await expect(footer(page)).toHaveText("Showing 3 of 3 requests");

  await page.getByRole("button", { name: "Reset time range to the last 24 hours" }).click();
  await page.waitForURL((u) => u.search === "");
  await expect(pills(page).first()).toHaveText("Last 24 hours");
});

test("says so when there are no requests in the range", async ({ page }) => {
  await seed([]);
  await signIn(page, `${PAGE}?range=6h`);
  await expect(page.getByRole("status").filter({ hasText: "No requests in the last 6 hours" })).toBeVisible();
  await expect(grid(page)).toHaveCount(0);
});

test("says so when the query API cannot answer, with a way to try again", async ({ page }) => {
  await seed(ROWS);
  await queryDown(true);
  await signIn(page);
  const alert = page.getByRole("alert").filter({ hasText: "We couldn’t load requests just now." });
  await expect(alert).toBeVisible();
  await queryDown(false);
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(bodyRows(page)).toHaveCount(3);
});

test("keeps the rows it has when a poll fails", async ({ page }) => {
  await page.clock.install();
  await seed(ROWS);
  await signIn(page);
  await expect(bodyRows(page)).toHaveCount(3);
  await queryDown(true);
  await page.clock.fastForward(10_000);
  const stale = page.getByRole("status").filter({ hasText: "Couldn’t refresh. These are the last rows we read." });
  await expect(stale).toBeVisible();
  await expect(bodyRows(page)).toHaveCount(3);
  await queryDown(false);
  await stale.getByRole("button", { name: "Retry" }).click();
  await expect(stale).toHaveCount(0);
  await expect(bodyRows(page)).toHaveCount(3);
});

test("fits a phone without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(ROWS);
  await signIn(page);
  await expect(bodyRows(page)).toHaveCount(3);
  const overflow = await page.locator(".app-main").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("filters from a deep link, edits them in the bar and keeps them in the URL", async ({ page }) => {
  await page.clock.install();
  await seed(ROWS);
  // A shared link from before the filter bar reproduces the filtered view: the pills, the panel and the rows.
  await signIn(page, `${PAGE}?range=6h&method=POST&status=5xx`);
  await expect(pills(page)).toHaveText(["Last 6 hours", "Method = POST", "Status = 5xx"]);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(cell(page, 0, "path")).toHaveText("/charge");
  await expect(footer(page)).toHaveText("Showing 1 of 1 request");
  await expect(facets(page).getByRole("checkbox", { name: "POST" })).toBeChecked();
  // Method counts the values the other filters leave: only the POST failed.
  await expect(facets(page).getByRole("checkbox", { name: "GET" })).toHaveCount(0);
  await expect(legend(page).getByRole("button", { name: /^Error/ })).toHaveAttribute("aria-pressed", "true");

  // The poll reads the same filters: a new GET row does not show up.
  await seed([row(9, { timestamp: ago(1), raw_path: "/orders/new", trace_id: "tnew" }), ...ROWS]);
  const polled = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/projects/shop/requests");
  await page.clock.fastForward(10_000);
  expect((await polled).ok()).toBe(true);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(cell(page, 0, "path")).toHaveText("/charge");

  // An invalid status says why and leaves the URL alone; a valid one applies.
  const entries = await page.evaluate(() => history.length);
  const before = search(page);
  await page.getByRole("button", { name: "Edit filter: Status = 5xx" }).click();
  await expect(bar(page)).toHaveValue("5xx");
  await bar(page).fill("9xx");
  await bar(page).press("Enter");
  await expect(bar(page)).toHaveAttribute("aria-invalid", "true");
  await expect(bar(page)).toHaveAccessibleDescription("A code (404), a class (4xx) or a range (500-503).");
  await page.waitForTimeout(800);
  expect(search(page)).toBe(before);
  await bar(page).fill("4XX, 5xx");
  await bar(page).press("Enter");
  await expectConditions(page, ["method:eq:POST", "status:eq:4xx", "status:eq:5xx"]);
  await expect(legend(page).getByRole("button", { name: /^Warning/ })).toHaveAttribute("aria-pressed", "true");
  expect(new URL(page.url()).searchParams.get("range")).toBe("6h");

  // The side panel applies at once.
  await page.keyboard.press("Escape");
  await facets(page).getByText("GET", { exact: true }).hover();
  await facets(page).getByRole("button", { name: "Only GET" }).click();
  await expectConditions(page, ["method:eq:GET", "status:eq:4xx", "status:eq:5xx"]);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(cell(page, 0, "status")).toHaveText("404");
  // Edits replace the page's history entry, so Back leaves the page instead of undoing each edit.
  expect(await page.evaluate(() => history.length)).toBe(entries);

  // The sidebar's link starts over with the range kept; Back and Forward move between the two views.
  await sidebar(page).hover();
  await sidebar(page).getByRole("link", { name: "Explore" }).click();
  await page.mouse.move(900, 5);
  await page.waitForURL((u) => u.search === "?range=6h");
  await expect(bodyRows(page)).toHaveCount(4);
  await page.goBack();
  await expectConditions(page, ["method:eq:GET", "status:eq:4xx", "status:eq:5xx"]);
  await expect(facets(page).getByRole("checkbox", { name: "GET" })).toBeChecked();
  await expect(bodyRows(page)).toHaveCount(1);
  await page.goForward();
  await page.waitForURL((u) => u.search === "?range=6h");
  await expect(bodyRows(page)).toHaveCount(4);
  await page.goBack();
  await expect(bodyRows(page)).toHaveCount(1);

  // Removing a pill clears that filter only; Clear clears every one.
  await page.getByRole("button", { name: "Remove filter: Method is GET" }).click();
  await expectConditions(page, ["status:eq:4xx", "status:eq:5xx"]);
  await expect(bodyRows(page)).toHaveCount(2);
  await toolbar(page).getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForURL((u) => u.search === "?range=6h");
  await expect(pills(page)).toHaveText(["Last 6 hours"]);
  await expect(bodyRows(page)).toHaveCount(4);

  const a11y = await new AxeBuilder({ page }).include(".exr").include(".exf").analyze();
  expect(a11y.violations).toEqual([]);
});

test("the filter bar takes what the log shows and suggests endpoints, consumers and fields by keyboard", async ({ page }) => {
  await seed([...ROWS, row(3, { raw_path: "/orders/1003?expand=items" })]);
  await signIn(page);
  await expect(bodyRows(page)).toHaveCount(4);

  // A raw URL copied from the log finds its request.
  await bar(page).fill("/orders/1002");
  await expect(options(page).filter({ hasText: "Endpoint contains “/orders/1002”" })).toHaveCount(1);
  await bar(page).press("Enter");
  await expectConditions(page, ["path:contains:/orders/1002"]);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(cell(page, 0, "path")).toHaveText("/orders/1002Sampled out");
  await toolbar(page).getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForURL((u) => u.search === "");

  // A consumer's name, as the Consumer column shows it, finds its requests.
  await bar(page).fill("consumer:Acme Corp");
  await bar(page).press("Enter");
  await expectConditions(page, ["consumer:eq:Acme Corp"]);
  await expect(bodyRows(page)).toHaveCount(2);
  await expect(cell(page, 0, "consumer")).toHaveText("Acme Corp");
  await toolbar(page).getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForURL((u) => u.search === "");

  // Suggestions by keyboard: Escape closes the list, ↓ opens it and moves, Enter picks.
  await bar(page).focus();
  await bar(page).press("Escape");
  await expect(bar(page)).toHaveAttribute("aria-expanded", "false");
  await bar(page).press("ArrowDown");
  await expect(bar(page)).toHaveAttribute("aria-expanded", "true");
  await startFilter(page, "Endpoint");
  await expect(options(page)).toHaveText(["/orders/{id}3", "/charge1"]);
  await bar(page).pressSequentially("char");
  await expect(options(page)).toHaveText(["“char”", "/charge1"]);
  await bar(page).press("ArrowDown");
  await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(bar(page)).toHaveAttribute("aria-activedescendant", (await options(page).nth(1).getAttribute("id")) ?? "");
  await bar(page).press("Enter");
  await expectConditions(page, ["path:eq:/charge"]);
  await expect(bodyRows(page)).toHaveCount(1);
  await toolbar(page).getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForURL((u) => u.search === "");

  // A consumer picked by name filters by its id; the pill reads its name, as the log does.
  await startFilter(page, "Consumer");
  await bar(page).pressSequentially("acme");
  await expect(options(page)).toHaveText(["“acme”", "Acme Corp2"]);
  const a11y = await new AxeBuilder({ page }).include(".exp").analyze();
  expect(a11y.violations).toEqual([]);
  await bar(page).press("ArrowDown");
  await bar(page).press("Enter");
  await expectConditions(page, ["consumer:eq:c_acme"]);
  await expect(pills(page)).toHaveText(["Last 24 hours", "Consumer = Acme Corp"]);
  await expect(bodyRows(page)).toHaveCount(2);
  await toolbar(page).getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForURL((u) => u.search === "");

  // The query parameters of the project's requests are fields too.
  await bar(page).fill("expand");
  await expect(options(page)).toHaveText(["Endpoint contains “expand”", "query.expandQuery · text"]);
});

test("the legend, the Level filter and the scope selects narrow the log; failed rows stand out (#985)", async ({ page }) => {
  await seed([...ROWS, row(3, { environment: "staging" })], ["production", "staging"]);
  await signIn(page);
  await expect(bodyRows(page)).toHaveCount(4);

  // Level, the filter bar, Environment and App are in view without opening anything.
  const level = (name: RegExp) => legend(page).getByRole("button", { name });
  await expect(legend(page).getByRole("button")).toHaveText(["Success2", "Warning1", "Error1"]);
  await expect(legend(page).getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
  const scope = page.getByRole("group", { name: "Scope" });
  await expect(scope.getByRole("button", { name: "App: All apps" })).toBeVisible();
  await expect(scope.getByRole("button", { name: "Environment: All environments" })).toBeVisible();

  // A failed (5xx) row's dot and badge are filled in another color than a successful one's.
  const bg = (i: number, sel: string) => rowAt(page, i).locator(sel).evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const sel of [".exl-dot", ".exl-status"]) {
    const failed = await bg(1, sel);
    expect(failed).not.toBe(await bg(0, sel));
    expect(failed).not.toBe("rgba(0, 0, 0, 0)");
  }

  // Warning and Error together: 4xx and 5xx only, in the URL, and the side panel agrees.
  await level(/^Warning/).click();
  await level(/^Error/).click();
  await expectConditions(page, ["level:eq:warning", "level:eq:error"]);
  await expect(bodyRows(page)).toHaveCount(2);
  await expect(level(/^Error/)).toHaveAttribute("aria-pressed", "true");
  await expect(level(/^Success/)).toHaveAttribute("aria-pressed", "false");
  const box = (name: RegExp) => facets(page).getByRole("checkbox", { name });
  await expect(box(/^warning/i)).toBeChecked();
  await expect(box(/^error/i)).toBeChecked();
  await expect(box(/^success/i)).not.toBeChecked();
  // Error alone narrows to the server error.
  await level(/^Warning/).click();
  await expectConditions(page, ["level:eq:error"]);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(cell(page, 0, "status")).toHaveText("502");
  // One code is part of its level.
  await page.goto(`${PAGE}?status=404`);
  await expect(bodyRows(page)).toHaveCount(1);
  await expectConditions(page, ["status:eq:404"]);
  await expect(box(/^warning/i)).toBeChecked({ indeterminate: true });
  // Its level clears it.
  await level(/^Warning/).click();
  await expectConditions(page, []);
  await expect(bodyRows(page)).toHaveCount(4);

  // A whole condition can be typed at once.
  await bar(page).fill("consumer:c_acme");
  await bar(page).press("Enter");
  await expectConditions(page, ["consumer:eq:c_acme"]);
  await expect(bar(page)).toHaveValue("");
  await expect(bodyRows(page)).toHaveCount(2);

  // Environment applies at once.
  await page.keyboard.press("Escape");
  await scope.getByRole("button", { name: "Environment: All environments" }).click();
  await page.getByRole("dialog", { name: "Environments" }).getByRole("checkbox", { name: /staging/ }).click();
  await expectConditions(page, ["consumer:eq:c_acme", "env:eq:staging"]);
  await expect(bodyRows(page)).toHaveCount(1);

  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.goto(`${PAGE}?status=4xx,5xx`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(bodyRows(page)).toHaveCount(2);
    const a11y = await new AxeBuilder({ page }).include(".exr").include(".exf").analyze();
    expect(a11y.violations).toEqual([]);
  }
});

test("says so when no request matches the filters, with a way to clear them", async ({ page }) => {
  await seed(ROWS);
  await signIn(page, `${PAGE}?path=%2Fnowhere`);
  const status = page.getByRole("status").filter({ hasText: "No requests match these filters" });
  await expect(status).toBeVisible();
  await expect(status).toContainText("In the last 24 hours.");
  await status.getByRole("button", { name: "Clear filters" }).click();
  await page.waitForURL((u) => u.search === "");
  await expect(bodyRows(page)).toHaveCount(3);
});

test("filters by app, names each row's app and keeps the app in the URL", async ({ page }) => {
  const SHOP = "5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
  const BILLING = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
  await seedApps([
    { id: SHOP, slug: "shop", name: "Shop" },
    { id: BILLING, slug: "billing", name: "Billing" },
  ]);
  await seed(
    [
      row(0),
      row(1, { id: "req-billing", app_id: BILLING, method: "POST", path: "/invoices", raw_path: "/invoices", environment: "staging" }),
      row(2, { app_id: "00000000-0000-4000-8000-000000000000" }),
    ],
    ["production", "staging"],
  );
  await signIn(page);

  // The App column names the app (never its id); with two environments the Env column shows too.
  await expect(grid(page).getByRole("columnheader")).toHaveText(["Status class", "Time (UTC)", "Status", "Method", "Endpoint", "App", "Env", "Latency", "Consumer", "Size"]);
  await expect(bodyRows(page)).toHaveCount(3);
  await expect(cell(page, 0, "app")).toHaveText("Shop");
  await expect(cell(page, 1, "app")).toHaveText("Billing");
  await expect(cell(page, 1, "env")).toHaveText("staging");
  // An app the project no longer lists is a dash, not an id.
  await expect(cell(page, 2, "app")).toHaveText("–");
  await expect(grid(page)).not.toContainText(BILLING);

  // The App select lists the apps of the project's requests and applies at once, without opening the filters (#985).
  const scope = page.getByRole("group", { name: "Scope" });
  await scope.getByRole("button", { name: "App: All apps" }).click();
  const picker = page.getByRole("dialog", { name: "Apps" });
  await expect(picker.locator(".exs-name")).toHaveText(["Unknown app 00000000", "Shop", "Billing"]);
  await picker.getByRole("checkbox", { name: /Billing/ }).click();
  await expectConditions(page, [`app:eq:${BILLING}`]);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(cell(page, 0, "path")).toHaveText("/invoices");
  await expect(pills(page)).toHaveText(["Last 24 hours", "App = Billing"]);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

  // The request drawer names the app too.
  await rowAt(page, 0).click();
  const drawer = page.getByRole("dialog", { name: "Request details" });
  await expect(drawer.getByRole("complementary", { name: "Request facts" })).toContainText("AppBilling");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  // The URL round-trips the filter: a fresh load of the link reproduces it.
  await expect.poll(() => new URL(page.url()).searchParams.has("id")).toBe(false);
  const link = page.url();
  await page.goto(link);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(pills(page)).toHaveText(["Last 24 hours", "App = Billing"]);
  await expect(scope.getByRole("button", { name: "App: Billing" })).toBeVisible();

  // Removing the pill shows every app again.
  await page.getByRole("button", { name: "Remove filter: App is Billing" }).click();
  await expectConditions(page, []);
  await expect(bodyRows(page)).toHaveCount(3);

  const a11y = await new AxeBuilder({ page }).include(".exr").include(".exf").analyze();
  expect(a11y.violations).toEqual([]);
});
