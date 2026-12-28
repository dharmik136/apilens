// Endpoint settings (#593), all of them in one dialog opened from the endpoint's row on Traffic:
// expected status codes, the slow-request threshold and leaving the endpoint out of the metrics,
// against the fake identity (e2e-fake/fake-identity.ts), which keeps them per app. The row menu's
// own items are in traffic.spec.ts. No email is sent by any test here.
import AxeBuilder from "./axe";
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const PAGE = "/project/shop/traffic?range=24h&env=all";
const SHOP_ID = "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
const BILLING_ID = "8a2d3b4c-5e6f-4a71-9bac-1d2e3f4a5b6c";

const POINTS = [0, 1].map((i) => ({ ts: new Date(Date.UTC(2026, 10, 5, 10, i * 15)).toISOString(), requests: 4100, client_errors: 145, server_errors: 1, p95_ms: 220 }));
const SUMMARY = { from: "", to: "", requests: 8200, client_errors: 290, server_errors: 2, error_rate: 0.035, p50_ms: 31, p95_ms: 220, p99_ms: 900, requests_per_minute: 5.7, apdex: 0.97 };
const ORDERS = { method: "GET", path: "/orders/{id}", requests: 8200, client_errors: 290, server_errors: 2, error_rate: 0.035, p50_ms: 31, p95_ms: 220, apdex: 0.97 };

async function post(path: string, body: unknown) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}
const seed = () => post("/__fake/traffic", { project: "shop", envs: { "": { summary: SUMMARY, points: POINTS, endpoints: [ORDERS] } } });
const twoApps = () => post("/__fake/apps", { apps: [{ id: SHOP_ID, slug: "shop", name: "Shop" }, { id: BILLING_ID, slug: "billing", name: "Billing" }] });

async function signIn(page: Page, seeds: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next: PAGE, ...seeds }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === "/project/shop/traffic");
}

const row = (page: Page) => page.getByRole("table", { name: "Endpoints" }).getByRole("link", { name: "/orders/{id}", exact: true });

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Settings for GET /orders/{id}" }).click();
  await page.getByRole("menu", { name: "Settings for GET /orders/{id}" }).getByRole("menuitem", { name: "All settings" }).click();
}

test.afterEach(async () => {
  // Forgets the endpoint's settings, then puts back shop's one app and its own traffic.
  await post("/__fake/endpoint", { project: "shop", method: "GET", path: "/orders/{id}", tabs: {} });
  await post("/__fake/apps", { apps: [] });
  await post("/__fake/traffic", { project: "shop", envs: {} });
});

test("the settings menu saves expected status codes, the threshold and exclusion", async ({ page }) => {
  await seed();
  await signIn(page);
  await openSettings(page);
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
  await dialog.getByRole("checkbox", { name: "Exclude from metrics" }).check();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  // Excluded, it leaves the table; the message leads to where its settings stay in reach.
  await expect(row(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Include it again" }).click();
  await page.waitForURL((url) => url.searchParams.get("path") === "/orders/{id}");

  // Reopened, the dialog shows what was saved.
  await openSettings(page);
  await expect(codes).toHaveValue("404, 409");
  await expect(threshold).toHaveValue("250");
  const excluded = dialog.getByRole("checkbox", { name: "Exclude from metrics" });
  await expect(excluded).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Included again, it is back in the table.
  await openSettings(page);
  await excluded.uncheck();
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(row(page)).toHaveCount(1);
});

test("the settings are read-only without capture.manage", async ({ page }) => {
  await seed();
  await signIn(page, { capabilities: ["project.read"] });
  await openSettings(page);
  const dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  await expect(dialog.getByText("Only project admins can change them.")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Expected status codes" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Save settings" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("the settings dialog asks which app and saves for that app", async ({ page }) => {
  await seed();
  await twoApps();
  await signIn(page);
  await openSettings(page);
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

  // Billing's settings have them; Shop's do not.
  await openSettings(page);
  await expect(app).toHaveValue(BILLING_ID);
  await expect(codes).toHaveValue("404");
  await app.selectOption({ label: "Shop" });
  await expect(dialog).toContainText("GET /orders/{id} in app Shop");
  await expect(codes).toHaveValue("");
});

test("screenshots of the row menu, the dialog and the way back", async ({ page }) => {
  await seed();
  await twoApps();
  await signIn(page);
  const trigger = page.getByRole("button", { name: "Settings for GET /orders/{id}" });
  const menu = page.getByRole("menu", { name: "Settings for GET /orders/{id}" });
  const dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1280, 390]) {
      const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`endpoint-${name}-${theme}-${width}.png`), caret: "initial" });
      await page.setViewportSize({ width, height: 844 });
      await page.goto(PAGE);
      await trigger.click();
      await expect(menu.getByRole("menuitemcheckbox", { name: "Exclude from metrics" })).toBeEnabled();
      await expect(menu).toBeInViewport({ ratio: 1 });
      await shot("menu");
      // On a phone the row is a card: its method has a line of its own above the path.
      if (width === 390) {
        const [method, path] = [await page.locator(".tr-row .tr-method").boundingBox(), await row(page).boundingBox()];
        expect(method!.width).toBeGreaterThan(200);
        expect(method!.y + method!.height).toBeLessThanOrEqual(path!.y);
      }
      await menu.getByRole("menuitem", { name: "All settings" }).click();
      await expect(dialog).toBeInViewport({ ratio: 1 });
      const a11y = await new AxeBuilder({ page }).include(".ep-dialog").analyze();
      expect(a11y.violations).toEqual([]);
      await shot("dialog");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.goto("/project/shop/traffic?range=24h&env=all&method=GET&path=%2Fnone");
      await expect(page.getByRole("button", { name: "Settings for GET /none" })).toBeVisible();
      await shot("alone");
    }
  }
});

test("an old endpoint link answers with the not-found page", async ({ page }) => {
  await signIn(page);
  const answer = await page.goto("/project/shop/endpoints/GET/%2Forders%2F%7Bid%7D?range=24h");
  expect(answer?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "That page doesn’t exist." })).toBeVisible();
});
