// Issues on the Errors page (Incidents ticket 11) against the fake identity (e2e-fake/fake-identity.ts),
// which answers two fixed Issues of shop: the list shows each with its app, counts and times, an
// Issue opens its page with sample events, their stack traces and their requests in Explore, and
// with the Errors switch off both pages say "Coming soon". Also the empty and failed states, text
// an app sent that is long or looks like markup, axe in both themes, and a phone's width.
//
// Screenshots of both pages, light and dark, on a desktop and a phone: errors-*.png in the test's output.
import AxeBuilder from "./axe";
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const LIST = "/project/shop/errors";
const ISSUE = `${LIST}/0a1b2c3d-0000-4000-8000-000000000001`;
const STOREFRONT = "11111111-1111-4111-8111-111111111111";
const BILLING = "22222222-2222-4222-8222-222222222222";

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
};

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const table = (page: Page) => page.getByRole("table", { name: "Issues" });

/** The first request of the Issue, still in the request log. */
async function seedRequest() {
  const at = ago(12);
  await post("/__fake/requests", {
    project: "shop",
    rows: [
      {
        id: "req-order-7", timestamp: at, app_id: STOREFRONT, method: "GET", path: "/orders/{id}", raw_path: "/orders/7", status_code: 500, response_time_ms: 42, request_size: 0, response_size: 120,
        environment: "production", ip_address: "203.0.113.7", consumer_id: "alice", consumer_name: "Alice", consumer_group: "", sampled: true, trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      },
    ],
  });
  return at;
}

/** An Issue whose type and message have no place to break, look like markup and run on. */
const LONG = `${"VeryLongExceptionTypeName".repeat(3)}: <img src=x onerror="document.title='run'"> ${"x".repeat(400)} ${"the order could not be loaded ".repeat(20)}`;
const LONG_STACK = `Traceback (most recent call last):\n  File "/app/${"deeply/nested/".repeat(20)}orders.py", line 42, in load\n    raise Failed("${"y".repeat(500)}")\n${LONG}`;

test.beforeEach(async () => {
  await post("/__fake/sections", { errors: true, incidents: true });
  await post("/__fake/apps", {
    apps: [
      { id: STOREFRONT, slug: "storefront", name: "storefront" },
      { id: BILLING, slug: "billing", name: "billing" },
    ],
  });
});
test.afterEach(async () => {
  await post("/__fake/sections", {});
  await post("/__fake/apps", {});
  await post("/__fake/requests", { project: "shop", rows: [] });
});

