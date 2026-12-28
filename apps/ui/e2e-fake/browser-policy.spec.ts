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
  "/project/shop/endpoints/GET/%2Forders%2F%7Bid%7D",
  "/project/shop/connect",
  "/project/shop/access",
  "/project/shop/access/activity",
  "/project/shop/no-such-view",
  ...["", "/environments", "/sdk", "/capture", "/privacy", "/retention", "/ingest", "/usage", "/integrations", "/danger"].map((s) => `/project/shop/settings${s}`),
  ...["", "/security", "/sessions", "/preferences", "/danger"].map((s) => `/settings${s}`),
  "/onboarding/welcome",
  "/onboarding/name",
  "/onboarding/invite",
  "/passkey-offer",
  "/two-factor-required",
];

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
  const blocked = blockedOn(page);
  await signIn(page, "/organizations");
  for (const path of SIGNED_IN) await open(page, path);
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
  await page.getByRole("button", { name: "Turn on" }).click();
  const dialog = page.getByRole("dialog");
  const secret = (await dialog.getByTestId("tf-secret").textContent())?.replace(/\s/g, "") ?? "";
  await dialog.getByLabel("6-digit code").fill(generateSync({ secret }));
  await dialog.getByRole("button", { name: "Print" }).click();
  await expect(page.locator("iframe[aria-hidden='true']")).toHaveCount(0);
  expect(blocked).toEqual([]);
});

test("a script without the page's nonce is blocked, and these tests see it", async ({ page }) => {
  const blocked = blockedOn(page);
  await page.goto("/sign-in");
  const ran = await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.ran = true";
    document.body.append(script);
    return (window as { ran?: boolean }).ran === true;
  });
  expect(ran).toBe(false);
  await expect.poll(() => blocked.length).toBe(1);
});
