// "Continue with SSO" (#323) end to end against a fake identity and a fake OIDC identity provider
// (e2e-fake/fake-identity.ts). acme.example.com enforces SSO, beta.example.com offers it without
// enforcing, other domains have none. Only @example.com addresses; nothing sends mail.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const SESSION_COOKIE = "apilens_session";

const ssoButton = (page: Page) => page.getByRole("button", { name: "Continue with SSO", exact: true });
const continueButton = (page: Page) => page.getByRole("button", { name: "Continue", exact: true });
const codeInstead = (page: Page) => page.getByRole("button", { name: "Email me a code instead", exact: true });

/** Presses "Continue with SSO" and answers the start URL it opens, once the IdP's page shows. */
async function startSSO(page: Page, org: string): Promise<URL> {
  const start = page.waitForRequest((req) => new URL(req.url()).pathname === `/api/v1/auth/sso/${org}/start`);
  await ssoButton(page).click();
  const url = new URL((await start).url());
  await expect(page.getByRole("heading", { name: "Fake IdP sign-in" })).toBeVisible();
  return url;
}

/** Counts the browser's calls to the email-code Route Handler. */
function countEmailStarts(page: Page) {
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/auth/email/start") calls.push(req.url());
  });
  return calls;
}

async function sessionCookie(page: Page) {
  return (await page.context().cookies()).find((c) => c.name === SESSION_COOKIE);
}

test("sign-in: an enforced domain replaces the email code with the org's SSO and signs in", async ({ page }) => {
  const emailStarts = countEmailStarts(page);
  await page.goto("/sign-in?next=%2Fproject%2Facme%2Frequests");
  await expect(continueButton(page)).toBeVisible();
  await page.getByLabel("Work email").fill("ada@acme.example.com");

  await expect(ssoButton(page)).toBeVisible();
  await expect(ssoButton(page)).toHaveClass(/ah-btn--primary/);
  await expect(page.locator("#si-sso")).toHaveText("Acme signs in with single sign-on. Next takes you there.");
  // The only way in: the org refuses an emailed code, a passkey and Google.
  await expect(continueButton(page)).toHaveCount(0);
  await expect(codeInstead(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);

  const start = await startSSO(page, "acme");
  expect(start.origin).toBe(IDENTITY);
  expect(Object.fromEntries(start.searchParams)).toEqual({
    next: "/project/acme/requests",
    remember: "true",
    login_hint: "ada@acme.example.com",
  });
  await expect(page.locator("#login-hint")).toHaveText("ada@acme.example.com");
  await page.getByRole("link", { name: "Sign in" }).click();

  await page.waitForURL((url) => url.pathname === "/project/acme/requests");
  expect((await sessionCookie(page))?.httpOnly).toBe(true);
  expect(emailStarts).toHaveLength(0);
});

test("sign-in: Enter on an enforced domain goes to the IdP, never sending a code", async ({ page }) => {
  const emailStarts = countEmailStarts(page);
  await page.goto("/sign-in");
  const field = page.getByLabel("Work email");
  await field.fill("ada@acme.example.com");
  await field.press("Enter");
  await expect(page.getByRole("heading", { name: "Fake IdP sign-in" })).toBeVisible();
  expect(emailStarts).toHaveLength(0);
});

test("sign-in: SSO that is not enforced leads, with an emailed code one press away", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Work email").fill("ada@beta.example.com");
  await expect(ssoButton(page)).toBeVisible();
  await expect(ssoButton(page)).toHaveClass(/ah-btn--primary/);
  await expect(page.locator("#si-sso")).toHaveText("Beta signs in with single sign-on. Next takes you there.");
  await expect(codeInstead(page)).toBeVisible();

  // A domain without SSO takes both away again.
  await page.getByLabel("Work email").fill("ada@example.com");
  await expect(ssoButton(page)).toHaveCount(0);
  await expect(codeInstead(page)).toHaveCount(0);
  await expect(continueButton(page)).toBeVisible();
  await expect(continueButton(page)).toHaveClass(/ah-btn--primary/);

  // Not enforced: asking for the code sends it.
  await page.getByLabel("Work email").fill("ada@beta.example.com");
  await codeInstead(page).click();
  await page.waitForURL((url) => url.pathname === "/verify" && url.searchParams.get("email") === "ada@beta.example.com");
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
});

