// Project settings → Privacy (#599) against the fake identity (e2e-fake/fake-identity.ts), which
// serves shop's deny list (`GET|PUT /projects/shop/privacy-policy`, 403 on PUT without
// `project.update`). No email is sent by any test here.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const PRIVACY = "/project/shop/settings/privacy";
const EDITOR = ["project.read", "project.update"];

async function signIn(page: Page, capabilities: string[] = EDITOR) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: PRIVACY, capabilities }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === PRIVACY);
}

const form = (page: Page) => page.locator("form").filter({ has: page.getByRole("heading", { name: "Masked fields" }) });
const list = (page: Page, name: string) => form(page).getByRole("list", { name: `${name}: masked patterns` });
const row = (page: Page, name: string) => form(page).locator(".st-row").filter({ has: page.getByRole("list", { name: `${name}: masked patterns` }) });
const save = (page: Page) => form(page).getByRole("button", { name: "Save" });

test.beforeEach(async () => {
  await fetch(`${IDENTITY}/__fake/privacy`, { method: "POST" });
});

test("an editor adds patterns, removes one and saves", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("header.ph").getByRole("heading", { level: 1, name: "Security & Privacy" })).toBeVisible();
  // Built-ins are locked chips: listed, marked, and nothing to remove them with.
  const token = list(page, "Headers").getByRole("listitem").filter({ hasText: "x-csrf-token" });
  await expect(token.getByLabel("Built in")).toBeVisible();
  await expect(token.getByRole("button")).toHaveCount(0);
  await expect(list(page, "Body fields")).toContainText("card.?number");
  // Nothing changed yet: no save bar.
  await expect(save(page)).toHaveCount(0);

  // A pattern the edge would refuse is stopped as it is added.
  const params = list(page, "Query parameters");
  await params.getByRole("button", { name: "Add a query parameters pattern" }).click();
  const field = params.getByRole("textbox", { name: "New query parameters pattern" });
  await expect(field).toBeFocused();
  await field.fill("(session");
  await field.press("Enter");
  await expect(row(page, "Query parameters").getByRole("alert")).toHaveText("This isn’t a valid regular expression. Check for unbalanced brackets or parentheses.");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.fill("token(?=x)");
  await field.press("Enter");
  await expect(row(page, "Query parameters").getByRole("alert")).toContainText("Lookarounds aren’t supported.");
  await expect(save(page)).toHaveCount(0);

  // Valid ones become chips; the field stays open for the next until Escape.
  await field.fill("^session_id$");
  await field.press("Enter");
  await field.fill("^draft$");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await field.press("Escape");
  await params.getByRole("button", { name: "Remove ^draft$" }).click();
  await expect(params).not.toContainText("^draft$");
  await expect(params).toContainText("^session_id$");
  await save(page).click();
  await expect(form(page).getByRole("status")).toHaveText("Saved. The ingest edge applies it within 60 s.");

  await page.reload();
  await expect(params.getByRole("listitem").filter({ hasText: "^session_id$" }).getByRole("button", { name: "Remove ^session_id$" })).toBeVisible();
});

test("a viewer sees the lists read-only", async ({ page }) => {
  await signIn(page, ["project.read"]);
  await expect(page.getByText("You can see this policy. Only project admins and editors can change it.")).toBeVisible();
  await expect(list(page, "Headers")).toContainText("x-csrf-token");
  await expect(form(page).getByRole("button")).toHaveCount(0);
  await expect(form(page).getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Masking in the SDK/ })).toHaveAttribute("href", /\/sdk-reference\/masking$/);
});

// Visual check (light/dark at 1440 and 390): `PRIVACY_SHOTS=<dir> pnpm test:e2e:fake privacy`.
test("screenshots", async ({ page }) => {
  const dir = process.env.PRIVACY_SHOTS;
  test.skip(!dir, "set PRIVACY_SHOTS to a directory to capture screenshots");
  await signIn(page);
  await list(page, "Headers").getByRole("button", { name: /^Add/ }).click();
  await list(page, "Headers").getByRole("textbox").fill("^x-tenant-");
  await list(page, "Headers").getByRole("textbox").press("Enter");
  await list(page, "Body fields").getByRole("button", { name: /^Add/ }).click();
  await list(page, "Body fields").getByRole("textbox").fill("^(email|phone");
  await list(page, "Body fields").getByRole("textbox").press("Enter");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme as "light" | "dark" });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      await page.screenshot({ path: `${dir}/privacy-${theme}-${width}.png`, fullPage: true });
    }
  }
});