test("with the Errors switch off both pages say Coming soon", async ({ page }) => {
  await post("/__fake/sections", {});
  await signIn(page, LIST);
  for (const path of [LIST, ISSUE]) {
    await page.goto(path);
    await expect(page.getByText("Coming soon")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Errors");
    await expect(table(page)).toHaveCount(0);
  }
});

test("the list opens an Issue with its sample events and comes back to the same list", async ({ page }) => {
  await signIn(page, `${LIST}?range=30d`);
  const rows = table(page).getByRole("row");
  await expect(rows).toHaveCount(3); // header + two Issues
  await expect(rows.first().getByRole("columnheader")).toHaveText(["Issue", "30 days", "Events", "Consumers", "Last seen", "First seen", "Actions"]);
  const first = rows.nth(1);
  await expect(first).toContainText("KeyError: order not found");
  await expect(first).toContainText("/app/orders.py:load");
  await expect(first).toContainText("storefront");
  await expect(first.getByTitle("production 9 · staging 3")).toHaveText("2 environments");
  await expect(first.getByRole("cell").nth(1)).toContainText("12");
  await expect(first.getByRole("cell").nth(2)).toContainText("3");

  await first.getByRole("link", { name: "KeyError: order not found" }).click();
  await expect(page).toHaveURL(`${ISSUE}?range=30d`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("KeyError: order not found");
  await expect(page.getByRole("region", { name: "Environments" }).getByRole("row")).toHaveCount(3);

  const event = page.getByRole("region", { name: "Event", exact: true });
  await expect(page.getByText("Event 1 of 2")).toBeVisible();
  await expect(event).toContainText("KeyError: order 7 not found");
  await expect(event).toContainText("/orders/{id}");
  await expect(event).toContainText("/app/orders.py");
  await expect(event).toContainText("raise KeyError(order_id)");
  await page.getByRole("button", { name: "Older event" }).click();
  await expect(event).toContainText("KeyError: order 9 not found");
  await expect(event).toContainText("staging");

  await page.locator("main").getByRole("link", { name: "Errors", exact: true }).click();
  await expect(page).toHaveURL(`${LIST}?range=30d`);
  await expect(table(page)).toBeVisible();
});

test("an event opens its request in place and in Explore", async ({ page }) => {
  const at = await seedRequest();
  await post("/__fake/issues", { samples: [{ timestamp: at, request_id: "req-order-7" }, { timestamp: ago(20 * 24 * 60), request_id: "req-old" }] });
  await signIn(page, ISSUE);
  const event = page.getByRole("region", { name: "Event", exact: true });
  await event.getByRole("button", { name: "Open request" }).click();
  await expect(page.getByRole("dialog", { name: "Request details" })).toContainText("/orders/7");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Request details" })).toHaveCount(0);

  // Explore reads 7 days: an older event links nothing there.
  await page.getByRole("button", { name: "Oldest" }).click();
  await expect(event.getByRole("link", { name: /Explore/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Latest" }).click();

  await event.getByRole("link", { name: "Open in Explore" }).click();
  await page.waitForURL((url) => url.pathname === "/project/shop/explore" && url.searchParams.get("id") === "req-order-7");
  await expect(page.getByRole("dialog", { name: "Request details" })).toContainText("/orders/7");
});

test("the App and Environment selects and the range narrow the list, in the URL", async ({ page }) => {
  await signIn(page, `${LIST}?env=all`); // as links from Traffic carry it
  await expect(table(page).getByRole("row")).toHaveCount(3);
  await page.getByRole("button", { name: "App: All apps" }).click();
  await page.getByRole("dialog", { name: "Apps" }).getByRole("link", { name: "billing" }).click();
  await expect(page.getByText("No issues match these filters in the last 7 days.")).toBeVisible();
  await expect(page).toHaveURL(`${LIST}?app=${BILLING}`);
  await page.getByRole("link", { name: "Clear the filters" }).click();
  await expect(table(page).getByRole("row")).toHaveCount(3);

  await page.getByRole("button", { name: "Environment: All environments" }).click();
  await page.getByRole("dialog", { name: "Environments" }).getByRole("link", { name: "staging" }).click();
  await expect(table(page).getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Environment: staging" })).toBeVisible();
  await page.getByRole("navigation", { name: "Range" }).getByRole("link", { name: "24h" }).click();
  await expect(page).toHaveURL(`${LIST}?range=24h&env=staging`);
});

test("no Issues, and a list or an Issue that does not load, say so", async ({ page }) => {
  await post("/__fake/issues", { issues: [] });
  await signIn(page, LIST);
  await expect(page.getByText("No issues in the last 7 days.")).toBeVisible();
  await expect(table(page)).toHaveCount(0);

  await post("/__fake/issues", { down: true });
  await page.goto(LIST);
  await expect(page.getByText("The issues could not be loaded.")).toBeVisible();
  await page.goto(ISSUE);
  await expect(page.getByText("This issue could not be loaded.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Errors" })).toHaveAttribute("href", LIST);
});

test("a message is shown as text, whatever it holds, and never widens a page", async ({ page }) => {
  await post("/__fake/issues", { issues: [{ title: LONG, culprit: `/app/${"deep/".repeat(60)}orders.py:load` }], samples: [{ message: LONG, stack_trace: LONG_STACK }] });
  await signIn(page, LIST);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of [LIST, ISSUE]) {
      await page.goto(path);
      await expect(page.locator("main")).toContainText("<img src=x onerror=");
      expect(await page.locator("main").evaluate((m) => ({ page: document.documentElement.scrollWidth <= window.innerWidth, main: m.scrollWidth <= m.clientWidth + 1 })), `${path} at ${width} px`).toEqual({ page: true, main: true });
      await expect(page.locator('main img[src="x"]')).toHaveCount(0);
    }
  }
  expect(await page.title()).not.toBe("run");
  // In the list a row keeps to a few lines; the Issue's page has all of it.
  await page.goto(LIST);
  const title = await table(page).getByRole("link").first().boundingBox();
  expect(title!.height).toBeLessThan(80);
});

/** Why `href` opens no page, or null. A route with a loading state streams its not-found page with a 200, so the body is read too. */
async function deadLink(page: Page, href: string): Promise<string | null> {
  const res = await page.request.get(href);
  if (res.status() >= 400) return `${res.status()} ${href}`;
  return (await res.text()).includes("NEXT_HTTP_ERROR_FALLBACK;404") ? `not found ${href}` : null;
}

test("every link on the Errors pages opens a page", async ({ page }) => {
  test.setTimeout(120_000);
  const at = await seedRequest();
  await post("/__fake/issues", { samples: [{ timestamp: at, request_id: "req-order-7" }] });
  await signIn(page, LIST);
  const links = new Set<string>();
  for (const path of [LIST, `${LIST}?source=response`, ISSUE, `${LIST}/0a1b2c3d-0000-4000-8000-000000000003`]) {
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
    for (const href of await page.locator('main a[href^="/"]').evaluateAll((all) => all.map((a) => a.getAttribute("href") ?? ""))) links.add(href);
  }
  expect([...links]).toEqual(expect.arrayContaining([ISSUE, expect.stringMatching(/\/explore\?.*req-order-7/)]));
  expect(await deadLink(page, `${LIST}/0a1b2c3d-0000-4000-8000-0000000000ff`)).not.toBeNull();
  const dead: string[] = [];
  for (const href of links) {
    const why = await deadLink(page, href);
    if (why) dead.push(why);
  }
  expect(dead).toEqual([]);
});

test("on a phone a row's facts wrap under its title", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, LIST);
  await expect(page.getByRole("button", { name: "App: All apps" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Environment: All environments" })).toBeInViewport({ ratio: 1 });
  const row = table(page).getByRole("row").filter({ hasText: "KeyError" });
  for (const fact of [/^12 events$/, /^3 consumers$/, /^Last seen /, /^First seen /]) await expect(row.getByRole("cell").filter({ hasText: fact })).toBeInViewport({ ratio: 1 });
  // The buttons have their own line there, so they show without a pointer over the row.
  await expect(row.locator(".is-actions")).toHaveCSS("opacity", "1");
});

test("both pages pass axe and fit, light and dark, on a desktop and a phone, with screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  const at = await seedRequest();
  await post("/__fake/issues", { samples: [{ timestamp: at, request_id: "req-order-7" }] });
  await signIn(page, LIST);
  const found: string[] = [];
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1440, 390]) {
      for (const [name, path] of [["list", LIST], ["responses", `${LIST}?source=response`], ["issue", ISSUE]] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        const main = page.locator("main");
        await expect(main.locator("h1")).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(main.getByText("Reading the request…")).toHaveCount(0);
        const where = `${name}, ${theme}, ${width} px`;
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), where).toBe(true);
        const { violations } = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        for (const v of violations) found.push(`${where}: ${v.id} on ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
        // The page scrolls inside main, so the window grows to show all of it.
        await page.setViewportSize({ width, height: Math.max(900, 48 + (await main.evaluate((el) => el.scrollHeight))) });
        // Hiding the caret would write a style before React hydrates, which it reports as a mismatch.
        await page.screenshot({ path: test.info().outputPath(`errors-${name}-${theme}-${width}.png`), caret: "initial" });
      }
    }
  }
  expect(found).toEqual([]);
});