test("sign-in: a failed lookup still never sends a code; sso_required shows the banner and the SSO", async ({ page }) => {
  await page.route("**/api/auth/sso/lookup", (route) => route.abort());
  await page.goto("/sign-in?next=%2Fproject%2Facme%2Fendpoints");
  await page.getByLabel("Work email").fill("ada@acme.example.com");
  await continueButton(page).click();

  await expect(page.getByRole("status").filter({ hasText: "Your organization requires single sign-on." })).toBeVisible();
  await expect(ssoButton(page)).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in/);

  const start = await startSSO(page, "acme");
  expect(start.origin).toBe(IDENTITY);
  expect(start.searchParams.get("next")).toBe("/project/acme/endpoints");
  expect(start.searchParams.get("login_hint")).toBe("ada@acme.example.com");
});

test("sign-in: an SSO sign-in takes the long session", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Work email").fill("ada@acme.example.com");
  await expect(ssoButton(page)).toBeVisible();
  // The box that asked for a short session is gone: nothing requests one.
  await expect(page.getByRole("checkbox", { name: /Keep me signed in/ })).toHaveCount(0);
  expect((await startSSO(page, "acme")).searchParams.get("remember")).toBe("true");

  await page.getByRole("link", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === "/organizations");
  const cookie = (await page.context().cookies()).find((c) => c.name === SESSION_COOKIE);
  const left = (cookie?.expires ?? 0) - Date.now() / 1000;
  expect(left).toBeGreaterThan(24 * 3600);
});

test("sign-in: ?error=sso_required shows the banner", async ({ page }) => {
  await page.goto("/sign-in?error=sso_required");
  await expect(page.getByRole("status")).toContainText("Your organization requires single sign-on.");
});

test("sign-up: an enforced domain replaces Create account with the org's SSO and sends no code", async ({ page }) => {
  const emailStarts = countEmailStarts(page);
  await page.goto("/sign-up");
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Work email").fill("ada@acme.example.com");
  await expect(ssoButton(page)).toBeVisible();
  await expect(ssoButton(page)).toHaveClass(/ah-btn--primary/);
  await expect(page.getByRole("button", { name: "Create account", exact: true })).toHaveCount(0);
  await expect(codeInstead(page)).toHaveCount(0);
  await expect(page.getByText("Acme signs in with single sign-on.")).toBeVisible();

  await startSSO(page, "acme");
  await page.getByRole("link", { name: "Sign in" }).click();
  // An SSO user is already a member: they land in the app, not in onboarding.
  await page.waitForURL((url) => url.pathname === "/organizations");
  expect(await sessionCookie(page)).toBeTruthy();
  expect(emailStarts).toHaveLength(0);
});

test("sign-up: SSO that is not enforced leads, with an emailed code one press away", async ({ page }) => {
  await page.goto("/sign-up");
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Work email").fill("ada@beta.example.com");
  await expect(ssoButton(page)).toBeVisible();
  await expect(ssoButton(page)).toHaveClass(/ah-btn--primary/);

  await codeInstead(page).click();
  await page.waitForURL((url) => url.pathname === "/verify" && url.searchParams.get("email") === "ada@beta.example.com" && url.searchParams.get("flow") === "signup");
});

test("cancelling at the IdP lands on /sign-in with the error, signed out", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Work email").fill("ada@acme.example.com");
  await startSSO(page, "acme");
  await page.getByRole("link", { name: "Cancel" }).click();
  await page.waitForURL((url) => url.pathname === "/sign-in" && url.searchParams.get("error") === "oauth_denied");
  expect(await sessionCookie(page)).toBeUndefined();
});
