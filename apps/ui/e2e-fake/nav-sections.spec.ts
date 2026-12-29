// Nav sections and cross-links (#998) against the fake identity (e2e-fake/fake-identity.ts): the
// rail lists Incidents with its open count, then the areas that hold the pages, with Access and
// Project settings under a divider; the top bar names the page and the open incidents on a phone, and
// Alert rules links to the Notification channels.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

/** The shell's open-incident count, answered by the test instead of the fake alerts API. */
async function openIncidents(page: Page, open: number) {
  await page.route("**/api/projects/shop/incidents", (route) => route.fulfill({ json: { ok: true, open } }));
}

/** The sections the install releases (`sections.*`); an omitted one is off. */
async function release(sections: Record<string, boolean>) {
  await fetch(`${IDENTITY}/__fake/sections`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sections) });
}

test.afterEach(() => release({}));

test("the rail lists Incidents with its open count, the pages by area, then Access and Project settings", async ({ page }) => {
  await release({ incidents: true });
  await openIncidents(page, 2);
  await signIn(page, "/project/shop/traffic");
  const pages = page.getByRole("complementary", { name: "Sidebar" }).getByRole("navigation", { name: "Pages" });
  // Folded to icons until hovered, which shows the pages of the open area.
  await pages.hover();
  await expect(pages.getByRole("button", { name: "API" })).toHaveAttribute("aria-expanded", "true");
  await expect(pages.getByRole("link")).toHaveText([/Incidents\s*2/, "Explore", "Traffic", "Errors", "Access", "Project settings"]);
  await expect(pages.locator(".rl-group--settings").getByRole("link")).toHaveText(["Access", "Project settings"]);
  await page.screenshot({ path: test.info().outputPath("rail-sections.png") });
});

test("on a phone the top bar shows the project, the page and the open incidents", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await release({ incidents: true });
  await openIncidents(page, 3);
  await signIn(page, "/project/shop/traffic");
  const bar = page.getByRole("banner", { name: "Top bar" });
  await expect(bar.locator(".tb-crumb--view")).toHaveText("Traffic");
  await expect(bar.locator(".tb-crumb--project .tb-name")).not.toBeEmpty();
  const badge = bar.getByRole("link", { name: "3 open incidents" });
  await expect(badge).toHaveText("3");
  await page.screenshot({ path: test.info().outputPath("mobile-bar.png") });

  // The page name follows the nav label; the badge goes to Incidents and keeps the scope.
  await page.goto("/project/shop/settings?range=7d");
  await expect(bar.locator(".tb-crumb--view")).toHaveText("Project settings");
  await bar.getByRole("link", { name: "3 open incidents" }).click();
  await page.waitForURL((url) => url.pathname === "/project/shop/incidents");
  expect(new URL(page.url()).searchParams.get("range")).toBe("7d");
  await expect(bar.locator(".tb-crumb--view")).toHaveText("Incidents");
});

test("no open incidents, no badge", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await release({ incidents: true });
  await openIncidents(page, 0);
  await signIn(page, "/project/shop/explore");
  await expect(page.locator(".tb .tb-crumb--view")).toHaveText("Explore");
  await expect(page.locator(".tb .tb-incidents")).toHaveCount(0);
});

test("while Incidents is coming soon, no badge and no open-incident count is asked", async ({ page }) => {
  let asked = 0;
  await page.route("**/api/projects/shop/incidents", (route) => {
    asked++;
    return route.fulfill({ json: { ok: true, open: 4 } });
  });
  await signIn(page, "/project/shop/traffic");
  const pages = page.getByRole("complementary", { name: "Sidebar" }).getByRole("navigation", { name: "Pages" });
  await expect(pages.getByRole("link").first()).toHaveText("Incidents");
  await expect(page.locator(".tb-incidents")).toHaveCount(0);
  expect(asked).toBe(0);
});

test("Alert rules links to the Notification channels", async ({ page }) => {
  await release({ incidents: true, notification_channels: true });
  await signIn(page, "/project/shop/incidents/rules");
  await page.locator("header.st-head").getByRole("link", { name: "Notification channels" }).click();
  await page.waitForURL((url) => url.pathname === "/project/shop/settings/alerts");
  await expect(page.locator("header.ph").getByRole("heading", { level: 1, name: "Notification channels" })).toBeVisible();
});
