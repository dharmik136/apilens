// Explore timeline (#587) against the fake identity (e2e-fake/fake-identity.ts), which counts the
// rows seeded through `/__fake/requests` per bucket for `GET /requests/timeline` and narrows the
// log's seed by from/to. A click on a bar or a drag across bars selects a range, and the menu it
// opens zooms the chart and the log to it (`?from=&to=`).
// No email is sent by any test here.
import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const PAGE = "/project/shop/explore";

type Row = Record<string, unknown>;

// Twelve requests, one every five minutes from 2 to 57 minutes ago: every third a 404, every
// fourth a 502, the rest 200.
const ROWS: Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: `r${i}`,
  timestamp: new Date(Date.now() - (2 + i * 5) * 60_000).toISOString(),
  app_id: "5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
  method: i % 2 ? "POST" : "GET",
  path: "/orders/{id}",
  raw_path: `/orders/${1000 + i}`,
  status_code: i % 4 === 3 ? 502 : i % 3 === 2 ? 404 : 200,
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
}));

async function hook(path: string, body: unknown) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, next = `${PAGE}?range=1h`) {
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

const timeline = (page: Page) => page.getByRole("region", { name: "Requests over time" });
const plot = (page: Page) => page.getByRole("group", { name: /^Requests over time:/ });
const bodyRows = (page: Page) => page.getByRole("grid", { name: "Requests" }).locator(".exl-body [role=row]");
const legend = (page: Page) => timeline(page).getByRole("group", { name: "Filter by level" });
const live = (page: Page) => page.getByRole("button", { name: "Live", exact: true });
const applyRange = (page: Page) => page.getByRole("menu", { name: "Selected range" }).getByRole("menuitem", { name: "Filter requests to selected range" });
const resetRange = (page: Page) => page.getByRole("button", { name: "Reset time range to the last 24 hours" });
const param = (page: Page, k: string) => new URL(page.url()).searchParams.get(k);
const between = (from: string | null, to: string | null) =>
  ROWS.filter((r) => {
    const t = Date.parse(String(r.timestamp));
    return (!from || t >= Date.parse(from)) && (!to || t < Date.parse(to));
  }).length;

/** Waits for the plot to be measured, then returns its box. */
async function plotBox(page: Page) {
  await expect(plot(page)).toHaveAttribute("data-measured", /\d+/);
  const box = await plot(page).boundingBox();
  if (!box) throw new Error("plot has no box");
  return box;
}

test.beforeEach(async () => {
  await hook("/__fake/requests", { project: "shop", rows: ROWS });
});

test.afterEach(async () => {
  await hook("/__fake/timeline-down", { project: "shop", down: false });
  await hook("/__fake/requests", { project: "shop", rows: null });
});

test("draws requests over time by status, with a legend and per-bar tooltips", async ({ page }) => {
  await signIn(page);
  await expect(timeline(page)).toBeVisible();
  await expect(legend(page).getByRole("button")).toHaveText(["Success6", "Warning3", "Error3"]);
  await expect(timeline(page).locator(".exc-legend__sum")).toHaveText("12 requests · 25% errors");
  await expect(plot(page)).toHaveAttribute("aria-label", /^Requests over time: 12 requests from /);
  // One bar per minute of the hour; every seeded request is drawn in its status class.
  await expect(timeline(page).locator("g[data-bucket]")).toHaveCount(60);
  await expect(timeline(page).locator("rect.exc-ok")).toHaveCount(6);
  await expect(timeline(page).locator("rect.exc-4xx")).toHaveCount(3);
  await expect(timeline(page).locator("rect.exc-5xx")).toHaveCount(3);

  // Hover names the bar's time and split: the newest bar holds the 200 of 2 minutes ago.
  await plotBox(page);
  const newest = await timeline(page).locator("rect.exc-ok").last().boundingBox();
  if (!newest) throw new Error("no bar");
  await page.mouse.move(newest.x + newest.width / 2, newest.y + newest.height / 2);
  await expect(timeline(page).locator(".exc-tip__when")).toHaveText(/^\d\d [A-Z][a-z]{2} \d\d, \d\d:\d\d – \d\d:\d\d$/);
  await expect(timeline(page).locator(".exc-tip__row")).toHaveText(["Requests1", "Success1", "Warning0", "Error0"]);
  await page.mouse.move(0, 0);

  // The levels are quick filters for the log.
  await legend(page).getByRole("button", { name: /^Error/ }).click();
  await expect.poll(() => param(page, "filter")).toBe("level:eq:error");
  await expect(bodyRows(page)).toHaveCount(3);
  await legend(page).getByRole("button", { name: /^Error/ }).click();
  await expect.poll(() => param(page, "filter")).toBeNull();
  await expect(bodyRows(page)).toHaveCount(12);
});

test("works in the light and dark themes", async ({ page }) => {
  await signIn(page);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await plotBox(page);
    await expect(timeline(page).locator("rect.exc-ok")).toHaveCount(6);
    const colors = await timeline(page).evaluate((el) => {
      const fill = (sel: string) => getComputedStyle(el.querySelector(sel) as Element).fill;
      return { bg: getComputedStyle(el).backgroundColor, ok: fill("rect.exc-ok"), c4: fill("rect.exc-4xx"), c5: fill("rect.exc-5xx") };
    });
    // Three distinct fills, none of them the chart's own surface.
    expect(new Set([colors.bg, colors.ok, colors.c4, colors.c5]).size).toBe(4);
    const a11y = await new AxeBuilder({ page }).include(".exc").analyze();
    expect(a11y.violations).toEqual([]);
  }
});

