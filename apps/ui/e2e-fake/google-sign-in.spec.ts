// "Continue with Google" against the fake identity, which reports Google as configured. The button is
// a navigation to identity's start URL; the Google round trip itself is covered by identity's tests.
import { expect, test } from "@playwright/test";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";
const START = `${IDENTITY}/api/v1/auth/google/start`;

test("sign-in and sign-up offer Continue with Google below the email, keeping where you were going", async ({ page }) => {
  const actions = page.locator(".sx-actions > *");
  await page.goto("/sign-in?next=%2Finvite%2Finv_globex");
  const google = page.getByRole("link", { name: "Continue with Google" });
  await expect(google).toHaveAttribute("href", `${START}?remember=true&next=%2Finvite%2Finv_globex`);
  await expect(actions).toHaveText(["Continue", "or", "Sign in with a passkey", "Continue with Google", "New to APILens? Create an account"]);

  await page.goto("/sign-up");
  await expect(google).toHaveAttribute("href", `${START}?remember=true`);
  await expect(actions).toHaveText(["Create account", "or", "Continue with Google", "Already have an account? Sign in"]);
});

test("a cancelled Google sign-in says so on the sign-in page", async ({ page }) => {
  await page.goto("/sign-in?error=oauth_denied");
  await expect(page.getByText("Google sign-in was cancelled. Try again, or use another way to sign in.")).toBeVisible();
});
