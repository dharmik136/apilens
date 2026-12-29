// Access › API keys (#350, #801, #810) against the fake identity (e2e-fake/fake-identity.ts), which
// serves `GET|POST|DELETE /projects/shop/api-keys` (and PUT .../access) and answers 403 to a user without the
// `api_keys.create` / `api_keys.revoke` capability. No email is sent by any test here.
import { type Locator, type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const KEYS = "/project/shop/access/keys";
const MANAGE = ["project.read", "api_keys.create", "api_keys.revoke"];

async function signIn(page: Page, opts: { capabilities?: string[]; apiKeys?: Record<string, unknown>[] } = {}) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: KEYS, capabilities: opts.capabilities ?? MANAGE, api_keys: opts.apiKeys ?? [] }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === KEYS);
}

const card = (page: Page) => page.locator("main");
const rows = (page: Page) => card(page).locator("tbody tr");
/** A row's cell: the key itself, what it can do, its last use, when it expires. */
const cell = (row: Locator, name: "Key" | "Can" | "Last used" | "Expires") => row.locator("th, td").nth(["Key", "Can", "Last used", "Expires"].indexOf(name));
/** "Create key" at the top of the page; an empty list repeats it. */
const createKey = (page: Page) => card(page).getByRole("button", { name: "Create key" }).first();
const status = (page: Page) => card(page).locator(".st-status");
/** The "…" button of a row. */
const actions = (row: Locator) => row.getByRole("button", { name: /^Actions for/ });
const dialog = (page: Page) => page.getByRole("dialog");
/** The two lists: Active (every key that still works) and Revoked (revoked or expired), with their counts. */
const lists = (page: Page) => card(page).getByRole("radiogroup", { name: "Which keys" }).getByRole("radio");

