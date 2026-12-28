// Changes (#597) became Deploys, then Releases, which this version does not have. Old links to
// either must still answer, and say that the page is gone.
import { expect, test } from "@playwright/test";

const IDENTITY = "http://localhost:18080";

for (const old of ["changes", "deploys"]) {
  test(`an old ${old} link answers with the not-found page`, async ({ page }) => {
    const res = await fetch(`${IDENTITY}/__fake/handoff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ next: "/project/shop/traffic" }),
    });
    const { code } = (await res.json()) as { code: string };
    await page.goto(`/auth/callback?code=${code}`);
    await page.waitForURL((url) => url.pathname === "/project/shop/traffic");
    // goto waits for the page to finish loading.
    const answer = await page.goto(`/project/shop/${old}`);
    expect(answer?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "That page doesn’t exist." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to your organizations" })).toHaveAttribute("href", "/");
  });
}