test("respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  // The chart and the log fade together while they reload; reduced motion turns that off.
  const duration = () => page.locator(".exr-data").evaluate((el) => Number.parseFloat(getComputedStyle(el).transitionDuration));
  expect(await duration()).toBeLessThan(0.001);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await duration()).toBe(0.15);
});

test("a click on a bar filters the log to that bar, and clearing the range returns", async ({ page }) => {
  await signIn(page);
  await expect(bodyRows(page)).toHaveCount(12);
  await plotBox(page);
  const bar = await timeline(page).locator("rect.exc-5xx").last().boundingBox();
  if (!bar) throw new Error("no bar");
  await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
  // The click only selects; the log changes once the menu says so.
  await expect(applyRange(page)).toBeVisible();
  expect(param(page, "from")).toBeNull();
  await applyRange(page).click();
  await expect.poll(() => param(page, "from")).not.toBeNull();
  const from = param(page, "from");
  const to = param(page, "to");
  expect(Date.parse(String(to)) - Date.parse(String(from))).toBe(60_000);
  expect(between(from, to)).toBe(1);
  await expect(bodyRows(page)).toHaveCount(1);
  await expect(live(page)).toHaveText("Paused");
  // The deep link reproduces it.
  await page.reload();
  await expect(bodyRows(page)).toHaveCount(1);

  await resetRange(page).click();
  await expect.poll(() => param(page, "from")).toBeNull();
  expect(param(page, "to")).toBeNull();
  await expect(bodyRows(page)).toHaveCount(12);
});

test("an older link with ?at= shows the log from that time back", async ({ page }) => {
  const at = new Date(Date.now() - 30 * 60_000).toISOString();
  await signIn(page, `${PAGE}?range=1h&at=${encodeURIComponent(at)}`);
  expect(between(null, at)).toBe(6);
  await expect(bodyRows(page)).toHaveCount(6);
});

