// The endpoint page (#593) is gone: endpoints open in Explore (traffic.spec.ts, drill-down.spec.ts).
// An old link to it must still answer, and say so.
import { expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";

test("an old endpoint link answers with the not-found page", async ({ page }) => {
  const res = await fetch(`${IDENTITY}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: "/project/shop/traffic" }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await page.waitForURL((url) => url.pathname === "/project/shop/traffic");
  const answer = await page.goto("/project/shop/endpoints/GET/%2Forders%2F%7Bid%7D?range=24h");
  expect(answer?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "That page doesn’t exist." })).toBeVisible();
});
