// Onboarding against the real stack (#338), the way a new user walks it: sign up, verify with the
// code read from the dev Mailpit API, name an organization on Welcome, skip the invitations, and
// create the first project. Every address is a unique @example.com one; mail never leaves Mailpit.
//
//   APILENS_E2E_UI_URL       the dashboard (default http://localhost:3200)
//   APILENS_E2E_MAILPIT_URL  Mailpit's HTTP API (default http://localhost:8025)
import { type Page, expect, test } from "@playwright/test";
import { codeInMail } from "./mailpit";

const MAILPIT = (process.env.APILENS_E2E_MAILPIT_URL ?? "http://localhost:8025").replace(/\/$/, "");

interface MailpitSummary {
  ID: string;
  Subject: string;
  Created: string;
}

/** Messages Mailpit holds for `to`, newest first; waits until there is at least one. */
async function mailTo(to: string): Promise<MailpitSummary[]> {
  let messages: MailpitSummary[] = [];
  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAILPIT}/api/v1/search?${new URLSearchParams({ query: `to:"${to}"` })}`);
        if (!res.ok) throw new Error(`mailpit search: HTTP ${res.status}`);
        messages = ((await res.json()) as { messages?: MailpitSummary[] }).messages ?? [];
        return messages.length;
      },
      { message: `email to ${to}`, timeout: 15_000 },
    )
    .toBeGreaterThan(0);
  return [...messages].sort((a, b) => b.Created.localeCompare(a.Created));
}

const at = (page: Page, path: string | RegExp, timeout?: number) =>
  page.waitForURL((url) => (typeof path === "string" ? url.pathname === path : path.test(url.pathname)), { timeout });

test("sign-up → verify → Welcome → organization → first project", async ({ page }) => {
  test.setTimeout(90_000);
  // A unique suffix so reruns against the same stack never collide on emails or slugs.
  const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const email = `e2e-onboarding-${RUN}@example.com`;
  const org = `E2E Org ${RUN}`;

  // Sign up and verify with the emailed code.
  await page.goto("/sign-up");
  await page.getByLabel("First name").fill("E2E");
  await page.getByLabel("Last name").fill("Onboarding");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/verify\?/);
  const [codeMail] = await mailTo(email);
  await page.getByLabel("6-digit code").fill(await codeInMail(codeMail.ID));

  // A browser with passkeys is offered one, once; it can wait.
  await page.getByRole("button", { name: "Not now" }).click();
  await at(page, "/onboarding/welcome");

  // Someone with no organization to join names a new one; the address follows the name.
  await expect(page.getByRole("heading", { name: "Name your organization" })).toBeVisible();
  await expect(page.locator(".ob-steps")).toHaveCount(0);
  await page.getByLabel("Organization name").fill(org);
  await page.getByRole("button", { name: "Create organization" }).click();

  // Inviting the team is optional.
  await at(page, "/onboarding/invite");
  await page.getByRole("button", { name: "Skip for now" }).click();

  // The new organization is empty and leads to its first project.
  await at(page, /^\/org\/e2e-org-[\w-]+$/);
  await page.getByRole("link", { name: "Create your first project" }).click();
  await page.getByLabel("Project name").fill(`E2E API ${RUN}`);
  await page.getByRole("button", { name: "Create project" }).click();
  await at(page, /^\/project\/e2e-api-[\w-]+\/connect$/);

  // Onboarding is finished: Welcome offers the organization, not a second one.
  await page.goto("/onboarding/welcome");
  await expect(page.getByRole("heading", { name: `Welcome to ${org}` })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create organization" })).toHaveCount(0);
});
