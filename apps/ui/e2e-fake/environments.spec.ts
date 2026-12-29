// Project settings › Environments (#816) against the fake identity (e2e-fake/fake-identity.ts),
// which seeds shop with five environments: production, staging and canary with data, an empty
// preview and a hidden qa-legacy (`/__fake/environments` resets them). Covers the four states,
// add, reorder, colour, mark as production, hide, remove (refused with the reason, and allowed),
// Traffic's filter bar and Environment select following the order and hidden state, and the
// viewer's read-only list.
// No email is sent.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";
const ENVS = "/project/shop/settings/environments";
const EDITOR = ["project.read", "project.update"];
const VIEWER = ["project.read"];

async function post(path: string, body: unknown) {
  await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function signIn(page: Page, capabilities: string[] = EDITOR, next = ENVS) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next, capabilities }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

const ordered = (page: Page) => page.getByRole("list", { name: "Environments in order" });
const names = (page: Page) => ordered(page).locator(".env-name");
const row = (page: Page, name: string) => page.getByRole("listitem", { name, exact: true });
const status = (page: Page) => page.getByRole("region", { name: "Environments" }).getByRole("status");
/** The row's "…" menu, opened. */
async function menu(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: `Actions for ${name}` }).click();
  return page.getByRole("menuitem");
}
const pick = async (page: Page, name: string, action: string) => (await menu(page, name)).filter({ hasText: action }).click();

/** The environments Traffic's filter bar offers, none of them picked yet. */
async function trafficPicker(page: Page) {
  await page.goto("/project/shop/traffic?env=all");
  await page.getByRole("combobox", { name: "Filter traffic" }).click();
  await page.getByRole("listbox", { name: "Fields" }).getByRole("option", { name: "Environment", exact: true }).click();
  return page.getByRole("listbox", { name: "Environment values" }).getByRole("option");
}

test.beforeEach(async () => {
  await post("/__fake/environments", {});
  await post("/__fake/project", {});
});

test.afterAll(async () => {
  await post("/__fake/environments", {});
  await post("/__fake/project", {});
});

test("lists the environments in order with where they came from, and the hidden ones collapsed", async ({ page }) => {
  await signIn(page);
  await expect(page.locator("header.ph").getByRole("heading", { level: 1, name: "Environments" })).toBeVisible();
  await expect(page.getByText("5 of 20 used.")).toBeVisible();
  await expect(names(page)).toHaveText(["production", "staging", "canary", "preview"]);

  const prod = row(page, "production");
  await expect(prod.getByText("Production", { exact: true })).toBeVisible();
  await expect(prod).toContainText(/SDK · seen .* · 2 keys/);
  await expect(row(page, "staging").getByText("Production", { exact: true })).toHaveCount(0);
  await expect(row(page, "preview")).toContainText("Added by hand · no data yet");
  await expect(await menu(page, "production")).toHaveText(["Colour", "Unmark production", "Move up", "Move down", "Hide", "Remove"]);
  await page.keyboard.press("Escape");

  const hidden = page.getByRole("list", { name: "Hidden environments" });
  await expect(hidden).toBeHidden();
  await page.getByText("Hidden environments · 1").click();
  await expect(hidden.locator(".env-name")).toHaveText(["qa-legacy"]);
  await expect(await menu(page, "qa-legacy")).toHaveText(["Colour", "Mark as production", "Show", "Remove"]);
});

test("adds an environment, checking the name first", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Add environment" }).click();
  const d = page.getByRole("dialog", { name: "Add an environment" });
  const name = d.getByLabel("Name");
  await expect(name).toBeFocused();
  await name.fill("perf lab");
  await d.getByRole("button", { name: "Add environment" }).click();
  await expect(d.getByText(/Use letters, digits/)).toBeVisible();
  await expect(name).toHaveAttribute("aria-invalid", "true");

  await name.fill("perf-lab");
  await d.getByRole("button", { name: "Add environment" }).click();
  await expect(d).toBeHidden();
  await expect(status(page)).toHaveText("Added perf-lab.");
  await expect(names(page)).toHaveText(["production", "staging", "canary", "preview", "perf-lab"]);
  await expect(page.getByText("6 of 20 used.")).toBeVisible();
});

