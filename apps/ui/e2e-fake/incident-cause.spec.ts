// The Cause and Related issues of an Incident (ticket 15) against the fake identity: the Incident
// shows the Issue behind most of its failures and the ones that contributed; a person with
// incidents.respond makes a Related issue the Cause, which lands in the Timeline.
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = `http://localhost:${process.env.FAKE_IDENTITY_PORT ?? 18080}`;
const PATH = "/project/shop/incidents/1";

async function post(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, role: string, next = PATH) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next, role }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next.split("?")[0]);
}

test.beforeEach(async () => {
  await post("/__fake/alerts", { reset: true });
  await post("/__fake/sections", { incidents: true, errors: true });
  await post("/__fake/alerts", { rule: { name: "Checkout 5xx", metric: "server_errors" } });
  await post("/__fake/alerts", { trigger: { rule: "Checkout 5xx", value: 12, minutes_ago: 30 } });
  await post("/__fake/alerts", { cause: "Checkout 5xx" });
});

test.afterEach(() => post("/__fake/sections", {}));

test("an editor changes the Cause to a Related issue and the Timeline names them", async ({ page }) => {
  await signIn(page, "member");
  const cause = page.getByRole("region", { name: "Cause" });
  await expect(cause.getByRole("group", { name: "Cause card" })).toContainText("412 Insufficient disk space");
  await expect(cause.getByRole("group", { name: "Cause card" })).toContainText("behind 70% of the failures");
  const related = cause.getByRole("list", { name: "Related issues" });
  await expect(related.getByRole("listitem")).toHaveCount(1);
  await expect(related).toContainText("KeyError: order not found");
  await expect(related).toContainText("30% of the failures");

  await related.getByRole("button", { name: "Make KeyError: order not found the cause" }).click();
  await expect(cause.getByRole("group", { name: "Cause card" })).toContainText("KeyError: order not found");
  await expect(cause.getByRole("group", { name: "Cause card" })).toContainText("chosen by a person");
  await expect(related).toContainText("412 Insufficient disk space");
  const newest = page.getByRole("list", { name: "Timeline" }).getByRole("listitem").first();
  await expect(newest).toContainText("Cause changed to KeyError: order not found");
  await expect(newest).toContainText("Fake User");

  await page.reload();
  await expect(cause.getByRole("group", { name: "Cause card" })).toContainText("chosen by a person");
});

test("a viewer reads the Cause and Related issues but cannot change them", async ({ page }) => {
  await signIn(page, "viewer");
  const cause = page.getByRole("region", { name: "Cause" });
  await expect(cause.getByRole("group", { name: "Cause card" })).toContainText("412 Insufficient disk space");
  await expect(cause.getByRole("list", { name: "Related issues" })).toContainText("KeyError: order not found");
  await expect(cause.getByRole("button")).toHaveCount(0);
});
