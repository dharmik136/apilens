// Opens every page of the dashboard and fails on anything its Content-Security-Policy blocks
// (src/lib/security-headers.ts). A page that needs something new from the browser fails here
// first; add its address to the lists below when you add a page.
import { type Page, expect, test } from "@playwright/test";
import { generateSync } from "otplib";

const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";

const SIGNED_OUT = [
  "/sign-in",
  "/sign-up",
  "/sign-in-sso",
  "/verify?email=you%40example.com",
  "/invite/inv_globex",
  "/invite/inv_expired",
  "/unsubscribe/nope",
  "/auth/recovery",
  "/auth/recovery/status?token=nope",
  "/auth/recovery/cancel?token=nope",
  "/auth/recovery/done",
  "/no-such-page.html",
];

const SIGNED_IN = [
  "/organizations",
  "/organizations/new",
  "/org/acme",
  "/org/acme/team",
  "/org/acme/general",
  "/org/acme/sso",
  "/org/acme/audit",
  "/org/acme/projects/new",
  "/project/shop/traffic",
  "/project/shop/explore",
  "/project/shop/incidents?view=all",
  "/project/shop/incidents/1",
  "/project/shop/incidents/rules",
  "/project/shop/incidents/rules/new",
  "/project/shop/connect",
  "/project/shop/access",
  "/project/shop/access/keys",
  "/project/shop/access/activity",
  ...["", "/apps", "/environments", "/sdk", "/stats", "/capture", "/privacy", "/retention", "/ingest", "/usage", "/integrations", "/alerts", "/detectors", "/health-checks", "/danger"].map((s) => `/project/shop/settings${s}`),
  ...["", "/security", "/sessions", "/preferences", "/danger"].map((s) => `/settings${s}`),
  "/onboarding/welcome",
  "/onboarding/name",
  "/onboarding/invite",
  "/passkey-offer",
  "/two-factor-required",
];

const NOT_FOUND = "/project/shop/no-such-view";

/** Collects what the browser says it blocked: scripts, styles, images, requests, in frames too. */
function blockedOn(page: Page): string[] {
  const blocked: string[] = [];
  page.on("console", (m) => {
    if (m.text().includes("Content Security Policy")) blocked.push(`${new URL(page.url()).pathname}: ${m.text()}`);
  });
  return blocked;
}

async function open(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBeLessThan(500);
  await page.waitForLoadState("networkidle");
}

async function post(path: string, body: unknown) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(204);
}

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

test("no signed-out page needs more than the policy allows", async ({ page }) => {
  test.setTimeout(120_000);
  const blocked = blockedOn(page);
  for (const path of SIGNED_OUT) await open(page, path);
  expect(blocked).toEqual([]);
});

test("no signed-in page needs more than the policy allows", async ({ page }) => {
  test.setTimeout(300_000);
  // One open incident, and the settings sections that are off until an install has them.
  await post("/__fake/alerts", { reset: true });
  await post("/__fake/sections", { incidents: true, notification_channels: true, detectors: true });
  await post("/__fake/alerts", { rule: { name: "Checkout 5xx", metric: "server_errors" } });
  await post("/__fake/alerts", { trigger: { rule: "Checkout 5xx", value: 12, minutes_ago: 30 } });
  try {
    const blocked = blockedOn(page);
    const missing = page.getByRole("heading", { name: "That page doesn’t exist." });
    await signIn(page, "/organizations");
    for (const path of SIGNED_IN) {
      await open(page, path);
      await expect(missing, path).toHaveCount(0);
    }
    await page.goto("/project/shop/incidents/rules");
    const rule = page.locator('a[href^="/project/shop/incidents/rules/"]:not([href$="/new"])').first();
    await open(page, (await rule.getAttribute("href")) ?? "");
    await expect(missing).toHaveCount(0);
    await open(page, NOT_FOUND);
    await expect(missing).toBeVisible();
    expect(blocked).toEqual([]);
  } finally {
    await post("/__fake/sections", {});
    await post("/__fake/alerts", { reset: true });
  }
});

// Chrome applies `form-action` to every redirect after a form is sent, so a sign-in that left the
// dashboard that way would stop at the identity provider.
test("signing in with SSO and with Google leaves the dashboard and comes back", async ({ page }) => {
  const blocked = blockedOn(page);
  // Google first: once someone has signed in here, the page offers their account instead.
  await page.route("**/api/v1/auth/google/start*", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Google</h1>" }));
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await expect(page.getByRole("heading", { name: "Google", exact: true })).toBeVisible();

  await page.goto("/sign-in");
  await page.getByLabel("Work email").fill("ada@acme.example.com");
  await page.getByLabel("Work email").press("Enter");
  await expect(page.getByRole("heading", { name: "Fake IdP sign-in" })).toBeVisible();
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.port !== new URL(IDENTITY).port && !url.pathname.startsWith("/auth/"));
  expect((await page.context().cookies()).some((c) => c.name === "apilens_session")).toBe(true);

  await page.context().clearCookies();
  await page.goto("/sign-in-sso");
  await page.getByRole("textbox").fill("ada@acme.example.com");
  await page.getByRole("textbox").press("Enter");
  await expect(page.getByRole("heading", { name: "Fake IdP sign-in" })).toBeVisible();
  expect(blocked).toEqual([]);
});

test("the theme switch works after the page has refreshed, and backup codes print", async ({ page }) => {
  const blocked = blockedOn(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await signIn(page, "/settings");
  // Saving refreshes the page in place, which brings the nonce of another request.
  await page.getByLabel("Full name").fill("Grace Hopper");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Name saved.")).toBeVisible();
  await page.getByRole("button", { name: /^Account menu, Grace Hopper/ }).click();
  await page.getByRole("menuitemradio", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await page.goto("/settings/security");
  await page.getByRole("button", { name: "Set up" }).click();
  const dialog = page.getByRole("dialog");
  const secret = (await dialog.getByTestId("tf-secret").textContent())?.replace(/\s/g, "") ?? "";
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByLabel("6-digit code").fill(generateSync({ secret }));
  await dialog.getByRole("button", { name: "Print" }).click();
  await expect(page.locator("iframe[aria-hidden='true']")).toHaveCount(0);
  expect(blocked).toEqual([]);
});

test("a script without the page's nonce is blocked, and these tests see it", async ({ page }) => {
  const blocked = blockedOn(page);
  await page.goto("/sign-in");
  const ran = await page.evaluate(() => {
    // What markup built from someone else's text would carry. A script element made by the
    // page's own code is allowed ('strict-dynamic'), so that would not show anything.
    document.body.insertAdjacentHTML("beforeend", `<button onclick="window.ran = true"></button>`);
    (document.body.lastElementChild as HTMLButtonElement).click();
    return (window as { ran?: boolean }).ran === true;
  });
  expect(ran).toBe(false);
  await expect.poll(() => blocked.length).toBeGreaterThan(0);
});
