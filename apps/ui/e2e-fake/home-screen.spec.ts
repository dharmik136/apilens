// Account settings → Preferences → Home screen (#994) against the fake identity
// (e2e-fake/fake-identity.ts): the pick persists and is the view a project opens on, or Connect an
// app while the project has no ingested data. `/` opens the organizations list whatever the pick.
// `/__fake/ingested` seeds whether shop has data.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";
const PAGE = "/settings/preferences";

test.describe.configure({ mode: "serial" });

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

/** Whether the edge ever stored data for shop. */
async function seedShop(received: boolean) {
  const last_at = received ? "2026-11-16T09:00:00Z" : null;
  const res = await fetch(`${IDENTITY}/__fake/ingested`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "shop", last_at }) });
  expect(res.status).toBe(204);
}

test.afterAll(() => seedShop(false));

test("the home screen persists and decides the view a project opens on", async ({ page }) => {
  await seedShop(true);
  await signIn(page, PAGE);
  await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
  const card = page.getByRole("form", { name: "Home screen" });
  const save = card.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();

  await card.getByRole("radio", { name: /^Requests across services/ }).check();
  await save.click();
  await expect(card.getByRole("status")).toHaveText("Home screen saved.");
  await expect(save).toBeDisabled();

  await page.reload();
  await expect(page.getByRole("form", { name: "Home screen" }).getByRole("radio", { name: /^Requests across services/ })).toBeChecked();

  await page.goto("/");
  await page.waitForURL((url) => url.pathname === "/organizations");
  await page.goto("/project/shop");
  await page.waitForURL((url) => url.pathname === "/project/shop/explore");

  await page.goto(PAGE);
  await page.getByRole("radio", { name: /^Slow or failing endpoints/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Home screen saved." })).toBeVisible();
  await page.goto("/project/shop");
  await page.waitForURL((url) => url.pathname === "/project/shop/traffic");
});

test("a project with no ingested data opens Connect an app", async ({ page }) => {
  await seedShop(false);
  await signIn(page, PAGE);
  await expect(page.getByRole("form", { name: "Home screen" })).toContainText("A project without data opens Connect an app instead.");
  await page.goto("/project/shop");
  await page.waitForURL((url) => url.pathname === "/project/shop/connect");
  await expect(page.getByRole("heading", { level: 1, name: "Name your app" })).toBeVisible();
});
