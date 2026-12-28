// Alignment pass on the auth and onboarding screens: a top bar on the page's gutters, then one 384px
// column in the middle of the page, whose every full-width control shares the column's two edges
// exactly. Geometry is measured, not eyeballed — a stray margin or padding on one control shows up
// here as a sub-pixel edge mismatch. The numbers are the scale in components/onboarding/ob.css.
import { type Locator, type Page, expect, test } from "@playwright/test";
import { AUTH_SCREENS, SIGN_IN, VERIFY, atRest, openScreen } from "./auth-screens";

/**
 * Controls meant to span the column. Each must match its left and right edges. The first and last
 * name share a line, so there it is the pair that spans it.
 */
const FULL_WIDTH = [".ob-in:not(.sx-row2 .ob-in)", ".sx-row2", ".ah-btn--primary", ".ah-btn--secondary", ".ob-or", ".ob-code6", ".ob-notice", ".ob-note"];

async function box(where: Locator) {
  const b = await where.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

const centre = (b: { x: number; width: number }) => b.x + b.width / 2;

/** Both edges of `b` on the column's, to the pixel. */
function expectEdges(b: { x: number; width: number }, col: { x: number; width: number }, what: string) {
  expect(Math.abs(b.x - col.x), `${what} left edge`).toBeLessThanOrEqual(1);
  expect(Math.abs(b.x + b.width - (col.x + col.width)), `${what} right edge`).toBeLessThanOrEqual(1);
}

/** The column is 384px wide, in the middle of the page, with its heading ranged left. */
async function expectColumn(page: Page, name: string) {
  const col = await box(page.locator(".sx-col"));
  expect(Math.round(col.width), `${name} column width`).toBe(384);
  expect(Math.abs(centre(col) - centre(await box(page.locator(".sx-stage")))), `${name} column off the page's centre`).toBeLessThanOrEqual(1);
  for (const sel of [".sx-h", ".sx-p"]) {
    await expect(page.locator(sel)).toHaveCSS("text-align", /^(start|left)$/);
    expectEdges(await box(page.locator(sel)), col, `${name} ${sel}`);
  }
  return col;
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("onboarding alignment", () => {
  for (const s of AUTH_SCREENS) {
    test(`${s.name}: the column is centred and every full-width control shares its edges`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openScreen(page, s);
      const col = await expectColumn(page, s.name);

      // Every full-width control starts and ends on the column's edges.
      let measured = 0;
      for (const sel of FULL_WIDTH) {
        const all = page.locator(`.sx-col ${sel}`);
        for (let i = 0; i < (await all.count()); i++) {
          const el = all.nth(i);
          if (!(await el.isVisible())) continue;
          expectEdges(await box(el), col, `${s.name} ${sel}[${i}]`);
          measured++;
        }
      }
      expect(measured, `${s.name} has no full-width control`).toBeGreaterThan(0);
    });
  }

  // The heading block has to breathe: nothing but space separates the lead from the first control,
  // and every screen reaches that control by a different route.
  for (const s of AUTH_SCREENS) {
    test(`${s.name}: the lead is spaced off whatever follows it`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openScreen(page, s);

      const gaps = await page.evaluate(() => {
        const rect = (sel: string) => document.querySelector(sel)?.getBoundingClientRect();
        const heading = rect(".sx-h");
        const lead = rect(".sx-p");
        const account = rect(".sx-acct");
        // The next block that paints, in the form or under it — not into it: a <form>'s own label
        // is part of the form, not part of the gap.
        const next = [...document.querySelectorAll(".sx-body > *, .sx-actions > *")].map((el) => el.getBoundingClientRect()).find((r) => r.height > 0);
        if (!heading || !lead || !next) return null;
        return {
          lead: Math.round(lead.top - heading.bottom),
          account: account ? Math.round(account.top - lead.bottom) : null,
          form: Math.round(next.top - (account ?? lead).bottom),
        };
      });

      expect(gaps, `${s.name} has no element after the lead`).not.toBeNull();
      expect(gaps?.lead, `${s.name} gap over the lead`).toBe(8);
      expect(gaps?.account ?? 16, `${s.name} gap over the account`).toBe(16);
      expect(gaps?.form, `${s.name} gap under the heading block`).toBe(32);
    });
  }

  test("sign-in: the top bar spans the window with the logo on the gutter, and the column follows it down to a phone", async ({ page }) => {
    for (const { width, bar, gutter, column } of [
      { width: 1440, bar: 64, gutter: 32, column: 384 },
      { width: 390, bar: 56, gutter: 20, column: 350 },
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await openScreen(page, SIGN_IN);
      expect(await box(page.locator(".sx-nav")), `top bar at ${width}px`).toEqual({ x: 0, y: 0, width, height: bar });
      expect(Math.abs((await box(page.locator(".sx-logo"))).x - gutter), `logo off the gutter at ${width}px`).toBeLessThanOrEqual(1);
      const col = await box(page.locator(".sx-col"));
      expect(Math.round(col.width), `column at ${width}px`).toBe(column);
      expect(col.y, `column under the top bar at ${width}px`).toBeGreaterThan(bar);
    }
  });

  test("the control scale: 40px fields, 36px buttons, 56px code boxes across the column", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openScreen(page, SIGN_IN);

    expect(Math.round((await box(page.locator(".sx .ob-in"))).height), "email field").toBe(40);
    const buttons = page.locator(".sx-actions .ah-btn");
    await expect(buttons).toHaveText(["Continue", "Sign in with a passkey", "Continue with Google"]);
    for (let i = 0; i < (await buttons.count()); i++) {
      expect(Math.round((await box(buttons.nth(i))).height), `button ${i}`).toBe(36);
    }
    await expect(page.locator(".ob-badge")).toHaveCount(0);

    // Six equal boxes, 8px apart, from one edge of the column to the other.
    await openScreen(page, VERIFY);
    const col = await box(page.locator(".sx-col"));
    const cells = page.locator(".ob-code6 span");
    await expect(cells).toHaveCount(6);
    for (let i = 0; i < 6; i++) {
      const cell = await box(cells.nth(i));
      const width = (col.width - 5 * 8) / 6;
      expect(Math.round(cell.height), `code box ${i} height`).toBe(56);
      expect(Math.abs(cell.width - width), `code box ${i} width`).toBeLessThanOrEqual(1);
      expect(Math.abs(cell.x - (col.x + i * (width + 8))), `code box ${i} left edge`).toBeLessThanOrEqual(1);
    }
  });

  // Welcome sits behind a session. Its cards and fields have to line up with each other, not just
  // with the column.
  test.describe("welcome", () => {
    const IDENTITY = process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080";
    const INVITATIONS = [
      { org_slug: "globex", org_name: "Globex", role: "admin", projects: ["storefront"] },
      { org_slug: "hooli", org_name: "Hooli", role: "member", projects: ["nucleus"] },
    ];
    const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });

    async function signIn(page: Page, title: string, invitations: unknown[] = []) {
      const res = await fetch(`${IDENTITY}/__fake/handoff`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ next: "/onboarding/welcome", no_orgs: true, invitations }),
      });
      const { code } = (await res.json()) as { code: string };
      await page.goto(`/auth/callback?code=${code}`);
      await expect(heading(page, title)).toBeVisible({ timeout: 20_000 });
      await atRest(page);
    }

    test("the same column: 384px, centred and ranged left", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signIn(page, "Name your organization");
      const col = await expectColumn(page, "welcome");
      expectEdges(await box(page.locator(".sx .ob-in")), col, "name field");
      expectEdges(await box(page.locator(".sx-actions .ah-btn--primary")), col, "action");
      await expect(page.locator(".ob-badge")).toHaveCount(0);
    });

    test("the organization cards and the action share the column's edges", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signIn(page, "Join your team", INVITATIONS);
      const col = await expectColumn(page, "welcome");
      const list = await box(page.locator(".sx-choose"));
      expectEdges(list, col, "organization list");
      expectEdges(await box(page.locator(".sx-actions .ah-btn--primary")), col, "action");

      // Every organization card is the same width and starts on the same line.
      const picks = page.getByTestId("welcome-org");
      await expect(picks).toHaveCount(INVITATIONS.length);
      const first = await box(picks.first());
      for (let i = 0; i < INVITATIONS.length; i++) {
        const b = await box(picks.nth(i));
        expectEdges(b, list, `card ${i}`);
        expect(Math.abs(b.x - first.x), `card ${i} left edge`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(b.width - first.width), `card ${i} width`).toBeLessThanOrEqual(0.5);
      }
    });

    test("no sideways scroll at 390px, joining or naming a new organization", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await signIn(page, "Join your team", INVITATIONS);
      expect(await overflow(page), "joining").toBeLessThanOrEqual(0);
      await page.getByRole("button", { name: "Create a new organization instead" }).click();
      await expect(heading(page, "Name your organization")).toBeVisible();
      expect(await overflow(page), "naming").toBeLessThanOrEqual(0);
    });
  });

  for (const width of [1440, 1024, 390]) {
    test(`no screen scrolls sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const s of AUTH_SCREENS) {
        await openScreen(page, s);
        const over = await overflow(page);
        expect(over, `${s.name} overflows by ${over}px`).toBeLessThanOrEqual(0);
      }
    });
  }
});
