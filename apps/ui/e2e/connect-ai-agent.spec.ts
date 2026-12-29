// "Connect an AI agent" in the new-key dialog, against the real stack: a new user creates a key
// that can read, and this test connects with exactly the address and header the dialog prints. It
// starts the way an MCP client does, lists the tools and reads back a request sent just before. A
// key that can't read gets no instructions and is refused.
//
//   APILENS_E2E_UI_URL       the dashboard (default http://localhost:3200)
//   APILENS_E2E_MAILPIT_URL  Mailpit's HTTP API (default http://localhost:8025)
//   APILENS_E2E_EDGE_URL     the ingest edge (default http://localhost:8080)
import { type Page, expect, test } from "@playwright/test";
import { codeInMail } from "./mailpit";

const MAILPIT = (process.env.APILENS_E2E_MAILPIT_URL ?? "http://localhost:8025").replace(/\/$/, "");
const EDGE = (process.env.APILENS_E2E_EDGE_URL ?? "http://localhost:8080").replace(/\/$/, "");
const PATH = "/e2e/agent";

/** The code emailed to `to`, a new address that gets no other mail. */
async function codeFor(to: string): Promise<string> {
  let id = "";
  await expect
    .poll(
      async () => {
        const res = await fetch(`${MAILPIT}/api/v1/search?${new URLSearchParams({ query: `to:"${to}"` })}`);
        if (!res.ok) throw new Error(`mailpit search: HTTP ${res.status}`);
        id = ((await res.json()) as { messages?: { ID: string }[] }).messages?.[0]?.ID ?? "";
        return id;
      },
      { message: `email to ${to}`, timeout: 15_000 },
    )
    .not.toBe("");
  return codeInMail(id);
}

/** Signs a new account up, creates its first project and opens that project's API keys. */
async function openKeysOfNewProject(page: Page) {
  // A unique suffix so reruns against the same stack never collide on emails or slugs.
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const email = `e2e-agent-${run}@example.com`;
  await page.goto("/sign-up");
  await page.getByLabel("First name").fill("E2E");
  await page.getByLabel("Last name").fill("Agent");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/verify\?/);
  await page.getByLabel("6-digit code").fill(await codeFor(email));
  await page.getByRole("button", { name: "Not now" }).click();
  await page.getByLabel("Organization name").fill(`E2E Agent Org ${run}`);
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("link", { name: "Create your first project" }).click();
  await page.getByLabel("Project name").fill(`E2E Agent ${run}`);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL((url) => /^\/project\/e2e-agent-[\w-]+\/connect$/.test(url.pathname));

  // The button shows once the grant on the new project has reached the authorization service.
  const keys = new URL("access/keys", page.url()).pathname;
  await expect(async () => {
    await page.goto(keys);
    await expect(page.locator("main").getByRole("button", { name: "Create key" }).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

/** Creates a key with one scope and returns it; the dialog stays open on the new key. */
async function createKey(page: Page, name: string, scope: "Ingest" | "Read"): Promise<string> {
  await page.locator("main").getByRole("button", { name: "Create key" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /Name/ }).fill(name);
  await dialog.getByRole("checkbox", { name: /Ingest/ }).setChecked(scope === "Ingest");
  await dialog.getByRole("checkbox", { name: /Read/ }).setChecked(scope === "Read");
  await dialog.getByRole("button", { name: "Create key" }).click();
  await expect(dialog.getByRole("heading", { name: "Copy your new key" })).toBeVisible();
  return dialog.getByRole("textbox", { name }).inputValue();
}

interface Frame {
  fields: { name: string }[];
  values: unknown[][] | null;
}

test("a new read key connects an AI agent with the printed address and header", async ({ page }) => {
  test.setTimeout(120_000);
  await openKeysOfNewProject(page);
  const dialog = page.getByRole("dialog");
  const agent = dialog.getByRole("group", { name: "Connect an AI agent" });

  // A key that can't read: no instructions. It sends the one request the agent reads later.
  const ingestKey = await createKey(page, "Service", "Ingest");
  await expect(agent).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  const sent = await fetch(`${EDGE}/v1/requests`, {
    method: "POST",
    headers: { "X-API-Key": ingestKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [{ app_id: "agent-e2e", timestamp: new Date().toISOString(), environment: "e2e", method: "GET", path: PATH, raw_path: PATH, status_code: 200, response_time_ms: 12 }],
    }),
  });
  expect(sent.status, await sent.text()).toBe(200);

  // A key that can read: the command and the JSON hold the same address and the new key.
  const readKey = await createKey(page, "Agent", "Read");
  await expect(agent).toContainText("An agent with this key can read this project’s data and nothing else.");
  const [command, file] = await agent.locator("pre").allTextContents();
  const { url, headers } = (JSON.parse(file) as { mcpServers: { apilens: { url: string; headers: Record<string, string> } } }).mcpServers.apilens;
  expect(headers).toEqual({ Authorization: `Bearer ${readKey}` });
  expect(command).toBe(`claude mcp add --transport http apilens ${url} \\\n  --header "Authorization: Bearer ${readKey}"`);

  // From here on only the printed address and header, plus what every MCP client adds.
  const post = (auth: Record<string, string>, message: object) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...auth },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
  const initialize = { id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "apilens-e2e", version: "1" } } };
  const call = async <T>(method: string, params: object): Promise<T> => {
    const res = await post(headers, { id: 2, method, params });
    expect(res.status, method).toBe(200);
    return ((await res.json()) as { result: T }).result;
  };

  expect((await post(headers, initialize)).status).toBe(200);
  expect((await post(headers, { method: "notifications/initialized" })).status).toBe(202);

  const { tools } = await call<{ tools: { name: string }[] }>("tools/list", {});
  expect(tools.map((t) => t.name)).toContain("run_query");

  // The new project holds exactly the request sent above, once it is stored.
  const query = { dataset: "requests", request_type: "raw", select: ["path"], time: { range: "1h" } };
  const paths = async () => {
    const result = await call<{ isError: boolean; structuredContent: { frame: Frame } }>("tools/call", { name: "run_query", arguments: { query } });
    expect(result.isError, JSON.stringify(result)).toBe(false);
    const { fields, values } = result.structuredContent.frame;
    return values?.[fields.findIndex((f) => f.name === "path")] ?? [];
  };
  await expect.poll(paths, { message: "the paths the agent reads", timeout: 30_000 }).toEqual([PATH]);

  // The key that can't read is refused at the same address.
  expect((await post({ Authorization: `Bearer ${ingestKey}` }, initialize)).status).toBe(403);
});
