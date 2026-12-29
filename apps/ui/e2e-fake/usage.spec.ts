// Project settings → Stats (#819), its project totals, against the fake identity (e2e-fake/fake-identity.ts), which
// serves `GET /projects/shop/usage` from the same seeded edge counters as Ingest health
// (`/__fake/apps` {apps: [{ingest}], quota, usage}). No email is sent by any test here.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const USAGE = "/project/shop/settings/stats";
const SHOP = "5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const WORKER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

async function seed(body: Record<string, unknown>) {
  await fetch(`${IDENTITY}/__fake/apps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function signIn(page: Page, next = USAGE) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next, capabilities: ["project.read"] }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** One of the page's three totals (the first tiles; the app's own come later). */
const tile = (page: Page, label: string) => page.locator(".st-stack > .st-tiles .st-tile").filter({ has: page.getByText(label, { exact: true }) });

/** Shop: yesterday quiet, today with rejections by reason; worker: a little today. */
const TRAFFIC = {
  apps: [
    {
      id: SHOP,
      slug: "shop",
      name: "Shop",
      ingest: [
        { accepted: 1000, rejected: 0, truncated: 0, masked: 10, environments: { production: 800, staging: 200 }, bytes: 2_000_000 },
        { accepted: 900, rejected: 100, truncated: 9, masked: 90, rejected_by: { records_per_minute: 60, invalid: 30 }, environments: { production: 900 }, bytes: 3_000_000 },
      ],
    },
    { id: WORKER, slug: "worker", name: "Worker", ingest: [{ accepted: 50, rejected: 0, truncated: 0, masked: 0, bytes: 100_000 }] },
  ],
  quota: { records_per_minute: 1000, bytes_per_day: 10_000_000 },
};

test.beforeEach(async () => {
  await seed({ apps: [] });
});

test("shows records per day, by app and environment, rejections by reason and the quota", async ({ page }) => {
  await seed(TRAFFIC);
  await signIn(page);
  await expect(page.locator("header.ph").getByRole("heading", { level: 1, name: "Stats" })).toBeVisible();
  await expect(page).toHaveTitle(/^Stats · Project settings/);
  await expect(page.getByRole("radio", { name: "30 days" })).toBeChecked();
  await expect(tile(page, "Accepted").getByTitle("1,950")).toBeVisible();
  await expect(tile(page, "Accepted")).toContainText("65 a day on average");
  await expect(tile(page, "Rejected")).toContainText("100");
  await expect(tile(page, "Rejected")).toContainText("4.9% of received");
  await expect(tile(page, "Received")).toContainText("5.1 MB");
  await expect(tile(page, "Received")).toContainText("Today 3.1 MB of 10 MB");

  // The chart: its label is the text alternative; arrowing through the days reads each one.
  const chart = card(page, "Records per day").getByRole("group", {
    name: /^Records accepted per day, last 30 days \(UTC\)\. 1,950 records accepted in the 30 days, 65 a day on average\. Busiest day .*: 1,000\./,
  });
  await chart.focus();
  const tip = chart.locator(".ct-tip");
  await expect(tip.locator("dd")).toHaveText(["950", "100", "3.1 MB"]);
  await chart.press("ArrowLeft");
  await expect(tip.locator("dd")).toHaveText(["1,000", "0", "2.0 MB"]);

  const apps = card(page, "Per app").getByRole("table", { name: "Apps, last 30 days" });
  await expect(apps.getByRole("rowheader")).toHaveText(["shop", "worker"]);
  await expect(apps.getByRole("row").nth(1).getByRole("cell").nth(0)).toHaveText("1,900");
  await expect(apps.getByRole("row").nth(1).getByRole("cell").nth(1)).toHaveText("100");
  await expect(apps.getByRole("row").nth(2).getByRole("cell").nth(0)).toHaveText("50");
  await expect(apps.getByRole("row").nth(2).getByRole("cell").nth(1)).toHaveText("0");
  await expect(apps.getByRole("link", { name: "worker" })).toHaveAttribute("href", "/project/shop/settings/stats?app=worker#apps");

  const rejected = card(page, "Rejected records");
  const reasons = rejected.getByRole("table", { name: "Rejected records by reason" });
  await expect(reasons.getByRole("rowheader")).toHaveText([
    "Over the records-per-minute quotarecords_per_minute",
    "Invalid recordinvalid",
    "Reason not recordedunspecified",
  ]);
  await expect(reasons.getByRole("cell")).toHaveText(["60", "30", "10"]);

  // Far from the quota: the Received tile carries it, no card of its own.
  await expect(card(page, "Quota")).toHaveCount(0);
});

test("the 7-day window is in the URL", async ({ page }) => {
  await seed(TRAFFIC);
  await signIn(page);
  await page.getByRole("radio", { name: "7 days" }).click();
  await page.waitForURL((url) => url.searchParams.get("days") === "7");
  await expect(page.getByRole("radio", { name: "7 days" })).toBeChecked();
  await expect(card(page, "Per app").getByRole("table", { name: "Apps, last 7 days" })).toBeVisible();
  await expect(card(page, "Records per day").getByRole("group", { name: /^Records accepted per day, last 7 days \(UTC\)\. 1,950 records accepted/ })).toBeVisible();
});

test("near the bytes quota a card shows today against it", async ({ page }) => {
  await seed({ ...TRAFFIC, quota: { records_per_minute: 1000, bytes_per_day: 3_200_000 } });
  await signIn(page);
  const quota = card(page, "Quota");
  const meter = quota.getByRole("meter", { name: "Bytes per day" });
  await expect(meter).toHaveAttribute("aria-valuenow", "96.9");
  await expect(meter).toHaveAttribute("aria-valuetext", "3.1 MB of 3.2 MB today (96.9%)");
  await expect(quota).toContainText("1,000 records a minute");
  await expect(quota.locator(".st-row").filter({ hasText: "Rejected today by a quota" }).locator(".us-v")).toHaveText("60");
});

test("the per-app totals match the app's own ingest counters for the same days", async ({ page }) => {
  await seed(TRAFFIC);
  await signIn(page);
  for (const [i, app] of ["shop", "worker"].entries()) {
    await page.goto(`${USAGE}?days=7&app=${app}`);
    const tiles = page.getByRole("region", { name: "At the ingest edge" }).locator(".st-tile__v");
    await expect(tiles).toHaveCount(4);
    const [accepted, rejected] = await tiles.allTextContents();
    const cells = card(page, "Per app").getByRole("row").nth(i + 1).getByRole("cell");
    await expect(cells.nth(0)).toHaveText(accepted);
    await expect(cells.nth(1)).toHaveText(rejected);
  }
});

test("says so when nothing was sent and bytes are unlimited", async ({ page }) => {
  await seed({ apps: [{ id: SHOP, slug: "shop", name: "Shop" }] });
  await signIn(page);
  await expect(card(page, "Records per day")).toContainText("Nothing reached the ingest edge in the last 30 days.");
  await expect(card(page, "Records per day").getByRole("group")).toHaveCount(0);
  await expect(tile(page, "Rejected")).toContainText("Nothing received");
  await expect(tile(page, "Received")).toContainText("In the last 30 days");
  await expect(card(page, "Rejected records")).toHaveCount(0);
  await expect(card(page, "Quota")).toHaveCount(0);
});

test("says so when this install keeps no counters", async ({ page }) => {
  await seed({ apps: [{ id: SHOP, slug: "shop", name: "Shop", ingest: "off" }] });
  await signIn(page);
  await expect(page.locator(".st-card").filter({ hasText: "No usage counters" })).toContainText("This apiLens install keeps no ingest counters");
  await expect(card(page, "Records per day")).toHaveCount(0);
});

test("says so when the usage could not be loaded", async ({ page }) => {
  await seed({ apps: [{ id: SHOP, slug: "shop", name: "Shop" }], usage: "error" });
  await signIn(page);
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t load this project’s usage." })).toHaveText("Couldn’t load this project’s usage. Reload the page to try again.");
});

// Visual check (light/dark at 1440 and 390): `USAGE_SHOTS=<dir> pnpm test:e2e:fake usage`.
test("screenshots", async ({ page }) => {
  const dir = process.env.USAGE_SHOTS;
  test.skip(!dir, "set USAGE_SHOTS to a directory to capture screenshots");
  await seed(TRAFFIC);
  await signIn(page);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      await page.reload();
      await expect(card(page, "Records per day")).toBeVisible();
      await page.screenshot({ path: `${dir}/usage-${theme}-${width}.png`, fullPage: true });
    }
  }
});
