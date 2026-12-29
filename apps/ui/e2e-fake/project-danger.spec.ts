// Project settings → General → Danger zone (#821) against the fake identity (e2e-fake/fake-identity.ts),
// which serves pause/resume, rename and delete for the seeded project shop (`/__fake/project`
// resets it) and lists shop in the context under its current slug, or not at all once deleted.
// The re-authentication code is the fake's fixed 123456: no email is sent by any test here.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const GENERAL = "/project/shop/settings";
const ADMIN = ["project.read", "project.update", "project.delete"];
const EDITOR = ["project.read", "project.update"];

async function seedProject(body: Record<string, unknown> = {}) {
  await fetch(`${IDENTITY}/__fake/project`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function signIn(page: Page, capabilities: string[] = ADMIN, stale = false) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: GENERAL, capabilities, stale }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === GENERAL);
}

const card = (page: Page) => page.getByRole("region", { name: "Danger zone" });
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const reauth = (page: Page) => page.getByRole("dialog", { name: "Confirm it’s you" });

test.beforeEach(async () => {
  await seedProject();
});

test.afterAll(async () => {
  await seedProject();
});

test("shows the three actions with what each one does", async ({ page }) => {
  await signIn(page);
  const c = card(page);
  await expect(c).toContainText("Pause data collection");
  await expect(c).toContainText("Old links redirect for 30 days.");
  await expect(c).toContainText("Restorable for 7 days by an org admin.");
  await expect(c).toContainText("Ingest refuses new data until you resume.");
  await expect(c.getByRole("button", { name: "Pause" })).toBeEnabled();
  await expect(c.getByRole("button", { name: "Change slug" })).toBeEnabled();
  await expect(c.getByRole("button", { name: "Delete project" })).toBeEnabled();
});

test("pauses with the typed project name and resumes without a confirmation", async ({ page }) => {
  await signIn(page);
  const c = card(page);
  await c.getByRole("button", { name: "Pause" }).click();
  const d = dialog(page, "Pause data collection for Shop?");
  await expect(d).toBeVisible();
  await expect(d.getByRole("button", { name: "Cancel" })).toBeFocused();
  const confirm = d.getByRole("button", { name: "Pause data collection" });
  const field = d.getByRole("textbox");
  await field.fill("shop");
  await expect(confirm).toBeDisabled();
  await field.fill("Shop");
  await confirm.click();
  await expect(d).toBeHidden();
  await expect(c.getByRole("status")).toHaveText("Data collection paused. Resume it from the notice at the top of the page.");
  await expect(c.getByRole("button", { name: "Pause" })).toHaveCount(0);

  const notice = page.getByRole("region", { name: "Ingest is paused" });
  await notice.getByRole("button", { name: "Resume ingest" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Pause" })).toBeVisible();
});

test("renames the slug after the availability check; the old URL redirects", async ({ page }) => {
  await signIn(page);
  const c = card(page);
  await c.getByRole("button", { name: "Change slug" }).click();
  const d = page.getByRole("dialog");
  await expect(d).toHaveAccessibleName("Change the project slug");
  const field = d.getByRole("textbox", { name: "New slug" });
  await field.fill("storefront");
  // The first check compiles the availability route under `next dev`: allow for it.
  await expect(d.getByText("Taken", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(field).toHaveAttribute("aria-invalid", "true");

  await field.fill("shop-api");
  await expect(d.getByText("Available")).toBeVisible();
  await expect(d).toHaveAccessibleName("Change the slug to shop-api?");
  await expect(d).toContainText("The project moves to /project/shop-api. Old links redirect, and shop stays reserved for 30 days.");
  await d.getByRole("button", { name: "Change slug" }).click();

  await page.waitForURL((url) => url.pathname === "/project/shop-api/settings");
  await expect(card(page).getByRole("status")).toHaveText("Slug changed. Links to /project/shop now redirect here.");

  // Permanent, although the settings layout answers 404 for a slug the user's projects do not have.
  const old = await page.request.get("/project/shop/settings/privacy", { maxRedirects: 0 });
  expect(old.status()).toBe(308);
  expect(old.headers().location).toBe("/project/shop-api/settings/privacy");
  await page.goto("/project/shop/settings/danger");
  // The section's old path under the old slug lands on the card too.
  await page.waitForURL((url) => url.pathname === "/project/shop-api/settings");
  await expect(card(page)).toBeVisible();
});

test("delete needs the exact slug; then the project is gone from the switcher without a reload", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => ((window as unknown as { marker: number }).marker = 821));
  await card(page).getByRole("button", { name: "Delete project" }).click();
  const d = dialog(page, "Delete Shop?");
  await expect(d).toContainText("An org admin can restore it for 7 days, then its data is removed.");
  await expect(d.getByRole("button", { name: "Cancel" })).toBeFocused();
  const confirm = d.getByRole("button", { name: "Delete project" });
  const field = d.getByRole("textbox");
  await field.fill("Shop");
  await expect(confirm).toBeDisabled();
  await field.fill("shop-x");
  await expect(confirm).toBeDisabled();
  await field.fill("shop");
  await confirm.click();

  await page.waitForURL((url) => url.pathname === "/org/acme/general");
  await expect(page.getByRole("status").filter({ hasText: "Project shop was deleted." })).toContainText("an organization admin can restore it");
  await expect(page.getByRole("button", { name: /^Project Shop\. Switch project/ })).toHaveCount(0);
  await page.getByRole("button", { name: /Organization menu$/ }).click();
  await expect(page.getByRole("menuitemradio", { name: /Acme/ })).toContainText("0 projects");
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(821);

  const gone = await page.goto(GENERAL);
  expect(gone?.status()).toBe(404);
});

test("a stale sign-in confirms who it is before the delete goes through", async ({ page }) => {
  await signIn(page, ADMIN, true);
  await card(page).getByRole("button", { name: "Delete project" }).click();
  const d = dialog(page, "Delete Shop?");
  await d.getByRole("textbox").fill("shop");
  await d.getByRole("button", { name: "Delete project" }).click();

  const r = reauth(page);
  await expect(r).toBeVisible();
  await r.getByRole("button", { name: "Email me a code" }).click();
  await r.getByRole("textbox", { name: "Code from the email we sent you" }).fill("123456");
  await r.getByRole("button", { name: "Confirm" }).click();
  await page.waitForURL((url) => url.pathname === "/org/acme/general");
});

test("without project.delete there is no danger zone", async ({ page }) => {
  await signIn(page, EDITOR);
  await expect(page.getByRole("region", { name: "Identifiers" })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  for (const name of ["Pause", "Change slug", "Delete project"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
});
