// Issue triage on the Errors page (Incidents ticket 12) against the fake identity: the status filter
// (archived Issues are hidden by default), the Regressed state, resolve, archive and unresolve for
// editors, and the Resolve menu of an Issue's page; viewers see no actions.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";

async function release(sections: Record<string, boolean>) {
  await fetch(`${IDENTITY}/__fake/sections`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sections) });
}

async function signIn(page: Page, next: string, extra: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next, ...extra }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

test.beforeEach(() => release({ errors: true }));
test.afterEach(() => release({}));

test("a regressed Issue says so", async ({ page }) => {
  await signIn(page, "/project/shop/errors");
  const rows = page.getByRole("table", { name: "Issues" }).getByRole("row");
  await expect(rows.nth(2)).toContainText("ValueError: bad qty");
  await expect(rows.nth(2)).toContainText("Regressed");
  await expect(rows.nth(1)).not.toContainText("Regressed");
});

test("resolving moves an Issue out of Unresolved and the filter finds it", async ({ page }) => {
  await signIn(page, "/project/shop/errors");
  const table = page.getByRole("table", { name: "Issues" });
  await page.getByRole("button", { name: "Resolve KeyError: order not found" }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table.getByRole("row").nth(1)).toContainText("Resolved");

  await page.getByRole("navigation", { name: "Status" }).getByRole("link", { name: "Unresolved" }).click();
  await expect(table.getByRole("row")).toHaveCount(2); // header + the other Issue
  await expect(table).not.toContainText("KeyError: order not found");

  await page.getByRole("navigation", { name: "Status" }).getByRole("link", { name: "Resolved", exact: true }).click();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("KeyError: order not found");
});

test("archiving hides an Issue from the default list; the Archived tab shows it and Unarchive brings it back", async ({ page }) => {
  await signIn(page, "/project/shop/errors");
  const table = page.getByRole("table", { name: "Issues" });
  await page.getByRole("button", { name: "Archive ValueError: bad qty" }).click();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).not.toContainText("ValueError: bad qty");

  await page.getByRole("navigation", { name: "Status" }).getByRole("link", { name: "Archived", exact: true }).click();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText("ValueError: bad qty");
  await expect(table).not.toContainText("Regressed");

  await page.getByRole("button", { name: "Unarchive ValueError: bad qty" }).click();
  await expect(page.getByRole("table", { name: "Issues" })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Status" }).getByRole("link", { name: "Not archived" }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
});

test("the Issue page shows who resolved it and when", async ({ page }) => {
  await signIn(page, "/project/shop/errors/0a1b2c3d-0000-4000-8000-000000000001");
  await page.getByRole("button", { name: "Resolve KeyError: order not found" }).click();
  await page.getByRole("menuitem", { name: "Resolve now" }).click();
  await expect(page.getByLabel("Triage")).toContainText("Resolved by You");
  await expect(page.getByRole("button", { name: "Unresolve KeyError: order not found" })).toBeVisible();
});

test("viewers see the Issues without triage actions", async ({ page }) => {
  await signIn(page, "/project/shop/errors", { role: "viewer" });
  await expect(page.getByRole("table", { name: "Issues" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Resolve|Unresolve|Archive|Unarchive)/ })).toHaveCount(0);

  await page.getByRole("link", { name: "KeyError: order not found" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("KeyError: order not found");
  await expect(page.getByRole("button", { name: /^(Resolve|Unresolve|Archive|Unarchive)/ })).toHaveCount(0);
});

test("an Issue is resolved in the current release or in a commit", async ({ page }) => {
  await signIn(page, "/project/shop/errors/0a1b2c3d-0000-4000-8000-000000000001");
  const resolve = page.getByRole("button", { name: "Resolve KeyError: order not found", exact: true });
  await resolve.click();
  await page.getByRole("menuitem", { name: "In current release v2.41.1" }).click();
  await expect(page.getByLabel("Triage")).toContainText("Resolved in v2.41.1");

  await page.getByRole("button", { name: "Unresolve KeyError: order not found" }).click();
  await resolve.click();
  await page.getByRole("menuitem", { name: "In a commit…" }).click();
  const send = page.getByRole("button", { name: "Resolve in commit" });
  await page.getByLabel("Commit that fixes it").fill("nope");
  await expect(send).toBeDisabled();
  await page.getByLabel("Commit that fixes it").fill("a41c9e2");
  await send.click();
  await expect(page.getByLabel("Triage")).toContainText("Resolved in commit a41c9e2");
});
