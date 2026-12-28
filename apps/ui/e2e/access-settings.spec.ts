// Project access and project settings against the real stack (#828): an admin restricts a project
// and a second member loses it, on every page and from the API; the admin adds them back as Viewer
// and they see it read-only, while the server refuses each change they send to it; the admin
// rotates the ingest key and requests sent with the old key are still accepted during the overlap;
// the admin changes an environment's settings, deletes the project and restores it from
// organization settings; the Activity tab lists each of those actions.
//
// Both people are new, unique @example.com addresses and sign up in the browser, the teammate
// through the invitation. What these tests are not about goes through the API to save time: the
// organization, the project, its key, the first request and sending the invitation. Sign-in codes
// and the invitation are read from the dev Mailpit API, so no email leaves the machine, and reruns
// against the same stack never collide.
//
//   APILENS_E2E_UI_URL       the dashboard (default http://localhost:3200)
//   APILENS_E2E_MAILPIT_URL  Mailpit's HTTP API (default http://localhost:8025)
//   APILENS_E2E_EDGE_URL     the server, its API and its ingest edge (default http://localhost:8080)
import { type Browser, type BrowserContext, type Page, expect, test } from "@playwright/test";
import { codeInMail } from "./mailpit";

const MAILPIT = (process.env.APILENS_E2E_MAILPIT_URL ?? "http://localhost:8025").replace(/\/$/, "");
const EDGE = (process.env.APILENS_E2E_EDGE_URL ?? "http://localhost:8080").replace(/\/$/, "");

// A unique suffix so reruns against the same stack never collide on emails or slugs.
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
const ADMIN = { first: "Ada", last: "Admin", email: `e2e-access-admin-${RUN}@example.com` };
const TEAMMATE = { first: "Tom", last: "Mate", email: `e2e-access-mate-${RUN}@example.com` };
const TEAMMATE_NAME = `${TEAMMATE.first} ${TEAMMATE.last}`;
const ORG = `E2E Access Org ${RUN}`;
const ORG_SLUG = `e2e-access-org-${RUN}`;
const PROJECT = `E2E Access ${RUN}`;
const SLUG = `e2e-access-${RUN}`;
const APP = "backend";
const KEY = "Production backend";
const ENVIRONMENT = "production";

interface MailpitSummary {
  ID: string;
  Subject: string;
  Created: string;
}

