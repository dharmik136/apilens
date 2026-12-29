// The Alerts pages together against the fake identity: every link they show opens a page this build
// has, nothing on them is cut off at the side, and each page is captured in light and dark
// (test-results/, uploaded by CI).
import { type Page, expect, test } from "@playwright/test";

const IDENTITY = `http://localhost:${process.env.FAKE_IDENTITY_PORT ?? 18080}`;
const APP = "5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const RULE = "Checkout 5xx";

async function post(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${IDENTITY}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(204);
}

async function signIn(page: Page, next: string) {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next }) });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === next);
}

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const request = (status: number) => ({
  timestamp: minutesAgo(20),
  app_id: APP,
  method: "POST",
  path: "/pay",
  raw_path: "/pay",
  status_code: status,
  response_time_ms: 900,
  consumer_id: "acme",
  release: "v2.1",
  instance: "i-1",
  request_headers: "",
  request_payload: '{"note":"ok"}',
  response_headers: "",
  response_payload: '{"error":"payments unavailable"}',
  trace_id: "0".repeat(32),
  span_id: "1".repeat(16),
});

const evidence = () => ({
  captured: true,
  version: 1,
  versions: [1],
  schema_version: 1,
  captured_at: minutesAgo(5),
  frozen: false,
  redaction_version: "p1-0123456789ab",
  window: { start: minutesAgo(30), end: minutesAgo(0) },
  breakdowns: { dimensions: [] },
  samples: [{ role: "worst", request: request(500), trace: [] }],
  curve: {
    resolution_s: 60,
    windows: [
      {
        around: "incident",
        from: minutesAgo(60),
        to: minutesAgo(0),
        points: [60, 50, 40, 30, 20, 10, 0].map((m) => ({ t: minutesAgo(m), requests: 50, failures: m <= 30 ? 40 : 1, p95_ms: 200 })),
      },
    ],
    alert_bands: [{ alert_id: "a1", name: RULE, start: minutesAgo(30), end: minutesAgo(0) }],
  },
  affected_consumers: { consumers: [], count: 0, anonymous: { requests: 0, failures: 0, share: 0 } },
  issues: [],
  truncated: false,
});

const value = (label: string, failures: number, failureShare: number, trafficShare: number) => ({
  value: label, label, failures, failure_share: failureShare, traffic_share: trafficShare, lift: failureShare / trafficShare, highlighted: failureShare / trafficShare >= 2,
});

/** A day of traffic in half hours that starts to fail in the last one, so the rule preview has bars to draw. */
const traffic = () => ({
  summary: { requests: 26_600, successful: 25_670, client_errors: 470, server_errors: 460 },
  points: Array.from({ length: 48 }, (_, i) => ({ ts: minutesAgo((47 - i) * 30), requests: 500 + 10 * (i % 12), client_errors: 8 + (i % 5), server_errors: i === 47 ? 420 : i % 3, p95_ms: 200 + 5 * (i % 7) })),
  endpoints: [],
});

test.beforeEach(async () => {
  await post("/__fake/alerts", { reset: true });
  await post("/__fake/sections", { incidents: true, notification_channels: true, detectors: true });
  await post("/__fake/apps", { apps: [{ id: APP, slug: "shop", name: "Shop", traffic: traffic() }] });
  await post("/__fake/health-checks", {
    checks: [
      {
        id: "0b9c3a52-6a3e-4f0e-9d0b-6c2f1e7d8a41", app_id: APP, environment: "production", url: "https://api.example.com/healthz", expected_status: 200, enabled: true,
        status: "up", status_since: minutesAgo(600), checked_at: minutesAgo(1), created_by: null, created_at: minutesAgo(900), updated_at: minutesAgo(900),
      },
    ],
  });
  await post("/__fake/alerts", { rule: { name: RULE, metric: "server_errors", app_id: APP } });
  await post("/__fake/alerts", { trigger: { rule: RULE, value: 12, minutes_ago: 30, severity: "high" } });
  await post("/__fake/alerts", {
    cause: RULE,
    evidence: { rule: RULE, value: evidence() },
    impact: {
      rule: RULE,
      value: {
        consumers: [{ id: "acme", name: "Acme Corp", group: "enterprise", requests: 420, failures: 400, first_at: minutesAgo(30), last_at: minutesAgo(1) }],
        anonymous: { requests: 0, failures: 0, share: 0 },
        endpoints: [{ method: "POST", path: "/pay", requests: 500, failures: 420, failing_share: 0.84, p95_ms: 1250 }],
        peak_failing_share: 0.97,
      },
    },
    breakdowns: { rule: RULE, value: { dimensions: [{ dimension: "status", values: [value("500", 420, 1, 0.01)] }, { dimension: "release", values: [value("v2.1", 378, 0.9, 0.1), value("v2.0", 42, 0.1, 0.9)] }] } },
    release: {
      rule: RULE,
      value: {
        id: "0a1b2c3d-0000-4000-8000-0000000000f1", version: "v2.1", app_id: APP, environment: "production", first_seen: minutesAgo(35), first_deploy_at: minutesAgo(35), minutes_after: 5,
        previous: { id: "0a1b2c3d-0000-4000-8000-0000000000f0", version: "v2.0" }, requests: 1200, reasons: [], checked_at: minutesAgo(4),
      },
    },
  });
});

