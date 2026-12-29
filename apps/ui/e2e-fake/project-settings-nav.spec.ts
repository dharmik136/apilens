// Project settings section nav (#800) against the fake identity (e2e-fake/fake-identity.ts): the
// sections in order, keyboard movement, `aria-current`, the page title, the menu drawer on narrow
// screens, the old paths that moved and the 404 for unknown sections. No email is sent.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const ADMIN = ["project.read", "project.update", "project.delete"];
const VIEWER = ["project.read"];

async function signIn(page: Page, next: string, capabilities: string[] = ADMIN) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next, capabilities }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

const sectionNav = (page: Page) => page.getByRole("navigation", { name: "Project settings" });

const ALL = ["General", "Apps", "Environments", "SDK setup", "Stats", "Integrations", "Capture", "Security & Privacy", "Notification channels", "Detectors", "Health checks"];

test("lists the sections in order, grouped, with the current one marked", async ({ page }) => {
  await signIn(page, "/project/shop/settings/privacy");
  const nav = sectionNav(page);
  await expect(nav.getByRole("link")).toHaveText(ALL);
  for (const group of ["Project", "Processing", "Alerting"]) await expect(nav.getByRole("list", { name: group })).toBeVisible();
  await expect(nav.getByRole("list", { name: "Alerting" }).getByRole("link")).toHaveText(["Notification channels", "Detectors", "Health checks"]);
  await expect(nav.getByRole("list", { name: "Processing" }).getByRole("link")).toHaveText(["Capture", "Security & Privacy"]);
  await expect(nav.getByRole("link", { name: "Security & Privacy" })).toHaveAttribute("aria-current", "page");
  await expect(nav.locator("[aria-current]")).toHaveCount(1);
  await expect(nav.getByRole("link", { name: "API keys" })).toHaveCount(0);
  await expect(page).toHaveTitle(/^Security & Privacy · Project settings/);
});

test("moves through the sections with the keyboard", async ({ page }) => {
  await signIn(page, "/project/shop/settings/capture");
  const nav = sectionNav(page);
  await nav.getByRole("link", { name: "Capture" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(nav.getByRole("link", { name: "Security & Privacy" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(nav.getByRole("link", { name: "Integrations" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(nav.getByRole("link", { name: "Health checks" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(nav.getByRole("link", { name: "General" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(nav.getByRole("link", { name: "Health checks" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(nav.getByRole("link", { name: "General" })).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === "/project/shop/settings/apps");
  await expect(nav.getByRole("link", { name: "Apps" })).toHaveAttribute("aria-current", "page");
});

test("a section names itself in the header, the nav and the tab title", async ({ page }) => {
  await signIn(page, "/project/shop/settings/stats");
  await expect(page.locator("header.ph").getByRole("heading", { level: 1, name: "Stats" })).toBeVisible();
  await expect(sectionNav(page).getByRole("link", { name: "Stats" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveTitle(/^Stats · Project settings/);
});

// The danger zone is a card on General: everyone sees the same sections.
test("a viewer sees every section", async ({ page }) => {
  await signIn(page, "/project/shop/settings/stats", VIEWER);
  await expect(sectionNav(page).getByRole("link")).toHaveText(ALL);
});

test("the paths of sections that moved redirect for good, with their query", async ({ page }) => {
  await signIn(page, "/project/shop/settings");
  for (const [old, now] of [
    ["/project/shop/settings/danger", "/project/shop/settings#danger"],
    ["/project/shop/settings/ingest?app=worker", "/project/shop/settings/stats?app=worker#apps"],
    ["/project/shop/settings/retention", "/project/shop/settings/stats#retention"],
    ["/project/shop/settings/usage", "/project/shop/settings/stats"],
  ]) {
    const res = await page.request.get(old, { maxRedirects: 0 });
    expect(res.status(), old).toBe(308);
    expect(new URL(res.headers().location, "http://localhost").href.replace("http://localhost", ""), old).toBe(now);
  }
  await page.goto("/project/shop/settings/danger");
  await expect(page.getByRole("region", { name: "Danger zone" })).toBeVisible();
});

test("on a narrow screen the sections are in the menu drawer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/project/shop/settings/stats");
  const nav = sectionNav(page);
  await expect(nav).toBeHidden();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(nav.getByRole("link", { name: "Stats" })).toBeInViewport();
  await expect(nav.getByRole("link", { name: "Stats" })).toHaveAttribute("aria-current", "page");
  // Picking a section opens it and closes the drawer.
  await nav.getByRole("link", { name: "Integrations" }).click();
  await page.waitForURL((url) => url.pathname === "/project/shop/settings/integrations");
  await expect(page.locator("header.ph").getByRole("heading", { level: 1, name: "Integrations" })).toBeVisible();
  await expect(nav).toBeHidden();
});

test("unknown and nested sections are 404, and so is a project the user cannot see", async ({ page }) => {
  await signIn(page, "/project/shop/settings");
  for (const path of ["/project/shop/settings/general", "/project/shop/settings/privacy/x", "/project/shop/settings/danger/x", "/project/nope/settings"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "That page doesn’t exist." })).toBeVisible();
  }
});

// Visual check (light/dark at 1440 and 390): `SETTINGS_NAV_SHOTS=<dir> pnpm test:e2e:fake project-settings-nav`.
test("screenshots", async ({ page }) => {
  const dir = process.env.SETTINGS_NAV_SHOTS;
  test.skip(!dir, "set SETTINGS_NAV_SHOTS to a directory to capture screenshots");
  await signIn(page, "/project/shop/settings/privacy");
  for (const [name, path] of [
    ["privacy", "/project/shop/settings/privacy"],
    ["general", "/project/shop/settings"],
  ]) {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => localStorage.setItem("theme", t), theme);
      await page.emulateMedia({ colorScheme: theme as "light" | "dark" });
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
        await page.goto(path);
        await page.screenshot({ path: `${dir}/settings-${name}-${theme}-${width}.png` });
      }
    }
  }
});
