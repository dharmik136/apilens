// Welcome, where onboarding settles the organization, against the fake identity
// (e2e-fake/fake-identity.ts): the invitations on offer, or naming a new organization, which goes
// on to inviting the team and the first project. Every sign-in here is seeded `no_orgs`, as a
// first sign-in really is. Nothing sends mail.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";
const PAGE = "/onboarding/welcome";

// The fake keeps one profile and these tests rename it, so they run one after another.
test.describe.configure({ mode: "serial" });

async function fakeProfile(name: string) {
  await fetch(`${IDENTITY}/__fake/profile`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

/** Signs a brand-new fake user in (no organization) with what Welcome should offer them. */
async function signIn(page: Page, seeds: Record<string, unknown> = {}) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: PAGE, no_orgs: true, ...seeds }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === PAGE);
  // `next dev` compiles the route on its first visit, which can outlast the default timeout.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 20_000 });
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const cards = (page: Page) => page.getByTestId("welcome-org");
const orgName = (page: Page) => page.getByLabel("Organization name");
const address = (page: Page) => page.getByRole("textbox", { name: "Address", exact: true });
const create = (page: Page) => page.getByRole("button", { name: "Create organization", exact: true });
/** The address line under the name, while its field is closed. */
const addressLine = (page: Page) => page.locator(".wc-url");
/** What became of an invitation that could not be accepted. */
const notice = (page: Page) => page.locator('[data-code="invitation_gone"]');