const HOUR = 3_600_000;
const iso = (offsetHours: number) => new Date(Date.now() + offsetHours * HOUR).toISOString();
/** `14 Nov`, as a key's label names the end of a rotation. */
const dayMonth = (at: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(Date.parse(at));

const SEEDED = [
  {
    name: "Production backend",
    prefix: "apl_live_Q2x9aZ1",
    scopes: ["ingest"],
    created_at: "2026-10-01T10:00:00Z",
    last_used_at: "2026-10-02T10:00:00Z",
    expires_at: "2099-01-01T00:00:00Z",
  },
  { name: "Analytics script", prefix: "apl_live_r8Lm0Pq", scopes: ["ingest", "read"], created_at: "2026-09-01T10:00:00Z" },
  { name: "Old staging", prefix: "apl_live_k3Vn7Ws", scopes: ["read"], created_at: "2026-08-01T10:00:00Z", revoked_at: "2026-08-15T10:00:00Z" },
  { name: "Trial", prefix: "apl_live_t1Xb4Yc", scopes: ["ingest"], created_at: "2026-07-01T10:00:00Z", expires_at: "2026-07-31T00:00:00Z" },
];

/** One key in every state, newest first: active, rotating (in its overlap), expiring, expired, revoked. */
function stateKeys() {
  const ada = { id: "a1a1a1a1-0000-4000-8000-000000000001", name: "Ada Admin" };
  const successor = "9c0d1e2f-3a4b-4c5d-8e7f-8a9b0c1d2e3f";
  return [
    { id: successor, name: "Production backend", prefix: "apl_live_Hk27sQe", scopes: ["ingest"], created_at: iso(-26), created_by: ada, last_used_at: iso(-0.1), last_used_sdk: "apilenss/0.5.0", environments: ["production"] },
    { name: "Production backend", prefix: "apl_live_Q2x9aZ1", scopes: ["ingest"], created_at: "2026-09-01T10:00:00Z", last_used_at: iso(-3.2), last_used_sdk: "apilenss/0.4.2", expires_at: iso(22), rotated_to: successor, environments: ["production"] },
    { name: "Staging worker", prefix: "apl_live_r8Lm0Pq", scopes: ["ingest", "read"], can_create_apps: false, created_at: "2026-08-20T10:00:00Z", expires_at: iso(24 * 5 + 6), created_by: { id: "b2", name: "Priya Patel" } },
    { name: "Trial", prefix: "apl_live_t1Xb4Yc", scopes: ["ingest"], created_at: "2026-07-01T10:00:00Z", expires_at: "2026-07-31T00:00:00Z" },
    { name: "Old analytics export", prefix: "apl_live_k3Vn7Ws", scopes: ["read"], created_at: "2026-06-01T10:00:00Z", revoked_at: "2026-08-15T10:00:00Z" },
  ];
}

test("lists keys with what they can do, last use, expiry and state; revoked and expired keys are a list of their own", async ({ page }) => {
  const seeded = stateKeys();
  await signIn(page, { apiKeys: seeded });
  await expect(card(page).getByRole("columnheader")).toHaveText(["Key", "Can", "Last used", "Expires", "Actions"]);

  await expect(lists(page)).toHaveText(["Active · 3", "Revoked · 2"]);
  await expect(lists(page).first()).toBeChecked();
  await expect(rows(page)).toHaveCount(3);
  const [fresh, old, expiring] = [0, 1, 2].map((i) => rows(page).nth(i));
  await expect(cell(fresh, "Key").locator(".ak-name")).toHaveText("Production backend");
  await expect(cell(fresh, "Key").locator("code")).toHaveText("apl_live_Hk27sQe…");
  await expect(cell(fresh, "Can").locator(".ah-badge")).toHaveText(["Ingest", "Create apps"]);
  await expect(cell(fresh, "Can")).toContainText("All apps · Only production");
  await expect(cell(fresh, "Expires")).toHaveText("Never");
  // Last use: relative time; the exact time, the SDK and its version on hover.
  await expect(cell(fresh, "Last used")).toHaveText("6 minutes ago");
  await expect(cell(fresh, "Last used").locator("time")).toHaveAttribute("title", / UTC · apilenss 0\.5\.0$/);

  await expect(cell(old, "Key").locator(".ah-badge")).toHaveText(`Rotating until ${dayMonth(seeded[1].expires_at as string)}`);
  await expect(cell(old, "Last used")).toHaveText("3 hours ago");
  await expect(cell(old, "Last used").locator("time")).toHaveAttribute("title", / · apilenss 0\.4\.2$/);
  await expect(cell(old, "Expires")).toHaveText(/^in 2[12] hours$/);
  // Not limited to apps or environments: nothing under the labels.
  await expect(cell(expiring, "Can")).toHaveText("IngestRead");
  await expect(cell(expiring, "Last used")).toHaveText("Never");
  await expect(cell(expiring, "Key").locator(".ah-badge")).toHaveText("Expires in 5 days");
  await expect(cell(expiring, "Expires")).toHaveText("in 5 days");

  await lists(page).nth(1).click();
  await page.waitForURL((url) => url.searchParams.get("inactive") === "1");
  await expect(lists(page).nth(1)).toBeChecked();
  await expect(rows(page)).toHaveCount(2);
  await expect(card(page).getByRole("columnheader").nth(3)).toHaveText("Stopped");
  await expect(cell(rows(page).nth(0), "Expires")).toHaveText("Expired Jul 31, 2026");
  await actions(rows(page).nth(0)).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Revoke"]);
  await page.keyboard.press("Escape");
  // A revoked key cannot be revoked again.
  await expect(cell(rows(page).nth(1), "Key")).toContainText("apl_live_k3Vn7Ws…");
  await expect(cell(rows(page).nth(1), "Can")).toHaveText("Read");
  await expect(cell(rows(page).nth(1), "Expires")).toHaveText("Revoked Aug 15, 2026");
  await expect(rows(page).nth(1).getByRole("button")).toHaveCount(0);

  // The list is in the URL; links saved with the old State filter still open the right one.
  await page.reload();
  await expect(lists(page).nth(1)).toBeChecked();
  await expect(rows(page)).toHaveCount(2);
  await page.goto(`${KEYS}?state=revoked`);
  await expect(rows(page)).toHaveCount(2);
  await lists(page).first().click();
  await page.waitForURL((url) => !url.searchParams.has("state") && !url.searchParams.has("inactive"));
  await expect(rows(page)).toHaveCount(3);
});

test("creates a key and shows it once with copy", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);

  // The empty state points to SDK setup.
  await expect(card(page).getByText("No keys yet")).toBeVisible();
  await expect(card(page).getByRole("link", { name: "Set up the SDK" })).toHaveAttribute("href", "/project/shop/settings/sdk");
  await createKey(page).click();
  await expect(dialog(page).getByRole("heading", { name: "Create a key" })).toBeVisible();
  const name = dialog(page).getByRole("textbox", { name: /Name/ });
  await expect(name).toBeFocused();

  // Checked in the browser before anything is sent.
  await dialog(page).getByRole("button", { name: "Create key" }).click();
  await expect(dialog(page).getByText("Enter a name.")).toBeVisible();
  await name.fill("Production backend");
  await dialog(page).getByRole("checkbox", { name: /Ingest/ }).uncheck();
  await dialog(page).getByRole("button", { name: "Create key" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Choose what the key may do.");
  await dialog(page).getByRole("checkbox", { name: /Ingest/ }).check();
  await dialog(page).getByRole("checkbox", { name: /Read/ }).check();
  await dialog(page).getByRole("combobox", { name: /Expires/ }).selectOption("90");
  await dialog(page).getByRole("button", { name: "Create key" }).click();

  // The one-time reveal: Escape does not dismiss it; Copy puts the full key on the clipboard.
  await expect(dialog(page).getByRole("heading", { name: "Copy your new key" })).toBeVisible();
  const raw = await dialog(page).getByRole("textbox", { name: /^Production backend/ }).inputValue();
  expect(raw).toMatch(/^apl_live_[A-Za-z0-9_-]{20,}$/);
  await expect(dialog(page)).toContainText("Ingest, Read · Can create apps · expires");
  // The environment to copy has this install's ingest URL (APILENS_PUBLIC_INGEST_URL in
  // playwright.fake.config.ts), names the app with a placeholder and says the app appears on its own.
  await expect(dialog(page).locator("pre.ak-snippet")).toContainText("export APILENS_BASE_URL=http://localhost:8080/v1");
  await expect(dialog(page).locator("pre.ak-snippet")).toHaveText(new RegExp("APILENS_APP_ID=your-service-name$"));
  await expect(dialog(page)).toContainText("The app appears in Apps automatically when its first data arrives");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Copy API key" }).click();
  await expect(dialog(page).getByRole("status")).toHaveText("Copied to the clipboard.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(raw);
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(dialog(page)).toHaveCount(0);

  // Listed by prefix only, and never shown again: not on the page, in the DOM or after a reload.
  await expect(status(page)).toHaveText("Created Production backend.");
  await expect(rows(page)).toHaveCount(1);
  await expect(cell(rows(page).first(), "Key").locator("code")).toHaveText(`${raw.slice(0, 16)}…`);
  await expect(cell(rows(page).first(), "Can")).toHaveText("IngestCreate appsRead");
  await expect(lists(page).first()).toHaveText("Active · 1");
  await expect(page.getByText(raw)).toHaveCount(0);
  expect(await page.content()).not.toContain(raw);
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Production backend");
  expect(await page.content()).not.toContain(raw);
});

test("cancelling the dialog creates nothing", async ({ page }) => {
  await signIn(page, { apiKeys: SEEDED.slice(0, 1) });
  await createKey(page).click();
  await dialog(page).getByRole("textbox", { name: /Name/ }).fill("Throwaway");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await createKey(page).click();
  await expect(dialog(page).getByRole("textbox", { name: /Name/ })).toHaveValue("");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(rows(page)).toHaveCount(1);
});

test("revokes a key after typing its name in the shared dialog", async ({ page }) => {
  await signIn(page, { apiKeys: SEEDED.slice(0, 2) });

  const opener = actions(rows(page).nth(1));
  const revoke = page.getByRole("menuitem", { name: "Revoke" });
  await opener.click();
  await revoke.click();
  const confirm = page.getByRole("dialog", { name: "Revoke Analytics script?" });
  await expect(confirm).toContainText("apl_live_r8Lm0Pq…");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  // Escape cancels and focus goes back to the button that opened it.
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(opener).toBeFocused();

  await opener.click();
  await revoke.click();
  const typed = confirm.getByRole("textbox", { name: /To confirm, type/ });
  const action = confirm.getByRole("button", { name: "Revoke key" });
  await expect(action).toBeDisabled();
  await typed.fill("analytics script");
  await expect(action).toBeDisabled();
  await typed.fill("Analytics script");
  await action.click();
  await expect(confirm).toHaveCount(0);
  await expect(status(page)).toHaveText("Revoked Analytics script. Requests using it are rejected from now on.");
  // It moves to the Revoked list.
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Production backend");
  await expect(lists(page)).toHaveText(["Active · 1", "Revoked · 1"]);
  await page.reload();
  await lists(page).nth(1).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Analytics script");
  await expect(cell(rows(page).first(), "Expires")).toHaveText(/^Revoked /);
  await expect(rows(page).first().getByRole("button")).toHaveCount(0);
});

test("without api_keys.create/revoke the list is read-only and says why", async ({ page }) => {
  await signIn(page, { capabilities: ["project.read"], apiKeys: SEEDED.slice(0, 1) });
  await expect(rows(page)).toHaveCount(1);
  await expect(card(page).getByRole("button", { name: "Create key" })).toHaveCount(0);
  await expect(rows(page).first().getByRole("button")).toHaveCount(0);
  await expect(card(page)).toContainText("You can see this project’s keys but not change them.");
});

test("limits a key to apps, which turns off creating apps, and back", async ({ page }) => {
  await signIn(page, { apiKeys: SEEDED.slice(0, 1) });
  await actions(rows(page).first()).click();
  await page.getByRole("menuitem", { name: "Limit to apps" }).click();
  const create = dialog(page).getByRole("checkbox", { name: /Can create apps/ });
  await expect(create).toBeChecked();
  await dialog(page).getByRole("radio", { name: /Limit to apps/ }).check();
  await expect(create).toBeDisabled();
  await expect(dialog(page)).toContainText("Keys limited to apps never create apps");
  await dialog(page).getByRole("button", { name: "Save access" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Choose at least one app, or allow all apps.");
  await dialog(page).getByRole("checkbox", { name: /Shop/ }).check();
  await dialog(page).getByRole("button", { name: "Save access" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(cell(rows(page).first(), "Can")).toHaveText("IngestOnly Shop · All environments");

  await actions(rows(page).first()).click();
  await page.getByRole("menuitem", { name: "Limit to apps" }).click();
  await dialog(page).getByRole("radio", { name: /All apps/ }).check();
  await expect(create).toBeEnabled();
  await dialog(page).getByRole("button", { name: "Save access" }).click();
  await expect(cell(rows(page).first(), "Can")).toHaveText("IngestCreate apps");
});

// Rotation (#811): each overlap, then the new key is revealed once and never again.
for (const overlap of [
  { label: "Stop now", hint: /The old key stops working as soon as you rotate\.$/ },
  { label: "24 hours", hint: /The old key keeps working until .+ UTC\.$/ },
  { label: "7 days", hint: /The old key keeps working until .+ UTC\.$/ },
]) {
  test(`rotates a key with "${overlap.label}"; the new key is shown once and gone after reload`, async ({ page }) => {
    await signIn(page, { apiKeys: SEEDED.slice(0, 1) });
    const opener = actions(rows(page).first());
    await opener.click();
    await page.getByRole("menuitem", { name: "Rotate" }).click();
    const rotate = page.getByRole("dialog", { name: "Rotate Production backend?" });
    await expect(rotate).toContainText("A new key is created. The old one keeps working for the overlap you pick, then stops.");
    await expect(rotate.getByRole("button", { name: "Cancel" })).toBeFocused();
    // 24 hours is the default; Escape cancels and focus goes back to Rotate.
    await expect(rotate.getByRole("radio", { name: "24 hours" })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(rotate).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(rows(page)).toHaveCount(1);

    await opener.click();
    await page.getByRole("menuitem", { name: "Rotate" }).click();
    await rotate.getByRole("radiogroup", { name: "Old key keeps working for" }).getByRole("radio", { name: overlap.label }).click();
    await expect(rotate.getByRole("radio", { name: overlap.label })).toBeChecked();
    await expect(rotate.locator("[aria-live=polite]")).toHaveText(overlap.hint);
    await rotate.getByRole("button", { name: "Rotate" }).click();

    // The reveal: Escape does not dismiss it and Done waits for "I have stored this key".
    await expect(dialog(page).getByRole("heading", { name: "Copy your new key" })).toBeVisible();
    const raw = await dialog(page).getByRole("textbox", { name: /^Production backend/ }).inputValue();
    expect(raw).toMatch(/^apl_live_[A-Za-z0-9_-]{20,}$/);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeVisible();
    const done = dialog(page).getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();
    await dialog(page).getByRole("checkbox", { name: /I have stored this key/ }).check();
    await done.click();
    await expect(dialog(page)).toHaveCount(0);

    const fresh = rows(page).first();
    await expect(cell(fresh, "Key").locator("code")).toHaveText(`${raw.slice(0, 16)}…`);
    await expect(cell(fresh, "Key").locator(".ah-badge")).toHaveCount(0);
    if (overlap.label === "Stop now") {
      await expect(status(page)).toHaveText("Rotated Production backend. The old key no longer works.");
      // The old key expired at once: it is in the Revoked list.
      await expect(rows(page)).toHaveCount(1);
      await expect(lists(page)).toHaveText(["Active · 1", "Revoked · 1"]);
    } else {
      await expect(status(page)).toHaveText(/^Rotated Production backend\. The old key works until .+ UTC\.$/);
      await expect(rows(page)).toHaveCount(2);
      const days = overlap.label === "7 days" ? 7 : 1;
      await expect(cell(rows(page).nth(1), "Key").locator(".ah-badge")).toHaveText(`Rotating until ${dayMonth(iso(days * 24))}`);
      // A key in its overlap is not rotated again.
      await actions(rows(page).nth(1)).click();
      await expect(page.getByRole("menuitem")).toHaveText(["Limit to apps", "Revoke"]);
    }

    // Never shown again: not on the page, in the DOM or after a reload.
    expect(await page.content()).not.toContain(raw);
    await page.reload();
    await expect(rows(page)).toHaveCount(overlap.label === "Stop now" ? 1 : 2);
    await expect(cell(rows(page).first(), "Key").locator("code")).toHaveText(`${raw.slice(0, 16)}…`);
    expect(await page.content()).not.toContain(raw);
  });
}

test("creates a key with an expiry date and limited to environments", async ({ page }) => {
  // Shop's measured environments: production, staging, canary, preview and a hidden qa-legacy.
  await fetch(`${IDENTITY}/__fake/environments`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await signIn(page);
  await createKey(page).click();
  await dialog(page).getByRole("textbox", { name: /Name/ }).fill("Staging worker");
  await dialog(page).getByRole("combobox", { name: /Expires/ }).selectOption("custom");
  await dialog(page).getByLabel("Expiry date").fill("2099-01-15");

  const envs = dialog(page).getByRole("group", { name: "Environments it may send data for" });
  await expect(envs.getByRole("radio", { name: /All environments/ })).toBeChecked();
  await envs.getByRole("radio", { name: /Limit to environments/ }).check();
  const picks = envs.getByRole("list", { name: "Environments this key may send data for" });
  // Hidden environments are not offered.
  await expect(picks.getByRole("checkbox")).toHaveCount(4);
  await expect(picks.getByRole("checkbox", { name: "qa-legacy" })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Create key" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Choose at least one environment, or allow all environments.");
  await picks.getByRole("checkbox", { name: "staging" }).check();
  await picks.getByRole("checkbox", { name: "production" }).check();
  await dialog(page).getByRole("button", { name: "Create key" }).click();

  await expect(dialog(page).getByRole("heading", { name: "Copy your new key" })).toBeVisible();
  await expect(dialog(page)).toContainText("expires Jan 15, 2099");
  // Creating needs no acknowledgement; Done closes it.
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(cell(rows(page).first(), "Can")).toHaveText("IngestCreate appsAll apps · Only production and staging");
  await expect(cell(rows(page).first(), "Expires")).toHaveText(/^in \d+ days$/);
  await expect(cell(rows(page).first(), "Expires").locator("time")).toHaveAttribute("datetime", /^2099-01-1[56]/);
  await page.reload();
  await expect(cell(rows(page).first(), "Can")).toHaveText("IngestCreate appsAll apps · Only production and staging");
});

test("a read-only key never shows the environment field", async ({ page }) => {
  await fetch(`${IDENTITY}/__fake/environments`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await signIn(page);
  await createKey(page).click();
  await expect(dialog(page).getByRole("group", { name: "Environments it may send data for" })).toBeVisible();
  await dialog(page).getByRole("checkbox", { name: /Ingest/ }).uncheck();
  await dialog(page).getByRole("checkbox", { name: /Read/ }).check();
  await expect(dialog(page).getByRole("group", { name: "Environments it may send data for" })).toHaveCount(0);
});

test("pages a long list in the URL", async ({ page }) => {
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `Key ${i + 1}`, scopes: ["read"], created_at: `2026-10-${String(30 - i).padStart(2, "0")}T10:00:00Z` }));
  await signIn(page, { apiKeys: many });
  await expect(rows(page)).toHaveCount(25);
  await page.getByRole("navigation", { name: "API key pages" }).getByRole("link", { name: "Page 2" }).click();
  await page.waitForURL(/page=2/);
  await expect(rows(page)).toHaveCount(5);
  // A page past the end lands on the last page.
  await page.goto(`${KEYS}?page=9`);
  await page.waitForURL(/page=2/);
  await expect(rows(page)).toHaveCount(5);
});

// Visual check (light/dark at 1440 and 390): `API_KEY_SHOTS=<dir> pnpm test:e2e:fake api-keys`.
test("screenshots", async ({ page }) => {
  const dir = process.env.API_KEY_SHOTS;
  test.skip(!dir, "set API_KEY_SHOTS to a directory to capture screenshots");
  for (const label of ["empty", "list", "revoke", "reveal", "rotate"] as const) {
    await signIn(page, { apiKeys: label === "empty" || label === "reveal" ? [] : stateKeys() });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => localStorage.setItem("theme", t), theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
        await page.goto(KEYS);
        await expect(card(page)).toBeVisible();
        if (label === "revoke") {
          await actions(rows(page).nth(2)).click();
          await page.getByRole("menuitem", { name: "Revoke" }).click();
          await page.getByRole("dialog").getByRole("textbox").fill("Staging worker");
        }
        if (label === "rotate") {
          await actions(rows(page).nth(0)).click();
          await page.getByRole("menuitem", { name: "Rotate" }).click();
          await expect(page.getByRole("dialog", { name: /^Rotate/ })).toBeVisible();
        }
        if (label === "reveal") {
          await createKey(page).click();
          await dialog(page).getByRole("textbox", { name: /Name/ }).fill("Production backend");
          await dialog(page).getByRole("combobox", { name: /Expires/ }).selectOption("365");
          await dialog(page).getByRole("button", { name: "Create key" }).click();
          await expect(dialog(page).getByRole("heading", { name: "Copy your new key" })).toBeVisible();
        }
        await page.screenshot({ path: `${dir}/api-keys-${label}-${theme}-${width}.png`, fullPage: true });
      }
    }
  }
});