/** Messages Mailpit holds for `to` whose subject matches `subject`, newest first; waits for `count`. */
async function mailTo(to: string, subject: RegExp, count = 1): Promise<MailpitSummary[]> {
  let messages: MailpitSummary[] = [];
  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAILPIT}/api/v1/search?${new URLSearchParams({ query: `to:"${to}"` })}`);
        if (!res.ok) throw new Error(`mailpit search: HTTP ${res.status}`);
        messages = (((await res.json()) as { messages?: MailpitSummary[] }).messages ?? []).filter((m) => subject.test(m.Subject));
        return messages.length;
      },
      { message: `email to ${to} matching ${subject}`, timeout: 15_000 },
    )
    .toBeGreaterThanOrEqual(count);
  return [...messages].sort((a, b) => b.Created.localeCompare(a.Created));
}

/** The newest sign-in code emailed to `to`, once there are `count` code emails. */
async function codeFor(to: string, count = 1): Promise<string> {
  const [newest] = await mailTo(to, /sign-in code$/, count);
  return codeInMail(newest.ID);
}

/** The plain-text body of Mailpit message `id`. */
async function mailText(id: string): Promise<string> {
  const res = await fetch(`${MAILPIT}/api/v1/message/${id}`);
  if (!res.ok) throw new Error(`mailpit message: HTTP ${res.status}`);
  return ((await res.json()) as { Text: string }).Text;
}

/** Calls the server's API as the owner of `token`, the way a script would, past every screen. */
async function api<T = { code?: string }>(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${EDGE}/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

/** The JSON answer of a call that has to succeed. */
async function apiOk<T = unknown>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const answer = await api<T>(token, method, path, body);
  if (answer.status >= 300) throw new Error(`${method} ${path}: HTTP ${answer.status} ${JSON.stringify(answer.body)}`);
  return answer.body;
}

/** `apiOk` for a create right after its owner got the role for it: the role takes a moment to reach the permission checks. */
async function apiOnceGranted<T = unknown>(token: string, path: string, body: unknown): Promise<T> {
  let created!: T;
  await expect(async () => {
    created = await apiOk<T>(token, "POST", path, body);
  }).toPass({ timeout: 15_000, intervals: [100, 250, 500] });
  return created;
}

/** Signs `email` in on the API with the newest code, once there are `count` code emails. */
async function apiSignIn(email: string, count: number): Promise<{ token: string; id: string }> {
  await apiOk("", "POST", "/auth/email/start", { email, intent: "signin" });
  const code = await codeFor(email, count);
  const session = await apiOk<{ access_token: string; user: { id: string } }>("", "POST", "/auth/email/verify", { email, code });
  return { token: session.access_token, id: session.user.id };
}

/** Sends one request record to the edge with `key`, as the SDK does; returns the HTTP status. */
async function ingest(key: string, path: string): Promise<number> {
  const res = await fetch(`${EDGE}/v1/requests`, {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [{ app_id: APP, timestamp: new Date().toISOString(), environment: ENVIRONMENT, method: "GET", path, status_code: 200, response_time_ms: 12 }],
    }),
  });
  return res.status;
}

const at = (page: Page, path: string | RegExp, timeout?: number) =>
  page.waitForURL((url) => (typeof path === "string" ? url.pathname === path : path.test(url.pathname)), { timeout });

/** Fills in the sign-up form and the emailed code; ends after the passkey offer. */
async function signUp(page: Page, person: typeof ADMIN) {
  await page.getByLabel("First name").fill(person.first);
  await page.getByLabel("Last name").fill(person.last);
  await page.getByLabel("Work email").fill(person.email);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/verify\?/);
  await page.getByLabel("6-digit code").fill(await codeFor(person.email));
  // A browser with passkeys is offered one, once; it can wait.
  await page.getByRole("button", { name: "Not now" }).click();
}

// What the first test sets up and the next ones use.
let admin: BrowserContext;
let mate: BrowserContext;
let adminPage: Page;
let matePage: Page;
let adminToken = "";
let mateToken = "";
let mateId = "";
let ingestKey = "";
let keyId = "";
let appId = "";

/** The project's own address in the API. */
const API = `/projects/${SLUG}`;
const FIRST_REQUEST = `/e2e/${RUN}/first`;

/** The paths in the project's request log, as the owner of `token` reads it. */
async function requestLog(token: string): Promise<string[]> {
  const { requests } = await apiOk<{ requests: { path: string }[] }>(token, "GET", `/requests?project=${SLUG}&range=1h`);
  return requests.map((r) => r.path);
}

/** The teammate's role on the project, or the status of the answer when the server gives them none. */
async function mateRole(): Promise<string | number> {
  const { status, body } = await api<{ role: string }>(mateToken, "GET", API);
  return status === 200 ? body.role : status;
}

/** The teammate changes the project's description past the screens; returns the HTTP status. */
const mateEdits = async () => (await api(mateToken, "PATCH", API, { description: "Edited by the teammate" })).status;

/**
 * Changes for every permission a viewer lacks (authz/schema.zed), as method, path and body. Each is
 * valid for someone who may make it, so whatever refuses it is the permission.
 */
const changes = (): [method: string, path: string, body?: unknown][] => [
  // edit
  ["PATCH", API, { name: "Taken over" }],
  ["PUT", `${API}/privacy-policy`, { mask_headers: ["x-secret"] }],
  ["POST", `${API}/environments`, { name: "staging" }],
  ["PATCH", `${API}/environments/${ENVIRONMENT}`, { color: "red" }],
  ["PUT", `${API}/environments/order`, { names: [ENVIRONMENT] }],
  ["DELETE", `${API}/environments/${ENVIRONMENT}`],
  // manage_keys
  ["POST", `${API}/api-keys`, { name: "Extra key", scopes: ["ingest"] }],
  ["PUT", `${API}/api-keys/${keyId}/access`, { app_ids: null, can_create_apps: false }],
  ["POST", `${API}/api-keys/${keyId}/rotate`, { overlap: "none" }],
  ["DELETE", `${API}/api-keys/${keyId}`],
  // manage_access
  ["PATCH", `${API}/access`, { default_access: "org_role" }],
  ["PUT", `${API}/members/${mateId}`, { role: "admin" }],
  ["DELETE", `${API}/members/${mateId}`],
  // manage_capture
  ["PUT", `/apps/${appId}/capture-policy`, { enabled: false, sample_rate: 1, capture_headers: true, capture_request_body: true, capture_response_body: true }],
  ["PATCH", `${API}/apps/${appId}`, { name: "Renamed" }],
  ["POST", `${API}/apps/${appId}/archive`],
  ["DELETE", `${API}/apps/${appId}`],
  // manage_alerts
  ["POST", `${API}/alerts/rules`, { app_id: appId, environment: ENVIRONMENT, name: "Errors", metric: "errors", condition: "gt", threshold: 1, window_s: 300, every_s: 60 }],
  ["POST", `${API}/mutes`, { detector: "error_burn", duration_minutes: 60 }],
  ["PUT", `${API}/detectors/error_burn`, { enabled: false }],
  // respond_incidents
  ["POST", `${API}/incidents/1/resolve`],
  // delete
  ["POST", `${API}/pause`],
  ["POST", `${API}/rename`, { slug: `${SLUG}-renamed` }],
  ["DELETE", API, { confirm: SLUG }],
];

/** What those changes would alter, as the admin reads it, without the fields that move with traffic. */
async function projectState(): Promise<unknown> {
  const parts = ["", "/access", "/api-keys", "/environments", "/apps", "/privacy-policy", "/audit-events"];
  const answers = await Promise.all(parts.map((part) => apiOk(adminToken, "GET", API + part)));
  return JSON.parse(JSON.stringify(answers, (key, value: unknown) => (/^last_|_seen|has_data|deletable/.test(key) ? undefined : value)));
}

/** Sends every change as the teammate: the server answers `refusal` to each, and the project stays as it was. */
async function expectRefused(refusal: string) {
  const before = await projectState();
  const answers: string[] = [];
  for (const [method, path, body] of changes()) {
    const answer = await api(mateToken, method, path, body);
    answers.push(`${method} ${path}: ${answer.status} ${answer.body.code}`);
  }
  expect(answers).toEqual(changes().map(([method, path]) => `${method} ${path}: ${refusal}`));
  expect(await projectState()).toEqual(before);
}

test.describe.configure({ mode: "serial" });

async function newPage(browser: Browser): Promise<[BrowserContext, Page]> {
  const context = await browser.newContext();
  return [context, await context.newPage()];
}

test.beforeAll(async ({ browser }) => {
  [admin, adminPage] = await newPage(browser);
  [mate, matePage] = await newPage(browser);
});

test.afterAll(async () => {
  await admin?.close();
  await mate?.close();
});

test("setup: an admin has a project with a first request and a teammate joins the organization", async () => {
  test.setTimeout(90_000);

  await adminPage.goto("/sign-up");
  await signUp(adminPage, ADMIN);
  await at(adminPage, "/onboarding/welcome");

  // The organization, the project and its key.
  adminToken = (await apiSignIn(ADMIN.email, 2)).token;
  await apiOk(adminToken, "POST", "/orgs", { name: ORG, slug: ORG_SLUG });
  await apiOnceGranted(adminToken, `/orgs/${ORG_SLUG}/projects`, { name: PROJECT, slug: SLUG, environments: [ENVIRONMENT] });
  const key = await apiOnceGranted<{ id: string; key: string }>(adminToken, `${API}/api-keys`, { name: KEY, scopes: ["ingest"], can_create_apps: true });
  ingestKey = key.key;
  keyId = key.id;

  // The first request creates the app it names.
  expect(await ingest(ingestKey, FIRST_REQUEST)).toBe(200);
  await expect.poll(() => requestLog(adminToken), { timeout: 15_000 }).toEqual([FIRST_REQUEST]);
  const { apps } = await apiOk<{ apps: { id: string; slug: string }[] }>(adminToken, "GET", `${API}/apps`);
  appId = apps.find((a) => a.slug === APP)?.id ?? "";
  expect(appId, JSON.stringify(apps)).not.toBe("");

  // The teammate accepts the invitation (as an organization member) with a new account.
  await apiOk(adminToken, "POST", `/orgs/${ORG_SLUG}/invitations`, { invites: [{ email: TEAMMATE.email, role: "member" }] });
  const [invitation] = await mailTo(TEAMMATE.email, / invited you to join /);
  const link = (await mailText(invitation.ID)).match(/https?:\/\/\S+(\/invite\/[^\s/]+)/)?.[1];
  if (!link) throw new Error("no invitation link in the email");
  await matePage.goto(link);
  await matePage.getByRole("link", { name: "Accept invitation" }).click();
  await at(matePage, "/sign-up");
  await signUp(matePage, TEAMMATE);
  await at(matePage, /^\/(org|project)\//);
  ({ token: mateToken, id: mateId } = await apiSignIn(TEAMMATE.email, 2));
});

test("restricting the project takes it from the teammate, on every page and from the API", async () => {
  test.setTimeout(60_000);
  const page = adminPage;
  const settings = `/project/${SLUG}/settings`;

  // Under the default (organization role) the teammate, an org member, edits the project.
  await expect.poll(mateRole, { timeout: 15_000 }).toBe("editor");
  expect((await matePage.goto(settings))?.status()).toBe(200);
  await expect(matePage.getByRole("form", { name: "Details" }).getByLabel("Name")).toBeEditable();
  await expect(matePage.getByText("You can see these settings. Only project admins and editors can change them.")).toHaveCount(0);
  expect(await mateEdits()).toBe(200);

  // Restrict.
  await page.goto(`/project/${SLUG}/access`);
  const card = page.getByRole("region", { name: "Default access" });
  await card.getByRole("button", { name: "Change default access" }).click();
  await card.getByRole("radio", { name: /^Restricted: only people added here/ }).check();
  await card.getByRole("button", { name: "Save default access" }).click();
  const restrict = page.getByRole("dialog", { name: `Restrict ${PROJECT}?` });
  await expect(restrict.locator('[data-impact="lose"]')).toHaveText(`1 person loses access to ${PROJECT}: ${TEAMMATE_NAME}.`);
  await restrict.getByRole("button", { name: "Restrict project" }).click();
  await expect(card.getByRole("status")).toHaveText("This project is now restricted.");

  // The teammate loses it once the change reaches the permission checks.
  await expect.poll(mateRole, { timeout: 15_000 }).toBe(404);
  await expect.poll(mateEdits, { timeout: 15_000 }).toBe(404);

  // Every page of the project is the not-found page, which does not name the project.
  for (const view of ["traffic", "settings", "access"]) {
    const res = await matePage.goto(`/project/${SLUG}/${view}`);
    expect(res?.status(), view).toBe(404);
    await expect(matePage.getByRole("heading", { level: 1, name: "That page doesn’t exist." })).toBeVisible();
    expect(await res?.text(), view).not.toContain(PROJECT);
  }

  // The API gives the teammate nothing of what it gives the admin, and does not list the project.
  for (const path of [
    API,
    `${API}/access`,
    `${API}/api-keys`,
    `${API}/environments`,
    `${API}/apps`,
    `${API}/privacy-policy`,
    `${API}/audit-events`,
    `/requests?project=${SLUG}&range=1h`,
    `/traffic/summary?project=${SLUG}&range=1h`,
  ]) {
    expect((await api(adminToken, "GET", path)).status, path).toBe(200);
    expect((await api(mateToken, "GET", path)).status, path).toBe(404);
  }
  const { orgs } = await apiOk<{ orgs: { slug: string; projects: { slug: string }[] }[] }>(mateToken, "GET", "/users/me/context");
  expect(orgs.map((o) => ({ slug: o.slug, projects: o.projects.map((p) => p.slug) }))).toEqual([{ slug: ORG_SLUG, projects: [] }]);
  await expectRefused("404 not_found");
});

test("adding the teammate as Viewer gives the project back read-only: the server refuses every change they send", async () => {
  test.setTimeout(60_000);
  const page = adminPage;

  await page.goto(`/project/${SLUG}/access`);
  await page.getByRole("button", { name: "Add people" }).click();
  const add = page.getByRole("dialog", { name: `Add people to ${PROJECT}` });
  await add.getByRole("checkbox", { name: TEAMMATE.email }).check();
  await add.getByRole("radio", { name: /^Viewer/ }).check();
  await add.getByRole("button", { name: "Add person" }).click();
  await expect(add).toBeHidden();
  await expect(page.locator(".am-status")).toHaveText(`Added ${TEAMMATE_NAME} to ${PROJECT} as Viewer.`);

  // They see it again, read-only.
  await expect.poll(mateRole, { timeout: 15_000 }).toBe("viewer");
  expect(await requestLog(mateToken)).toEqual([FIRST_REQUEST]);
  expect((await matePage.goto(`/project/${SLUG}/traffic`))?.status()).toBe(200);
  await expect(matePage.getByRole("heading", { level: 1, name: "Traffic" })).toBeVisible();
  expect((await matePage.goto(`/project/${SLUG}/settings`))?.status()).toBe(200);
  await expect(matePage.getByText("You can see these settings. Only project admins and editors can change them.")).toBeVisible();
  await expect(matePage.getByRole("form", { name: "Details" }).getByLabel("Name")).toBeDisabled();
  expect((await matePage.goto(`/project/${SLUG}/access`))?.status()).toBe(200);
  await expect(matePage.getByText("Only project admins can change the default access.")).toBeVisible();
  await expect(matePage.getByRole("button", { name: "Add people" })).toBeDisabled();

  // Changes sent past the screens, straight to the server, are refused too.
  await expectRefused("403 forbidden");
});

test("rotating the ingest key keeps the old key working during the overlap", async () => {
  const page = adminPage;
  await page.goto(`/project/${SLUG}/access/keys`);
  const card = page.getByRole("region", { name: "API keys" });
  const rows = card.locator("tbody tr.pk-row");
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button", { name: `Actions for ${KEY}` }).click();
  await page.getByRole("menuitem", { name: "Rotate" }).click();
  const rotate = page.getByRole("dialog", { name: `Rotate ${KEY}?` });
  await expect(rotate.getByRole("radio", { name: /24 hours/ })).toBeChecked();
  await rotate.getByRole("button", { name: "Rotate key" }).click();

  const reveal = page.getByRole("dialog");
  await expect(reveal.getByRole("heading", { name: "Copy your new key" })).toBeVisible();
  const fresh = await reveal.getByRole("textbox", { name: "API key" }).inputValue();
  expect(fresh).toMatch(/^apl_live_[\w-]{20,}$/);
  expect(fresh).not.toBe(ingestKey);
  await reveal.getByRole("checkbox", { name: /I have stored this key/ }).check();
  await reveal.getByRole("button", { name: "Done" }).click();
  await expect(card.getByRole("status")).toHaveText(new RegExp(`^Rotated ${KEY}\\. The old key works until .+\\.$`));
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1).locator('[data-label="State"]')).toHaveText(/^Rotating until /);

  // The app keeps sending with the old key during the overlap, and the new key works too.
  expect(await ingest(ingestKey, `/e2e/${RUN}/old-key`)).toBe(200);
  expect(await ingest(fresh, `/e2e/${RUN}/new-key`)).toBe(200);
  await expect.poll(() => requestLog(adminToken), { timeout: 15_000 }).toEqual(expect.arrayContaining([`/e2e/${RUN}/old-key`, `/e2e/${RUN}/new-key`]));
});

test("an environment's settings change, and the project is deleted and restored from organization settings", async () => {
  test.setTimeout(60_000);
  const page = adminPage;

  // Environments: give production a colour.
  await page.goto(`/project/${SLUG}/settings/environments`);
  const env = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: ENVIRONMENT, exact: true }) });
  await env.getByLabel(`Colour of ${ENVIRONMENT}`).selectOption({ label: "Teal" });
  await expect(page.getByRole("status").filter({ hasText: `${ENVIRONMENT} is teal now.` })).toBeVisible();
  await page.reload();
  await expect(env.getByLabel(`Colour of ${ENVIRONMENT}`)).toHaveValue("teal");

  // Delete, with the slug typed to confirm.
  await page.goto(`/project/${SLUG}/settings/danger`);
  await page.getByRole("region", { name: "Pause, rename or delete" }).getByRole("button", { name: "Delete project" }).click();
  const del = page.getByRole("dialog", { name: `Delete ${PROJECT}?` });
  await expect(del.getByRole("button", { name: "Cancel" })).toBeFocused();
  await del.getByRole("textbox").fill(SLUG);
  await del.getByRole("button", { name: `Delete ${PROJECT}` }).click();
  await at(page, `/org/${ORG_SLUG}/general`);
  await expect(page.getByRole("status").filter({ hasText: `Project ${SLUG} was deleted.` })).toBeVisible();
  expect((await page.request.get(`/project/${SLUG}/traffic`)).status()).toBe(404);

  // Restore from organization settings.
  const deleted = page.getByRole("region", { name: "Deleted projects" });
  const row = deleted.getByRole("listitem").filter({ hasText: PROJECT });
  await expect(row).toContainText("Deleted just now");
  await row.getByRole("button", { name: `Restore ${PROJECT}` }).click();
  await expect(deleted.getByRole("status").filter({ hasText: "is restored." })).toContainText(`${PROJECT} is restored.`);

  // Its people come back with it, each with the role they had.
  await expect.poll(mateRole, { timeout: 15_000 }).toBe("viewer");
  await expect.poll(async () => (await api(adminToken, "GET", API)).status, { timeout: 15_000 }).toBe(200);
  await deleted.getByRole("link", { name: `Open ${PROJECT}` }).click();
  await at(page, `/project/${SLUG}/traffic`);
  await expect(page.getByRole("heading", { level: 1, name: "Traffic" })).toBeVisible();
});

test("the Activity tab lists each of those actions", async () => {
  const page = adminPage;
  await page.goto(`/project/${SLUG}/access/activity`);
  const log = page.getByRole("region", { name: "Activity log", exact: true });
  const events = log.locator("tbody tr.acl-row").getByRole("button");
  for (const sentence of [
    /set the project’s default access to restricted$/,
    /added .+ to the project as Viewer$/,
    new RegExp(`rotated key ${KEY}$`),
    new RegExp(`updated environment ${ENVIRONMENT}$`),
    new RegExp(`scheduled the deletion of project ${PROJECT}$`),
    new RegExp(`restored project ${PROJECT}$`),
  ]) {
    await expect(events.filter({ hasText: sentence }), String(sentence)).toHaveCount(1);
  }
});
