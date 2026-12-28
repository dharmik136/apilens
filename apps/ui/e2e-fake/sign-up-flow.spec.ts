// Sign-up against the fake identity (e2e-fake/fake-identity.ts): the form asks for a name and a work
// email, the name travels with the emailed code, and an account that still arrives without one (a new
// address that came in through sign-in) is asked for it once, after the code. The fake's email code
// is 211226. It keeps one profile, which these tests change, so they run one after another and put it
// back.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";
const CODE = process.env.FAKE_IDENTITY_OTP || "211226";

async function fakeProfile(body: Record<string, unknown> = {}) {
  await fetch(`${IDENTITY}/__fake/profile`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** Fills the sign-up form and sends it, to the code page. */
async function signUp(page: Page, email: string) {
  await page.goto("/sign-up");
  await page.getByLabel("First name").fill("Grace");
  await page.getByLabel("Last name").fill("Hopper");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/verify" && url.searchParams.get("flow") === "signup");
}

/** The passkey offered once after a code: on without one. */
async function skipPasskeyOffer(page: Page) {
  await page.waitForURL((url) => url.pathname === "/passkey-offer");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in faster next time" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
}

/** Every page the browser opens from now on, by path. */
function visited(page: Page) {
  const paths: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) paths.push(new URL(frame.url()).pathname);
  });
  return paths;
}

test.describe.configure({ mode: "serial" });
test.afterAll(async () => {
  await fakeProfile();
});

test("signing up asks for a name and a work email, and the account has that name after the code", async ({ page }) => {
  await fakeProfile({ name: "" });
  await page.goto("/sign-up");
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
  await expect(page.getByLabel("First name")).toBeFocused();

  // The first name is required; the last name is not.
  await page.getByLabel("Work email").fill("new.person@example.com");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByLabel("First name")).toHaveAccessibleDescription("Enter your first name.");
  await expect(page.getByLabel("First name")).toBeFocused();
  await expect(page.getByLabel("Last name")).toHaveAttribute("aria-invalid", "false");
  await expect(page).toHaveURL(/\/sign-up$/);

  await signUp(page, "new.person@example.com");
  const paths = visited(page);
  await page.getByLabel("6-digit code").fill(CODE);
  await skipPasskeyOffer(page);
  await page.waitForURL((url) => url.pathname === "/onboarding/welcome");
  await expect(page.getByRole("button", { name: "Account menu, Grace Hopper" })).toBeVisible();
  // The name came with the code: nobody is asked for it again.
  expect(paths).not.toContain("/onboarding/name");
});

test("a code asked for again keeps the name typed at sign-up", async ({ page }) => {
  await fakeProfile({ name: "" });
  await page.clock.install();
  await signUp(page, "resent.person@example.com");
  await expect(page.getByText(/^Resend in 0:[0-3]\d$/)).toBeVisible();
  await page.clock.fastForward(31_000);
  await page.getByRole("button", { name: "Resend code" }).click();
  await expect(page.getByText("New code sent. Check your inbox.")).toBeVisible();

  const paths = visited(page);
  await page.getByLabel("6-digit code").fill(CODE);
  await skipPasskeyOffer(page);
  await page.waitForURL((url) => url.pathname === "/onboarding/welcome");
  await expect(page.getByRole("button", { name: "Account menu, Grace Hopper" })).toBeVisible();
  expect(paths).not.toContain("/onboarding/name");
});

test("an account without a name is asked for it once, after the code", async ({ page }) => {
  await fakeProfile({ name: "" });
  await page.goto("/sign-in");
  await expect(page.getByLabel("First name")).toHaveCount(0);
  await expect(page.getByLabel("Last name")).toHaveCount(0);
  await expect(page.getByLabel("Work email")).toBeFocused();

  await page.getByLabel("Work email").fill("new.person@example.com");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/verify" && url.searchParams.get("flow") === "signin");
  await page.getByLabel("6-digit code").fill(CODE);

  await page.waitForURL((url) => url.pathname === "/onboarding/name");
  await expect(page.getByRole("heading", { level: 1, name: "What should we call you?" })).toBeVisible();
  await expect(page.getByLabel("First name")).toHaveValue("");
  await page.getByLabel("First name").fill("Grace");
  await page.getByLabel("Last name").fill("Hopper");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/onboarding/welcome");
  await expect(page.getByRole("button", { name: "Account menu, Grace Hopper" })).toBeVisible();

  // Once: the name step now sends them on.
  await page.goto("/onboarding/name?next=%2Fonboarding%2Fwelcome");
  await expect(page).toHaveURL(/\/onboarding\/welcome$/);
});

test("an account that already has a name goes straight on after the code, and keeps it", async ({ page }) => {
  await fakeProfile({ name: "Ada Lovelace" });
  await signUp(page, "ada@example.com");
  const paths = visited(page);
  await page.getByLabel("6-digit code").fill(CODE);
  await skipPasskeyOffer(page);
  await page.waitForURL((url) => url.pathname === "/onboarding/welcome");
  await expect(page.getByRole("button", { name: "Account menu, Ada Lovelace" })).toBeVisible();
  expect(paths).not.toContain("/onboarding/name");
});
