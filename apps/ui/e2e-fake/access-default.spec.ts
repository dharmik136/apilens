// Access › Members › Default access (#808) against the fake identity (e2e-fake/fake-identity.ts):
// the one row above the people, every transition between the three defaults, the dry run's count and names in the confirmation,
// cancel leaving the setting unchanged, a stale sign-in, and a viewer
// seeing the setting read-only. The fake's measured seed is nine acme people under `org_role`:
// three of them (Max, Vera, Sam) have access only through the default. No email is sent.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const ADMIN = ["project.read", "project.update", "api_keys.create", "api_keys.revoke", "access.manage", "audit.read"];
const VIEWER = ["project.read"];

async function seed(body: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/access`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, capabilities: string[] = ADMIN, stale = false) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: "/project/shop/access", capabilities, stale }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === "/project/shop/access");
}

const select = (page: Page) => page.getByRole("combobox", { name: "Everyone in Acme" });
/** The row's card: the select and, inside it, the result of the last change. */
const card = (page: Page) => page.locator(".st-card").filter({ has: select(page) });
const status = (page: Page) => card(page).getByRole("status");
const FOLLOW = "org_role";
const VIEW = "viewer";
const RESTRICTED = "none";
const pick = (page: Page, value: string) => select(page).selectOption(value);
const people = (page: Page) => page.getByRole("table", { name: /^People with access to / }).getByRole("row").filter({ hasNotText: "Pending" }).locator("th[scope=row]");

test.beforeEach(async () => {
  await seed();
});
test.afterAll(async () => {
  await seed();
});

test("is one row above the people: a select with the three choices and the current one picked", async ({ page }) => {
  await signIn(page);
  await expect(select(page)).toHaveValue(FOLLOW);
  await expect(select(page).locator("option")).toHaveText(["Org role", "Viewer", "No access"]);
  await expect(select(page)).toHaveAttribute("title", "Organization members can edit and organization viewers can view.");
  await expect(card(page)).toContainText("Default access for org members who are not listed below.");
  const table = await page.getByRole("table", { name: /^People with access to / }).boundingBox();
  const row = await card(page).boundingBox();
  expect(row!.y + row!.height).toBeLessThan(table!.y);
});

test("org role → restricted: the dry run's count and names, then No access", async ({ page }) => {
  await signIn(page);
  await expect(people(page)).toHaveCount(9);
  await pick(page, RESTRICTED);
  const d = page.getByRole("dialog", { name: "Restrict shop?" });
  await expect(d).toBeVisible();
  await expect(d.getByRole("button", { name: "Cancel" })).toBeFocused();
  // The fake's dry run counts Max, Vera and Sam; Lena keeps her direct Viewer grant but drops.
  await expect(d.locator('[data-impact="lose"]')).toHaveText("3 people lose access to shop: Max Member, Sam Okafor and Vera Viewer.");
  await expect(d.locator('[data-impact="drop"]')).toHaveText("1 person drops to Viewer: Lena Kovač.");
  await d.getByRole("button", { name: "Restrict project" }).click();
  await expect(d).toBeHidden();
  await expect(status(page)).toHaveText("This project is now restricted.");
  await expect(select(page)).toHaveValue(RESTRICTED);
  await expect(people(page)).toHaveCount(6);

  await page.reload();
  await expect(select(page)).toHaveValue(RESTRICTED);
});

test("org role → view only drops editors without taking access", async ({ page }) => {
  await signIn(page);
  await pick(page, VIEW);
  const d = page.getByRole("dialog", { name: "Change the default access of shop?" });
  await expect(d.locator('[data-impact="lose"]')).toHaveCount(0);
  await expect(d.locator('[data-impact="drop"]')).toHaveText("2 people drop to Viewer: Lena Kovač and Max Member.");
  await d.getByRole("button", { name: "Change default access" }).click();
  await expect(status(page)).toHaveText("Everyone in the organization can now view this project.");
  await expect(select(page)).toHaveValue(VIEW);
  await expect(people(page)).toHaveCount(9);
});

test("view only → restricted confirms; restricted → org role saves at once", async ({ page }) => {
  await seed({ default_access: "viewer" });
  await signIn(page);
  await expect(select(page)).toHaveValue(VIEW);

  await pick(page, RESTRICTED);
  const d = page.getByRole("dialog", { name: "Restrict shop?" });
  await expect(d.locator('[data-impact="lose"]')).toContainText("3 people lose access to shop");
  await d.getByRole("button", { name: "Restrict project" }).click();
  await expect(d).toBeHidden();
  await expect(select(page)).toHaveValue(RESTRICTED);

  // Widening asks nothing.
  await pick(page, FOLLOW);
  await expect(status(page)).toHaveText("Default access now follows the organization role.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(select(page)).toHaveValue(FOLLOW);
});

test("restricted → view only and view only → org role widen without a dialog", async ({ page }) => {
  await seed({ default_access: "none" });
  await signIn(page);
  await expect(select(page)).toHaveValue(RESTRICTED);
  await pick(page, VIEW);
  await expect(status(page)).toHaveText("Everyone in the organization can now view this project.");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await expect(select(page)).toHaveValue(VIEW);
  await pick(page, FOLLOW);
  await expect(status(page)).toHaveText("Default access now follows the organization role.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("restricted → org role widens without a dialog and brings everyone back", async ({ page }) => {
  await seed({ default_access: "none" });
  await signIn(page);
  await expect(people(page)).toHaveCount(6);
  await pick(page, FOLLOW);
  await expect(status(page)).toHaveText("Default access now follows the organization role.");
  await expect(people(page)).toHaveCount(9);
});

test("cancel (button or Escape) leaves the setting unchanged", async ({ page }) => {
  await signIn(page);
  await pick(page, RESTRICTED);
  const d = page.getByRole("dialog", { name: "Restrict shop?" });
  await d.getByRole("button", { name: "Cancel" }).click();
  await expect(d).toBeHidden();
  await expect(select(page)).toHaveValue(FOLLOW);
  await expect(status(page)).toHaveText("Cancelled. The default access is unchanged.");

  await pick(page, VIEW);
  await expect(page.getByRole("dialog", { name: "Change the default access of shop?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(select(page)).toHaveValue(FOLLOW);

  await page.reload();
  await expect(select(page)).toHaveValue(FOLLOW);
  await expect(people(page)).toHaveCount(9);
});

test("names five people and counts the rest", async ({ page }) => {
  const members = Array.from({ length: 12 }, (_, i) => ({
    user_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    name: `Person ${String(i + 1).padStart(2, "0")}`,
    email: `person${String(i + 1).padStart(2, "0")}@example.com`,
    org_role: i === 0 ? "owner" : "member",
    direct_role: null,
    added_at: "2026-10-01T10:00:00Z",
    last_active_at: null,
  }));
  await seed({ members });
  await signIn(page);
  await pick(page, RESTRICTED);
  const d = page.getByRole("dialog", { name: "Restrict shop?" });
  await expect(d.locator('[data-impact="lose"]')).toHaveText("11 people lose access to shop: Person 02, Person 03, Person 04, Person 05, Person 06 and 6 more.");
});

test("a stale sign-in confirms who you are before the dry run", async ({ page }) => {
  await signIn(page, ADMIN, true);
  await pick(page, RESTRICTED);
  const r = page.getByRole("dialog", { name: "Confirm it’s you" });
  await expect(r).toBeVisible();
  await r.getByRole("button", { name: "Email me a code" }).click();
  await r.getByRole("textbox", { name: "Code from the email we sent you" }).fill("123456");
  await r.getByRole("button", { name: "Confirm" }).click();
  await expect(r).toBeHidden();
  const d = page.getByRole("dialog", { name: "Restrict shop?" });
  await expect(d.locator('[data-impact="lose"]')).toContainText("3 people lose access");
  await d.getByRole("button", { name: "Restrict project" }).click();
  await expect(status(page)).toHaveText("This project is now restricted.");
  await expect(select(page)).toHaveValue(RESTRICTED);
});

test("a viewer sees the current setting read-only", async ({ page }) => {
  await seed({ default_access: "viewer" });
  await signIn(page, VIEWER);
  await expect(select(page)).toHaveValue(VIEW);
  await expect(select(page)).toBeDisabled();
  await expect(card(page).getByText("Only project admins can change the default access.")).toBeVisible();
});

// Visual check (light/dark at 1440 and 390): `ACCESS_SHOTS=<dir> pnpm test:e2e:fake access-default`.
test("screenshots", async ({ page }) => {
  const dir = process.env.ACCESS_SHOTS;
  test.skip(!dir, "set ACCESS_SHOTS to a directory to capture screenshots");
  await seed({ default_access: "none" });
  await signIn(page);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme as "light" | "dark" });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      await page.goto("/project/shop/access");
      await expect(card(page)).toBeVisible();
      await page.screenshot({ path: `${dir}/access-default-${theme}-${width}.png`, fullPage: true });
      await page.screenshot({ path: `${dir}/access-default-${theme}-${width}-first-screen.png` });
    }
  }
  await seed({ default_access: "org_role" });
  await page.goto("/project/shop/access");
  await pick(page, RESTRICTED);
  await expect(page.getByRole("dialog", { name: "Restrict shop?" })).toBeVisible();
  await page.screenshot({ path: `${dir}/access-default-confirm.png` });
});