test("reorders from the row's menu, and Traffic's picker follows the order without hidden ones", async ({ page }) => {
  await signIn(page);
  await expect((await menu(page, "production")).filter({ hasText: "Move up" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await pick(page, "canary", "Move up");
  await expect(names(page)).toHaveText(["production", "canary", "staging", "preview"]);
  await expect(status(page)).toHaveText("Moved canary up.");
  await expect(row(page, "canary").getByRole("button", { name: "Actions for canary" })).toBeFocused();
  await pick(page, "canary", "Move up");
  await expect(names(page)).toHaveText(["canary", "production", "staging", "preview"]);

  await page.reload();
  await expect(names(page)).toHaveText(["canary", "production", "staging", "preview"]);

  await expect(await trafficPicker(page)).toHaveText(["canary", "production", "staging", "preview"]);
});

test("marks an environment as production and picks its colour by name", async ({ page }) => {
  await signIn(page);
  const staging = row(page, "staging");
  await pick(page, "staging", "Mark as production");
  await expect(status(page)).toHaveText("staging is marked as production.");
  await expect(staging.getByText("Production", { exact: true })).toBeVisible();
  await expect(await menu(page, "staging")).toContainText(["Colour", "Unmark production"]);
  await page.keyboard.press("Escape");

  await pick(page, "staging", "Colour");
  const d = page.getByRole("dialog", { name: "Colour of staging" });
  await d.getByLabel("Colour", { exact: true }).selectOption({ label: "Teal" });
  await d.getByRole("button", { name: "Save" }).click();
  await expect(status(page)).toHaveText("staging is teal now.");
  await page.reload();
  await expect(row(page, "staging").getByText("Production", { exact: true })).toBeVisible();
  await pick(page, "staging", "Colour");
  await expect(d.getByLabel("Colour", { exact: true })).toHaveValue("teal");
});

test("whoever manages alerts turns a non-production environment's incident notifications on and off", async ({ page }) => {
  await signIn(page, [...EDITOR, "alerts.manage"]);
  // Production always notifies: nothing to switch.
  await expect((await menu(page, "production")).filter({ hasText: /notify/i })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await pick(page, "staging", "Notify on incidents");
  await expect(status(page)).toHaveText("Incidents in staging notify now.");
  await page.reload();
  await pick(page, "staging", "Stop notifying");
  await expect(status(page)).toHaveText("Incidents in staging no longer notify.");
});

test("hides an environment, which leaves Traffic's picker, and shows it again", async ({ page }) => {
  await signIn(page);
  await pick(page, "preview", "Hide");
  await expect(status(page)).toHaveText(/preview is hidden/);
  await expect(names(page)).toHaveText(["production", "staging", "canary"]);
  await expect(page.getByText("Hidden environments · 2")).toBeVisible();

  await expect(await trafficPicker(page)).toHaveText(["production", "staging", "canary"]);

  await page.goto(ENVS);
  await page.getByText("Hidden environments · 2").click();
  await pick(page, "preview", "Show");
  await expect(names(page)).toHaveText(["production", "staging", "canary", "preview"]);
});

test("a hidden environment that still receives data is not in Traffic's Environment select", async ({ page }) => {
  // Two requests in production, one in staging and one in qa-legacy, which is hidden.
  const rows = ["production", "production", "staging", "qa-legacy"].map((environment, i) => ({
    timestamp: new Date(Date.now() - (i + 1) * 60_000).toISOString(),
    app_id: "5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
    method: "GET",
    path: "/orders",
    raw_path: "/orders",
    status_code: 200,
    response_time_ms: 42,
    environment,
  }));
  await post("/__fake/requests", { project: "shop", rows, environments: ["production", "staging"] });
  try {
    await signIn(page, EDITOR, "/project/shop/traffic");
    const options = page.getByRole("dialog", { name: "Environments" }).getByRole("list", { name: "Environments" });
    await page.getByRole("button", { name: "Environment: production" }).click();
    await expect(options.locator(".exs-name")).toHaveText(["production", "staging"]);
    await expect(options.locator(".exs-count")).toHaveText(["2", "1"]);

    // A link to it still works, and names it with its count.
    await page.goto("/project/shop/traffic?env=qa-legacy");
    await page.getByRole("button", { name: "Environment: qa-legacy" }).click();
    await expect(options.locator(".exs-name")).toHaveText(["qa-legacy", "production", "staging"]);
    await expect(options.locator(".exs-count")).toHaveText(["1", "2", "1"]);
  } finally {
    await post("/__fake/requests", { project: "shop", rows: null });
  }
});

test("refuses to remove an environment with data, explains why and offers Hide", async ({ page }) => {
  await signIn(page);
  await pick(page, "staging", "Remove");
  const d = page.getByRole("dialog", { name: "staging can’t be removed" });
  await expect(d).toContainText("It has data, and 1 API key is limited to it. Hide it instead: it keeps receiving data but leaves pickers and filters.");
  const hide = d.getByRole("button", { name: "Hide staging" });
  await expect(hide).toBeFocused();
  await hide.click();
  await expect(names(page)).toHaveText(["production", "canary", "preview"]);
  await expect(page.getByText("Hidden environments · 2")).toBeVisible();
});

test("removes an empty environment after a confirmation that starts on Cancel", async ({ page }) => {
  await signIn(page);
  await pick(page, "preview", "Remove");
  const d = page.getByRole("dialog", { name: "Remove preview?" });
  await expect(d.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(d).toBeHidden();
  await expect(row(page, "preview").getByRole("button", { name: "Actions for preview" })).toBeFocused();

  await pick(page, "preview", "Remove");
  await d.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(status(page)).toHaveText("preview was removed.");
  await expect(names(page)).toHaveText(["production", "staging", "canary"]);
  await expect(page.getByText("4 of 20 used.")).toBeVisible();
});

test("is read-only without project.update", async ({ page }) => {
  await signIn(page, VIEWER);
  await expect(page.getByText("Only project admins and editors can change them.")).toBeVisible();
  await expect(names(page)).toHaveText(["production", "staging", "canary", "preview"]);
  await expect(row(page, "staging")).toContainText("Incident notifications off");
  await expect(page.getByRole("button", { name: /^Actions for / })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add environment" })).toHaveCount(0);
});

test("says when there are none yet", async ({ page }) => {
  await post("/__fake/environments", { environments: [] });
  await signIn(page);
  await expect(page.getByText("No environments yet")).toBeVisible();
  await expect(page.getByText("Environments appear when an SDK sends its first request. You can also add one by hand.")).toBeVisible();
  await page.getByRole("region", { name: "Environments" }).getByRole("button", { name: "Add environment" }).click();
  await expect(page.getByRole("dialog", { name: "Add an environment" })).toBeVisible();
});

test("says when they couldn't be loaded", async ({ page }) => {
  await post("/__fake/project", { down: true });
  await signIn(page);
  await expect(page.getByRole("alert")).toHaveText("Couldn’t load this project’s environments. Reload the page to try again.");
});

// Visual check (light/dark at 1440 and 390): `ENVIRONMENTS_SHOTS=<dir> pnpm test:e2e:fake environments`.
test("screenshots", async ({ page }) => {
  const dir = process.env.ENVIRONMENTS_SHOTS;
  test.skip(!dir, "set ENVIRONMENTS_SHOTS to a directory to capture screenshots");
  await signIn(page);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme as "light" | "dark" });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      await page.goto(ENVS);
      await page.getByText("Hidden environments · 1").click();
      await page.screenshot({ path: `${dir}/environments-${theme}-${width}.png`, fullPage: true });
    }
  }
});
