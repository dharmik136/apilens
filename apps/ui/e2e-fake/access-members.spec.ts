// Access › Members (#806) against the fake identity (e2e-fake/fake-identity.ts): the list with each
// person's effective role, when they were added, the default access, search on a long list, the role
// and source filters of a link, paging in the URL, the restricted-and-empty, error states, and a viewer seeing the same
// list. The fake's measured seed is nine acme people under the `org_role` default. No email is sent.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const ADMIN = ["project.read", "project.update", "api_keys.create", "api_keys.revoke", "access.manage", "audit.read"];
const VIEWER = ["project.read"];

async function seed(body: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/access`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, next: string, capabilities: string[] = ADMIN) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next, capabilities }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === new URL(next, "http://x").pathname);
}

const table = (page: Page) => page.getByRole("table", { name: "People with access to Shop" });
/** The people: the pending invitations follow them as rows of their own. */
const rows = (page: Page) => table(page).locator("tbody tr").filter({ hasNotText: "Pending" });
const everyone = (page: Page) => page.getByRole("combobox", { name: "Everyone in Acme" });
const roleOf = (page: Page, name: string) => page.getByRole("combobox", { name: `Role of ${name}` });

const THIRTY = Array.from({ length: 30 }, (_, i) => ({
  user_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  name: `Person ${String(i + 1).padStart(2, "0")}`,
  email: `person${String(i + 1).padStart(2, "0")}@example.com`,
  org_role: i === 0 ? "owner" : "member",
  direct_role: null,
  added_at: "2026-10-01T10:00:00Z",
  last_active_at: "2026-11-01T10:00:00Z",
}));
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByRole("rowheader", { name: new RegExp(name) }) });

test.beforeEach(async () => {
  await seed();
});
test.afterAll(async () => {
  await seed();
});

test("lists everyone with their effective role and when they were added", async ({ page }) => {
  await signIn(page, "/project/shop/access");
  await expect(everyone(page)).toHaveValue("org_role");
  await expect(rows(page)).toHaveCount(9);
  await expect(table(page).locator("thead th")).toHaveText(["Person", "Role", "Added", "Actions"]);

  // Organization owners and admins are Admin everywhere: a label with the reason, not a select.
  for (const name of ["Olive Owner", "Ada Admin"]) {
    const role = row(page, name).locator("td").first();
    await expect(role).toHaveText("Admin");
    await expect(role.locator(".ah-badge")).toHaveAttribute("title", "Organization owners and admins are Admin on every project.");
    await expect(roleOf(page, name)).toHaveCount(0);
  }
  await expect(row(page, "Olive Owner").getByRole("rowheader")).toContainText("olive@example.com");
  await expect(row(page, "Olive Owner").locator("time")).toHaveAttribute("datetime", /^2026-/);

  // Everyone else: the role that applies, whichever source gives it.
  await expect(roleOf(page, "Max Member")).toHaveValue("editor");
  await expect(roleOf(page, "Tom Becker")).toHaveValue("editor");
  await expect(roleOf(page, "Vera Viewer")).toHaveValue("viewer");
});

test("search on a list longer than a page, by name or email, keeps the query in the URL", async ({ page }) => {
  await signIn(page, "/project/shop/access");
  // Nine people fit on the page: no search until the list runs past one.
  await expect(rows(page)).toHaveCount(9);
  await expect(page.getByRole("searchbox", { name: "Search people" })).toHaveCount(0);

  await seed({ members: THIRTY });
  await page.reload();
  const search = page.getByRole("searchbox", { name: "Search people" });
  await search.fill("person 07");
  await page.waitForURL((url) => url.searchParams.get("q") === "person 07");
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, "Person 07")).toHaveCount(1);

  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await search.fill("person12@example");
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, "Person 12")).toHaveCount(1);

  await search.fill("nobody-here");
  await expect(page.getByText("Nobody matches “nobody-here”")).toBeVisible();
  await page.getByRole("link", { name: "Clear search" }).click();
  await expect(rows(page)).toHaveCount(25);
});

test("a link's role and source filters still apply", async ({ page }) => {
  await signIn(page, "/project/shop/access");
  await page.goto("/project/shop/access?role=editor");
  await expect(rows(page)).toHaveCount(3);
  await page.goto("/project/shop/access?role=editor&source=direct");
  await expect(rows(page).locator("th")).toHaveText([/Lena Kovač/, /Tom Becker/]);
  await page.goto("/project/shop/access?source=org_role");
  await expect(rows(page)).toHaveCount(3);
});

test("pages through a long list with the page in the URL", async ({ page }) => {
  await seed({ members: THIRTY, invitations: [] });
  await signIn(page, "/project/shop/access");
  await expect(rows(page)).toHaveCount(25);
  const pages = page.getByRole("navigation", { name: "Members pages" });
  await expect(pages.locator(".pg-range")).toHaveText("Showing 1–25 of 30");
  await pages.getByRole("link", { name: /Next/ }).click();
  await page.waitForURL((url) => url.searchParams.get("page") === "2");
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).first().locator("th")).toContainText("Person 26");

  // A search starts again at page 1.
  await page.getByRole("searchbox", { name: "Search people" }).fill("person");
  await page.waitForURL((url) => url.searchParams.get("q") === "person" && !url.searchParams.has("page"));
  await expect(rows(page)).toHaveCount(25);
});

test("a restricted project nobody was added to says so", async ({ page }) => {
  await seed({
    default_access: "none",
    invitations: [],
    members: [
      { user_id: "0c9d8e7f-6a5b-4c3d-8e2f-1a0b9c8d7e6f", name: "Fake User", email: "you@example.com", org_role: "owner", direct_role: null, added_at: "2026-10-01T10:00:00Z", last_active_at: null },
      { user_id: "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f", name: "Max Member", email: "max@example.com", org_role: "member", direct_role: null, added_at: "2026-10-01T10:00:00Z", last_active_at: null },
    ],
  });
  await signIn(page, "/project/shop/access");
  await expect(page.getByText(/^Nobody has been added to shop$/i)).toBeVisible();
  await expect(page.getByText("is restricted: only organization owners and admins can open it.")).toBeVisible();
  await expect(everyone(page)).toHaveValue("none");
  await expect(page.getByRole("button", { name: "Invite people" })).toBeEnabled();
});

test("an API failure says so instead of an empty list", async ({ page }) => {
  await seed({ down: true });
  await signIn(page, "/project/shop/access");
  await expect(page.getByRole("alert").filter({ hasText: "Couldn’t load" })).toHaveText(/^Couldn’t load the people with access to shop\. Reload the page to try again\.$/i);
  await expect(table(page)).toHaveCount(0);
});

test("a viewer sees the same list, read-only", async ({ page }) => {
  await signIn(page, "/project/shop/access", VIEWER);
  await expect(page.getByText("Only project admins can change who has access. You can see everyone who does.")).toBeVisible();
  await expect(rows(page)).toHaveCount(9);
  // Changing access (#807) is out of reach: roles are labels, rows have no menu.
  await expect(row(page, "Tom Becker").locator("td").first()).toHaveText("Editor");
  await expect(table(page).getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Invite people" })).toBeDisabled();
  await expect(table(page).getByRole("combobox")).toHaveCount(0);
});

test("at 390 px the page keeps its width and each person's name and role are in view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/project/shop/access");
  const tom = row(page, "Tom Becker");
  await tom.scrollIntoViewIfNeeded();
  await expect(tom.getByText("Tom Becker")).toBeInViewport({ ratio: 1 });
  // On one line, not squeezed to a letter a line.
  expect((await tom.getByText("Tom Becker").boundingBox())!.height).toBeLessThan(30);
  await expect(roleOf(page, "Tom Becker")).toBeInViewport({ ratio: 1 });
  const scrolls = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(scrolls).toBe(false);
});

// Visual check (light/dark at 1440 and 390): `ACCESS_SHOTS=<dir> pnpm test:e2e:fake access-members`.
test("screenshots", async ({ page }) => {
  const dir = process.env.ACCESS_SHOTS;
  test.skip(!dir, "set ACCESS_SHOTS to a directory to capture screenshots");
  await signIn(page, "/project/shop/access");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme as "light" | "dark" });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      await page.goto("/project/shop/access");
      await expect(rows(page).first()).toBeVisible();
      await page.screenshot({ path: `${dir}/access-members-${theme}-${width}.png`, fullPage: true });
    }
  }
});