test.afterEach(async () => {
  await post("/__fake/sections", {});
  await post("/__fake/alerts", { reset: true });
  await post("/__fake/health-checks", { checks: [] });
  await post("/__fake/apps", { apps: [] });
});

const PAGES: [name: string, path: string][] = [
  ["incidents", "/project/shop/incidents?view=all"],
  ["incident", "/project/shop/incidents/1"],
  ["rules", "/project/shop/incidents/rules"],
  ["rule-new", "/project/shop/incidents/rules/new"],
  ["channels", "/project/shop/settings/alerts"],
  ["detectors", "/project/shop/settings/detectors"],
  ["health-checks", "/project/shop/settings/health-checks"],
  ["integrations", "/project/shop/settings/integrations"],
];

/** The other settings pages and Access, for the pictures only: their tables scroll sideways on a phone. */
const SETTINGS_PAGES: typeof PAGES = [
  ["general", "/project/shop/settings"],
  ["apps", "/project/shop/settings/apps"],
  ["environments", "/project/shop/settings/environments"],
  ["sdk", "/project/shop/settings/sdk"],
  ["stats", "/project/shop/settings/stats"],
  ["capture", "/project/shop/settings/capture"],
  ["privacy", "/project/shop/settings/privacy"],
  ["members", "/project/shop/access"],
  ["keys", "/project/shop/access/keys"],
  ["activity", "/project/shop/access/activity"],
];

/** PAGES and the seeded rule's own page, whose id the fake makes up. */
async function pages(page: Page): Promise<typeof PAGES> {
  await page.goto("/project/shop/incidents/rules");
  const rule = await page.getByRole("link", { name: RULE, exact: true }).getAttribute("href");
  return [...PAGES, ["rule", rule ?? ""]];
}

async function addChannel(page: Page) {
  const form = page.getByRole("form", { name: "Add a channel" });
  await form.getByLabel("Name").fill("On-call");
  await form.getByLabel("Email addresses").fill("oncall@example.com");
  await form.getByRole("button", { name: "Add channel" }).click();
  await expect(form.getByRole("status")).toHaveText("Added On-call.");
}

/** Why `href` opens no page, or null. A route with a loading state streams its not-found page with a 200, so the body is read too. */
async function deadLink(page: Page, href: string): Promise<string | null> {
  const res = await page.request.get(href);
  if (res.status() >= 400) return `${res.status()} ${href}`;
  return (await res.text()).includes("NEXT_HTTP_ERROR_FALLBACK;404") ? `not found ${href}` : null;
}