/** What someone else does to an invitation while Welcome is open. */
async function elsewhere(id: string, state: "accepted" | "revoked") {
  await fetch(`${IDENTITY}/__fake/invitations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, state }),
  });
}

const GLOBEX_INVITE = "11111111-1111-4111-8111-111111111111";
const HOOLI_INVITE = "22222222-2222-4222-8222-222222222222";

test.beforeEach(() => fakeProfile("Ada Lovelace"));
test.afterAll(() => fakeProfile("Fake User"));

// Welcome creates the organization only. Inviting the team comes next and can wait, and then the
// organization's own home leads to its first project.
test("creating an organization goes on to invite the team, then to its first project", async ({ page }) => {
  await signIn(page);
  await expect(heading(page, "Name your organization")).toBeVisible();
  await expect(page.getByLabel("Project name")).toHaveCount(0);
  await orgName(page).fill("Lovelace Labs");
  await create(page).click();

  await page.waitForURL((url) => url.pathname === "/onboarding/invite" && url.searchParams.get("org") === "lovelace-labs");
  await expect(heading(page, "Invite your team")).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();

  await page.waitForURL((url) => url.pathname === "/org/lovelace-labs");
  await page.getByRole("link", { name: "Create your first project" }).click();
  await page.waitForURL((url) => url.pathname === "/org/lovelace-labs/projects/new");
  await page.getByLabel("Project name").fill("Checkout API");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL((url) => url.pathname === "/project/checkout-api/connect");
});

test("without an organization it offers only creating one, named after the user", async ({ page }) => {
  await signIn(page);
  await expect(heading(page, "Name your organization")).toBeVisible();

  // No step bar, no Back, and nothing to choose between.
  await expect(page.locator(".ob-steps")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Back" })).toHaveCount(0);
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Organization" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Join your team instead" })).toHaveCount(0);

  await expect(orgName(page)).toHaveValue("Ada's org");
  await expect(addressLine(page)).toHaveText(/\/org\/adas-org$/);
  await expect(page.locator("#wc-slug-msg")).toContainText("Available");
  await expect(create(page)).toBeEnabled();

  // The address follows the name until it is edited, and again once it is reset.
  await orgName(page).fill("Grace Labs");
  await expect(addressLine(page)).toHaveText(/\/org\/grace-labs$/);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(address(page)).toHaveValue("grace-labs");
  await address(page).fill("grace");
  await orgName(page).fill("Hopper Labs");
  await expect(address(page)).toHaveValue("grace");
  await expect(page.getByText("Not following the name since you edited it.")).toBeVisible();
  await page.getByRole("button", { name: "Reset address" }).click();
  await expect(address(page)).toHaveValue("hopper-labs");
});

// A name `slugify` leaves nothing of (CJK, Arabic, Cyrillic, emoji) suggests no organization name
// at all, since its address would come from the possessive alone. The fields then say what to type,
// instead of a disabled button with nothing said.
test("a name that gives no address suggests none, and says what to type", async ({ page }) => {
  await fakeProfile("张伟");
  await signIn(page);
  await expect(heading(page, "Name your organization")).toBeVisible();
  await expect(orgName(page)).toHaveValue("");
  await expect(create(page)).toBeDisabled();

  // Too short is said once something was typed.
  await expect(orgName(page)).toHaveAttribute("aria-invalid", "false");
  await orgName(page).fill("张");
  await expect(orgName(page)).toHaveAttribute("aria-invalid", "true");
  await expect(orgName(page)).toHaveAccessibleDescription("Use at least 2 characters.");
  await expect(create(page)).toBeDisabled();

  // Their own organization's name, which gives no address either: the address is next.
  await orgName(page).fill("张伟科技");
  await expect(orgName(page)).toHaveAttribute("aria-invalid", "false");
  await expect(address(page)).toHaveValue("");
  await expect(address(page)).toHaveAttribute("aria-invalid", "true");
  await expect(address(page)).toHaveAccessibleDescription("This name has no letters we can use in a link. Pick an address:");
  await expect(create(page)).toBeDisabled();
  await expect(page.locator(".wc-badge")).toHaveText(["example", "you-org"]);

  // Typing one is all it takes, and the field that opened by itself stays while they type.
  await address(page).pressSequentially("zhang-wei");
  await expect(address(page)).toHaveValue("zhang-wei");
  await expect(address(page)).toBeFocused();
  await expect(address(page)).toHaveAttribute("aria-invalid", "false");
  await expect(address(page)).toHaveAccessibleDescription("Available");
  await expect(create(page)).toBeEnabled();
});

test("a taken address opens its field, to pick a free one or type another", async ({ page }) => {
  await signIn(page);
  await orgName(page).fill("Acme");
  await expect(address(page)).toHaveValue("acme");
  await expect(address(page)).toHaveAttribute("aria-invalid", "true");
  await expect(address(page)).toHaveAccessibleDescription(/\/org\/acme belongs to another organization\. Your name can stay Acme; pick a free address\.$/);
  await expect(create(page)).toBeDisabled();

  // One click takes a free one, and the others stay in reach.
  await page.getByRole("button", { name: "acme-hq", exact: true }).click();
  await expect(addressLine(page)).toHaveText(/\/org\/acme-hq$/);
  await expect(page.locator(".wc-badge")).toHaveText(["acme-hq", "acme-2", "acme-team"]);
  await expect(create(page)).toBeEnabled();

  // Another name, taken as well: the address typed instead goes into the field that just opened.
  await orgName(page).fill("Beta");
  await expect(address(page)).toHaveValue("beta");
  await expect(address(page)).toHaveAttribute("aria-invalid", "true");
  await address(page).press("End");
  await address(page).pressSequentially("-labs");
  await expect(address(page)).toHaveValue("beta-labs");
  await expect(address(page)).toBeFocused();
  await expect(address(page)).toHaveAccessibleDescription("Available");
  await expect(create(page)).toBeEnabled();
});

test("an invitation is offered with its role, and accepting it opens its project", async ({ page }) => {
  await signIn(page, {
    invitations: [{ org_slug: "globex", org_name: "Globex", role: "admin", invited_by_name: "Olive Owner", projects: ["storefront"] }],
  });

  await expect(heading(page, "Join Globex")).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toContainText("Globex");
  await expect(cards(page)).toContainText("Invited by Olive Owner · Admin");
  await expect(cards(page)).toHaveAttribute("aria-checked", "true");
  // Joining is the suggested way in: the creating fields are one press away, and so is the way back.
  await expect(orgName(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Create a new organization instead" }).click();
  await expect(orgName(page)).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Join your team instead" }).click();
  await expect(orgName(page)).toHaveCount(0);
  await expect(cards(page)).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Join Globex" }).click();
  await page.waitForURL((url) => url.pathname === "/project/storefront/traffic");
});

test("a shared email domain offers nothing: an invitation is the only way in", async ({ page }) => {
  // Verified-domain join is removed, so another organization on the same domain is invisible here
  // and its /join endpoint is gone. A new account can only name a new organization.
  await signIn(page, {
    joinable: [{ slug: "initech", name: "Initech", member_count: 4, member_initials: ["PG", "BL"], projects: ["payments", "shop-2"] }],
  });

  await expect(heading(page, "Name your organization")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByText("Initech")).toHaveCount(0);

  const res = await page.request.post("/api/v1/orgs/initech/join", { failOnStatusCode: false });
  expect(res.status(), "the join endpoint is gone").toBe(404);
});

// A card the screen is still showing can be stale: the invitation may have been accepted,
// revoked or expired elsewhere. Accepting it then answers 409 `invitation_not_pending` or 404,
// and the screen must say so and reload what is on offer.
test("an invitation accepted elsewhere says so, and the reloaded card continues into it", async ({ page }) => {
  await signIn(page, {
    invitations: [{ id: GLOBEX_INVITE, org_slug: "globex", org_name: "Globex", role: "member", projects: ["storefront"] }],
  });
  await expect(cards(page)).toContainText("Globex");

  await elsewhere(GLOBEX_INVITE, "accepted");
  await page.getByRole("button", { name: "Join Globex" }).click();
  await expect(notice(page)).toContainText("You’re already in Globex. Its invitation was accepted somewhere else.");
  await expect(notice(page)).toHaveRole("status");

  // Reloaded: the user is a member of Globex now and nothing is pending, so the picker goes and
  // the action continues into it.
  await expect(heading(page, "Welcome to Globex")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue to Globex" }).click();
  await page.waitForURL((url) => url.pathname === "/project/storefront/traffic");
});

test("a revoked invitation leaves the next one picked, not the create form", async ({ page }) => {
  await signIn(page, {
    invitations: [
      { id: GLOBEX_INVITE, org_slug: "globex", org_name: "Globex", projects: ["storefront"] },
      { id: HOOLI_INVITE, org_slug: "hooli", org_name: "Hooli", projects: ["nucleus"] },
    ],
  });
  await expect(cards(page)).toHaveCount(2);

  await elsewhere(GLOBEX_INVITE, "revoked");
  await page.getByRole("button", { name: "Join Globex" }).click();
  await expect(notice(page)).toContainText("You can’t join Globex anymore. Its invitation was withdrawn, so we refreshed the list.");
  await expect(notice(page)).toHaveRole("alert");

  // Globex is gone from the list; the invitation left is the one picked, and creating is not.
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toContainText("Hooli");
  await expect(cards(page)).toHaveAttribute("aria-checked", "true");
  await expect(orgName(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Join Hooli" })).toBeEnabled();
});

