// What this browser remembers of a sign-in, against the fake identity: a redirect-based sign-in
// records its method and address once it completes, never before, and the record takes no way in
// off /sign-in. SSO drives the redirect here. An address is stated once, by the account chooser.
import { type Page, expect, test } from "@playwright/test";

const signInHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Sign in to APILens" });

/** The last completed sign-in of this browser, or null. */
const record = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("apilens.last-signin") ?? "null") as unknown);

/** Goes to the fake IdP's page through Acme's SSO. */
async function toIdp(page: Page) {
  await page.getByLabel("Work email").fill("ada@acme.example.com");
  await page.getByRole("button", { name: "Continue with SSO", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Fake IdP sign-in" })).toBeVisible();
}

test("signing in with SSO is recorded, and /sign-in still offers every way in; a fresh browser has no record", async ({ page, browser }) => {
  await page.goto("/sign-in");
  await expect(signInHeading(page)).toBeVisible();
  expect(await record(page)).toBeNull();

  await toIdp(page);
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === "/organizations");
  await expect.poll(() => record(page)).toEqual({ method: "sso", email: "you@example.com" });

  // Signed out again (the browser keeps its own storage, as after a real sign-out).
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await expect(signInHeading(page)).toBeVisible();
  await expect(page.getByLabel("Work email")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible();
  expect(await record(page)).toEqual({ method: "sso", email: "you@example.com" });

  const fresh = await browser.newContext();
  const other = await fresh.newPage();
  await other.goto("/sign-in");
  await expect(signInHeading(other)).toBeVisible();
  expect(await record(other)).toBeNull();
  await fresh.close();
});

test("a sign-in that never completes records nothing", async ({ page }) => {
  await page.goto("/sign-in");
  await toIdp(page);
  await page.getByRole("link", { name: "Cancel" }).click();
  await page.waitForURL((url) => url.pathname === "/sign-in" && url.searchParams.get("error") === "oauth_denied");
  await page.goto("/sign-in");
  await expect(signInHeading(page)).toBeVisible();
  // Landing here drops the mark the click left, and nothing comes of it.
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("apilens.signin-pending"))).toBeNull();
  expect(await record(page)).toBeNull();
});

test("the address is stated once, by the account chooser", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("apilens.last-signin", JSON.stringify({ method: "email", email: "ada@acme.dev" }));
    localStorage.setItem("apilens.remembered-account", JSON.stringify({ email: "ada@acme.dev", at: Date.now(), method: "email" }));
  });
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Good to see you" })).toBeVisible();
  await expect(page.getByTestId("remembered-account")).toHaveText(/ada@acme\.dev\s*Last used today/);
  await expect(page.getByText("ada@acme.dev")).toHaveCount(1);
});