test("every link on the Alerts pages opens a page", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "/project/shop/settings/alerts");
  await addChannel(page);
  const links = new Map<string, string>();
  for (const [, path] of await pages(page)) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    for (const href of await page.locator('main a[href^="/"], aside a[href^="/"]').evaluateAll((all) => all.map((a) => a.getAttribute("href") ?? ""))) {
      if (!links.has(href)) links.set(href, path);
    }
  }
  expect([...links.keys()]).toEqual(expect.arrayContaining([expect.stringMatching(/\/explore\?/), "/project/shop/incidents/1", "/project/shop/settings/alerts"]));
  // The check itself: pages this build does not have, with and without a loading state.
  expect(await deadLink(page, "/project/shop/releases")).not.toBeNull();
  expect(await deadLink(page, "/project/shop/access/members")).not.toBeNull();
  const dead: string[] = [];
  for (const [href, from] of links) {
    const why = await deadLink(page, href);
    if (why) dead.push(`${why} (on ${from})`);
  }
  expect(dead).toEqual([]);
});

/** The boxes whose content is wider than they are, so part of it is out of sight until scrolled sideways. Code keeps its long lines. */
const cutOff = (page: Page) =>
  page.locator("main").evaluate((main) =>
    [main, ...main.querySelectorAll("*:not(pre)")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX))
      .map((el) => `${el.tagName.toLowerCase()}.${el.getAttribute("class")}`),
  );

test("no Alerts page is cut off at the side, on a phone or beside the menus on a small laptop", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "/project/shop/settings/alerts");
  const all = await pages(page);
  const cut: string[] = [];
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path] of all) {
      await page.goto(path);
      await expect(page.locator("main h1").first()).toBeVisible();
      for (const box of await cutOff(page)) cut.push(`${name} at ${width} px: ${box}`);
    }
  }
  expect(cut).toEqual([]);
});

test("on a phone an incident's facts wrap under its title", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/project/shop/incidents");
  const row = page.getByRole("table", { name: "Incidents" }).getByRole("row").filter({ hasText: "INC-1" });
  await expect(row.getByRole("link")).toBeInViewport({ ratio: 1 });
  for (const fact of [/^\d+ min$/, /^last alert/, "1 endpoint · 1 consumer"]) await expect(row.getByText(fact)).toBeInViewport({ ratio: 1 });
});

test("on a phone a rule fills its row, and a field's label keeps clear of the field above", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/project/shop/incidents/rules");
  const rules = page.getByRole("table", { name: "Alert rules" });
  await expect(rules).toBeVisible();
  const widths = await rules.locator("td").evaluateAll((cells) => cells.map((td) => td.clientWidth));
  expect(new Set(widths).size, `cell widths: ${widths}`).toBe(1);

  await page.goto("/project/shop/settings/health-checks");
  const form = page.getByRole("form", { name: "Add a check" });
  const app = await form.getByLabel("App", { exact: true }).boundingBox();
  const label = await form.getByText("Environment", { exact: true }).boundingBox();
  expect(label!.y - (app!.y + app!.height)).toBeGreaterThanOrEqual(16);
});

test("an empty list on the Detectors page keeps clear of its card's edge", async ({ page }) => {
  await signIn(page, "/project/shop/settings/detectors");
  for (const text of ["No Exclusions.", "No Mutes."]) {
    const inset = await page.getByText(text, { exact: true }).evaluate((line) => {
      const words = document.createRange();
      words.selectNodeContents(line);
      return words.getBoundingClientRect().left - line.closest("section")!.getBoundingClientRect().left;
    });
    expect(inset, text).toBeGreaterThanOrEqual(16);
  }
});

test("screenshots", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page, "/project/shop/settings/alerts");
  await addChannel(page);
  const all = [...(await pages(page)), ...SETTINGS_PAGES];
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [name, path] of all) {
        await page.goto(path);
        const main = page.locator("main");
        await expect(main).toBeVisible();
        // The rule preview and the failing request's exception come after the page itself.
        await expect(main.getByText(/^(Loading the last 24 hours|Reading the trace)…$/)).toHaveCount(0, { timeout: 15_000 });
        // The page scrolls inside main, so the window grows to show all of it.
        await page.setViewportSize({ width, height: Math.max(900, 48 + (await main.evaluate((el) => el.scrollHeight))) });
        // Hiding the caret would write a style before React hydrates, which it reports as a mismatch.
        await page.screenshot({ path: test.info().outputPath(`alerts-${name}-${theme}-${width}.png`), caret: "initial" });
        await page.setViewportSize({ width, height: 900 });
      }
    }
  }
});
