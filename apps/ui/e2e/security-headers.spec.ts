// The browser security headers of a running install, on the production build: the dashboard's
// (src/lib/security-headers.ts, src/proxy.ts) and the API's (internal/platform/server/headers.go).
//
//   APILENS_E2E_UI_URL    the dashboard (default http://localhost:3200)
//   APILENS_E2E_EDGE_URL  the API and ingest (default http://localhost:8080)
import { type APIResponse, type Page, expect, test } from "@playwright/test";

const API = (process.env.APILENS_E2E_EDGE_URL ?? "http://localhost:8080").replace(/\/$/, "");
const NOTHING = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function expectPageHeaders(res: APIResponse, referrer: string) {
  const h = res.headers();
  const policy = h["content-security-policy"];
  expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}==' 'strict-dynamic';/);
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).not.toContain("unsafe-eval");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["referrer-policy"]).toBe(referrer);
  expect(h["permissions-policy"]).toContain("camera=()");
  // Never kept by a browser or a proxy: the nonce is for one page load.
  expect(h["cache-control"]).toContain("no-store");
  // This stack is on http.
  expect(h["strict-transport-security"]).toBeUndefined();
}

test("a page, an error page and an API answer carry the security headers", async ({ request }) => {
  const page = await request.get("/sign-in");
  expect(page.status()).toBe(200);
  expectPageHeaders(page, "no-referrer");
  const again = await request.get("/sign-in");
  expect(again.headers()["content-security-policy"], "a nonce is used once").not.toBe(page.headers()["content-security-policy"]);

  const missing = await request.get("/no-such-page.html");
  expect(missing.status()).toBe(404);
  expectPageHeaders(missing, "same-origin");

  const data = await request.get("/api/projects/shop/requests");
  expect(data.status()).toBe(401);
  expect(data.headers()["content-security-policy"]).toBe(NOTHING);
  expect(data.headers()["x-content-type-options"]).toBe("nosniff");

  for (const [path, status] of [["/api/v1/meta", 200], ["/api/v1/users/me", 401], ["/api/v1/no-such-path", 404]] as const) {
    const res = await request.get(API + path);
    expect(res.status(), path).toBe(status);
    expect(res.headers(), path).toMatchObject({ "content-security-policy": NOTHING, "x-content-type-options": "nosniff", "cache-control": "no-store" });
  }

  const ingest = await request.get(`${API}/v1/health`);
  expect(ingest.headers()["x-content-type-options"]).toBe("nosniff");
  expect(ingest.headers()["content-security-policy"]).toBeUndefined();
});

test("built assets are sent as what they are", async ({ page }) => {
  const script = page.waitForResponse((r) => r.url().includes("/_next/static/") && r.request().resourceType() === "script");
  await page.goto("/sign-in");
  expect((await script).headers()["x-content-type-options"]).toBe("nosniff");
});

/** Opens `/sign-in` with markup an attacker got into it, with or without the policy; whether it ran. */
async function injected(page: Page, policy: boolean): Promise<boolean> {
  await page.route("**/sign-in", async (route) => {
    const res = await route.fetch();
    const headers = res.headers();
    if (!policy) delete headers["content-security-policy"];
    const body = (await res.text()).replace("<body>", `<body><script>window.ran = true</script><img src="/none" onerror="window.ran = true">`);
    await route.fulfill({ response: res, headers, body });
  });
  await page.goto("/sign-in");
  await expect(page.locator("img[src='/none']")).toBeAttached();
  await page.waitForLoadState("networkidle");
  return page.evaluate(() => (window as { ran?: boolean }).ran === true);
}

test("a script injected into a page does not run", async ({ page }) => {
  expect(await injected(page, true)).toBe(false);
});

test("the same script runs without the policy", async ({ page }) => {
  expect(await injected(page, false)).toBe(true);
});

test("another site cannot show the dashboard in a frame", async ({ page, baseURL }) => {
  // Any other origin will do; the API's is one more port of this machine.
  await page.route(`${API}/frame`, (route) => route.fulfill({ contentType: "text/html", body: `<iframe src="${baseURL}/sign-in"></iframe>` }));
  const heading = page.frameLocator("iframe").getByRole("heading", { level: 1 });
  await page.goto(`${API}/frame`);
  await expect.poll(() => page.frames()[1]?.url()).toBe("chrome-error://chromewebdata/");
  await expect(heading).toHaveCount(0);

  // The same frame shows the page when the policy is taken away.
  await page.route("**/sign-in", async (route) => {
    const res = await route.fetch();
    const headers = res.headers();
    delete headers["content-security-policy"];
    await route.fulfill({ response: res, headers });
  });
  await page.goto(`${API}/frame`);
  await expect(heading).toBeVisible();
});
