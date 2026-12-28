// Accessibility and visual pass on every auth screen (#324), against the fake identity: axe finds
// no serious or critical violations in light and dark at 1440 and 390 px, focus moves through the
// page in the order it is read, buttons are 44 px tall on a phone, everything that moves by itself
// holds still under reduced motion, and every screen paints its form without JavaScript.
//
// Screenshots of every screen, theme and width: `AUTH_SHOTS=<dir> pnpm test:e2e:fake auth-a11y`.
import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import { AUTH_SCREENS, type AuthScreen, SIGN_IN, SIGN_UP, VERIFY, atRest, openScreen } from "./auth-screens";

/** Every auth screen, and sign-in with the notices it opens with. */
const SCREENS: AuthScreen[] = [
  ...AUTH_SCREENS,
  { ...SIGN_IN, name: "sign-in-callback-error", path: "/sign-in?error=oauth_identity_taken" },
  { ...SIGN_IN, name: "sign-in-session-expired", path: "/sign-in?reason=session_expired" },
];

const THEMES = ["dark", "light"] as const;
const WIDTHS = [1440, 390] as const;

const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name, exact: true });

async function serious(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    // The feedback widget of `next dev` (app/layout.tsx), not part of the product.
    .exclude("[data-agentation-portal]")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();
  return violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(" ")) }));
}

/**
 * Whether Tab walks the page as it is read: the controls of the top bar, then those of the column
 * from top to bottom (and left to right on one line), with no positive `tabindex`.
 */
async function expectFocusOrder(page: Page, name: string) {
  const order = await page.evaluate(() => {
    const focusable = [...document.querySelectorAll<HTMLElement>(".sx :is(a[href], button, input, select, textarea, [tabindex])")].filter(
      (el) => !el.hasAttribute("disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0,
    );
    // A link that wraps starts where its first line does.
    const column = focusable.filter((el) => el.closest("main")).map((el) => ({ label: el.getAttribute("aria-label") || el.textContent?.trim() || el.id, at: el.getClientRects()[0] }));
    return {
      positive: focusable.filter((el) => el.tabIndex > 0).length,
      inColumn: focusable.map((el) => el.closest("main") !== null),
      backwards: column
        .filter(({ at }, i) => {
          const before = column[i - 1]?.at;
          return before && (at.bottom <= before.top || (at.top < before.bottom && at.left < before.left));
        })
        .map(({ label }) => label),
    };
  });
  expect(order.positive, `${name}: positive tabindex`).toBe(0);
  expect(order.inColumn, `${name}: controls in the column`).toContain(true);
  expect(order.inColumn, `${name}: controls in the top bar`).toContain(false);
  // Every control in the top bar comes before every control in the column.
  expect(order.inColumn.lastIndexOf(false), name).toBeLessThan(order.inColumn.indexOf(true));
  expect(order.backwards, `${name}: controls that Tab reaches out of order`).toEqual([]);
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`axe: no serious violations, ${theme} at ${width} px`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      const shots = process.env.AUTH_SHOTS;
      for (const s of SCREENS) {
        await openScreen(page, s);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        expect(await serious(page), `${s.name} (${theme}, ${width} px)`).toEqual([]);
        if (shots) await page.screenshot({ path: `${shots}/${s.name}-${theme}-${width}.png` });
      }
    });
  }
}

// Welcome sits behind a session, so it is not in SCREENS: sign in through the fake handoff with an
// invitation on offer, then check it with the invitation and with a new organization to name.
test("Welcome: no serious axe violations in light and dark at 1440 and 390 px, focus in reading order", async ({ page }) => {
  test.setTimeout(120_000);
  const res = await fetch(`${process.env.FAKE_IDENTITY_URL ?? "http://localhost:18080"}/__fake/handoff`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      next: "/onboarding/welcome",
      no_orgs: true,
      invitations: [{ org_slug: "globex", org_name: "Globex", role: "admin", invited_by_name: "Olive Owner", projects: ["storefront"] }],
    }),
  });
  const { code } = (await res.json()) as { code: string };
  await page.goto(`/auth/callback?code=${code}`);
  await expect(heading(page, "Join Globex")).toBeVisible({ timeout: 20_000 });

  const check = async (state: string, theme: string, width: number) => {
    await atRest(page);
    expect(await serious(page), `Welcome, ${state} (${theme}, ${width} px)`).toEqual([]);
    await expectFocusOrder(page, `Welcome, ${state}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${state}, ${theme}, ${width} px`).toBeLessThanOrEqual(width);
  };
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await page.evaluate((t) => localStorage.setItem("theme", t), theme);
      await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
      await page.reload();
      await expect(heading(page, "Join Globex")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await check("joining", theme, width);

      // The other choice, with its address field open.
      await page.getByRole("button", { name: "Create a new organization instead" }).click();
      await expect(heading(page, "Name your organization")).toBeVisible();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Address", exact: true })).toBeVisible();
      await check("naming", theme, width);
    }
  }
});

test("tab order follows the page: the top bar, then the form from top to bottom", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const s of SCREENS) {
    await openScreen(page, s);
    await expectFocusOrder(page, s.name);
  }
});

test("sign-in tab order: the email, Continue, the other ways in, then a new account", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openScreen(page, SIGN_IN);
  await expect(page.getByLabel("Work email")).toBeFocused();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  for (const next of [
    page.getByRole("button", { name: "Continue", exact: true }),
    page.getByRole("button", { name: "Sign in with a passkey" }),
    page.getByRole("link", { name: "Continue with Google" }),
    page.getByRole("link", { name: "Create an account" }),
  ]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  // No session-length checkbox anywhere on the page.
  await expect(page.getByRole("checkbox", { name: /Keep me signed in/ })).toHaveCount(0);
});