test("a drag across bars zooms the timeline and the log, and Live returns", async ({ page }) => {
  // A filter is on: the zoom keeps it, and so does leaving it.
  await signIn(page, `${PAGE}?range=1h&method=GET`);
  const gets = (from: string | null, to: string | null) =>
    ROWS.filter((r) => {
      const t = Date.parse(String(r.timestamp));
      return r.method === "GET" && (!from || t >= Date.parse(from)) && (!to || t < Date.parse(to));
    }).length;
  await expect(bodyRows(page)).toHaveCount(6);
  const box = await plotBox(page);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, y, { steps: 4 });
  await expect(timeline(page).locator(".exc-sel")).toHaveCount(1);
  await page.mouse.move(box.x + box.width * 0.62, y, { steps: 4 });
  await page.mouse.up();
  await applyRange(page).click();

  await expect.poll(() => param(page, "to")).not.toBeNull();
  const from = param(page, "from");
  const to = param(page, "to");
  expect(Date.parse(String(to)) - Date.parse(String(from))).toBeGreaterThan(15 * 60_000);
  expect(Date.parse(String(to)) - Date.parse(String(from))).toBeLessThan(23 * 60_000);
  expect(param(page, "filter")).toBe("method:eq:GET");
  const n = gets(from, to);
  expect(n).toBeGreaterThan(0);
  await expect(bodyRows(page)).toHaveCount(n);
  await expect(page.locator(".exl-foot p")).toHaveText(`Showing ${n} of ${n} ${n === 1 ? "request" : "requests"}`);
  // The zoomed timeline draws finer bars over the window only, counting the same requests.
  await expect(plot(page)).toHaveAttribute("aria-label", new RegExp(`^Requests over time: ${n} requests? from `));
  expect(await timeline(page).locator("g[data-bucket]").count()).toBeGreaterThan(30);

  await live(page).click();
  await expect.poll(() => param(page, "from")).toBeNull();
  expect(param(page, "to")).toBeNull();
  expect(param(page, "range")).toBe("1h");
  expect(param(page, "filter")).toBe("method:eq:GET");
  await expect(timeline(page).locator("g[data-bucket]")).toHaveCount(60);
  await expect(bodyRows(page)).toHaveCount(6);
});

test("zooms from the keyboard", async ({ page }) => {
  await signIn(page);
  await plotBox(page);
  await plot(page).focus();
  // Focus starts on the newest bar; Shift+Left twice selects three bars.
  await page.keyboard.press("ArrowLeft");
  await expect(timeline(page).locator(".exc-focus")).toHaveCount(1);
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(timeline(page).locator(".exc-sel")).toHaveCount(1);
  await expect(timeline(page).getByText(/^Selected \d\d:\d\d to \d\d:\d\d UTC\./)).toHaveCount(1);
  await expect(applyRange(page)).toHaveCount(0);
  // Enter opens the menu on the selection, Enter again takes its item.
  await page.keyboard.press("Enter");
  await expect(applyRange(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => param(page, "from")).not.toBeNull();
  const span = Date.parse(String(param(page, "to"))) - Date.parse(String(param(page, "from")));
  expect(span).toBe(3 * 60_000);

  // One bar on its own: the first of the zoomed chart.
  const from = param(page, "from");
  await expect(plot(page)).toHaveAttribute("aria-label", new RegExp(`^Requests over time: ${between(from, param(page, "to"))} requests? from `));
  await plot(page).focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(applyRange(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => Date.parse(String(param(page, "to"))) - Date.parse(String(param(page, "from")))).toBeLessThan(60_000);
  expect(Date.parse(String(param(page, "from")))).toBe(Date.parse(String(from)));
});

test("a new range starts over without the zoom", async ({ page }) => {
  await signIn(page, `${PAGE}?from=${encodeURIComponent(new Date(Date.now() - 30 * 60_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() - 10 * 60_000).toISOString())}`);
  await expect(resetRange(page)).toBeVisible();
  await expect(bodyRows(page)).toHaveCount(4);
  await page.getByRole("region", { name: "Filters" }).getByRole("button", { name: /^Time range: / }).click();
  const input = page.getByRole("dialog", { name: "Time range" }).getByLabel("Relative range, for example 2h, 30m or 7d");
  await input.fill("6h");
  await input.press("Enter");
  await expect.poll(() => param(page, "range")).toBe("6h");
  expect(param(page, "from")).toBeNull();
  expect(param(page, "to")).toBeNull();
  await expect(bodyRows(page)).toHaveCount(12);
});

test("says so when the timeline cannot load, and the log still works", async ({ page }) => {
  await hook("/__fake/timeline-down", { project: "shop", down: true });
  await signIn(page);
  await expect(page.getByRole("status").filter({ hasText: "Couldn’t load the chart just now. The requests below still work." })).toBeVisible();
  await expect(bodyRows(page)).toHaveCount(12);
});

test("fits a phone without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(plot(page)).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