test("sign-in: a passkey autofill that cannot start says nothing", async ({ page }) => {
  await page.route("**/api/auth/passkeys/login/options", (route) => route.fulfill({ status: 503, json: { ok: false, code: "unavailable" } }));
  await openScreen(page, SIGN_IN);
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeEnabled();
  await expect(page.locator(".ob-err")).toHaveCount(0);
  await expect(page.locator(".ob-notice")).toHaveCount(0);
});

test("errors are tied to their field with aria-invalid and aria-describedby", async ({ page }) => {
  await openScreen(page, SIGN_UP);
  const firstName = page.getByLabel("First name");
  const field = page.getByLabel("Work email");
  await field.fill("not-an-email");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(/Enter a work email/);
  await expect(firstName).toHaveAttribute("aria-invalid", "true");
  await expect(firstName).toHaveAccessibleDescription("Enter your first name.");
  await expect(firstName).toBeFocused();

  await openScreen(page, SIGN_IN);
  await page.getByLabel("Work email").fill("nope");
  await page.getByLabel("Work email").blur();
  await expect(page.getByLabel("Work email")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Work email")).toHaveAccessibleDescription(/Enter a work email/);
});

// The email is checked when its field is left, and its error pushes everything under it down.
const WRONG_EMAIL: (AuthScreen & { typed?: string; link: string; opens: string })[] = [
  { ...SIGN_IN, typed: "nope", link: "Create an account", opens: "Create your account" },
  // Nothing typed: the empty field has the focus from the start.
  { name: "recovery", path: "/auth/recovery", title: "Lost your device?", link: "sign in", opens: "Sign in to APILens" },
  { name: "magic-link-problem", path: "/verify?token=ml_unknown", title: /^(Link expired|We couldn’t sign you in)$/, link: "sign in", opens: "Sign in to APILens" },
];
for (const s of WRONG_EMAIL) {
  test(`${s.name}: a link under a wrong email opens on the first click`, async ({ page }) => {
    await openScreen(page, s);
    await expect(page.getByLabel("Work email")).toBeFocused();
    if (s.typed) await page.getByLabel("Work email").fill(s.typed);
    await page.getByRole("link", { name: s.link, exact: true }).click();
    await expect(heading(page, s.opens)).toBeVisible();
  });
}

test("buttons are at least 44 px tall at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const s of SCREENS) {
    await openScreen(page, s);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".sx .ah-btn, .ob-notice-x")]
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => ({ text: el.textContent?.trim() || el.getAttribute("aria-label"), h: el.getBoundingClientRect().height, w: el.getBoundingClientRect().width }))
        .filter((b) => b.h < 44 || b.w < 44),
    );
    expect(small, s.name).toEqual([]);
    // No horizontal scroll on a phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth), s.name).toBeLessThanOrEqual(390);
  }
});

test("reduced motion stills the code-box cursor, the loading rings and the frame around them", async ({ browser }) => {
  const animations = async (reducedMotion: "reduce" | "no-preference") => {
    const ctx = await browser.newContext({ reducedMotion });
    const page = await ctx.newPage();
    // Never answered, so the button and the frame stay busy.
    await page.route("**/api/auth/email/verify", () => {});
    await openScreen(page, VERIFY);
    await expect(page.getByLabel("6-digit code")).toBeFocused();
    const cursor = await page.locator(".ob-code6 span.cur").evaluate((el) => getComputedStyle(el, "::after").animationName);
    await page.getByLabel("6-digit code").fill("123456");
    await expect(page.locator(".sx-actions .sx-spin")).toBeVisible();
    const names = await page.evaluate(() => {
      const name = (sel: string, pseudo?: string) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el, pseudo).animationName : "missing";
      };
      const busy = { spinner: name(".sx-actions .sx-spin"), bar: name(".sx-bar.on", "::after"), glow: name(".sx-glow") };
      // The ring other buttons turn into while they load ("Send a new link", Welcome's).
      document.querySelector(".sx-actions .ah-btn")?.classList.add("is-loading");
      return { ...busy, ring: name(".sx-actions .ah-btn.is-loading", "::after") };
    });
    await ctx.close();
    return { cursor, ...names };
  };
  expect(await animations("no-preference")).toEqual({ cursor: "obBlink", spinner: "obSpin", bar: "sxBar", glow: "sxBreathe", ring: "obSpin" });
  expect(await animations("reduce")).toEqual({ cursor: "none", spinner: "none", bar: "none", glow: "none", ring: "none" });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("every screen paints its heading and form on first load", async ({ page }) => {
    for (const s of SCREENS) {
      await page.goto(s.path);
      await expect(heading(page, s.served ?? s.title), s.name).toBeVisible();
      // In place of the loading skeleton, not under it.
      await expect(page.locator(".sx--loading"), s.name).toBeHidden();
    }
    await page.goto("/sign-in");
    await expect(page.getByLabel("Work email")).toBeVisible();
    await page.goto("/sign-up");
    await expect(page.getByLabel("First name")).toBeVisible();
    await expect(page.getByLabel("Work email")).toBeVisible();
    await page.goto(VERIFY.path);
    await expect(page.getByLabel("6-digit code")).toBeAttached();
    await page.goto("/auth/2fa");
    await expect(page.getByLabel("6-digit code")).toBeAttached();
    await page.goto("/auth/recovery");
    await expect(page.getByLabel("Work email")).toBeVisible();
  });

  test("/verify without an address goes to sign-in on the server", async ({ page }) => {
    await page.goto("/verify?next=%2Fproject%2Facme%2Frequests");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fproject%2Facme%2Frequests$/);
    await expect(heading(page, "Sign in to APILens")).toBeVisible();
  });
});
