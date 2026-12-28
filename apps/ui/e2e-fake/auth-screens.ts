// The auth screens, each by the state it shows, for the specs that walk through all of them
// (onboarding-layout and auth-a11y). A spec adds the states only it needs.
import { type Page, expect } from "@playwright/test";

const EMAIL = "you@example.com";

export interface AuthScreen {
  name: string;
  path: string;
  /** The `h1` that says it has painted. */
  title: string | RegExp;
  /** The `h1` of the page as the server sends it, where JavaScript then goes on to `title`. */
  served?: string;
  /** Opened with a sign-in that waits for its second factor. */
  pending?: true;
}

export const SIGN_IN: AuthScreen = { name: "sign-in", path: "/sign-in", title: "Sign in to APILens" };
export const SIGN_UP: AuthScreen = { name: "sign-up", path: "/sign-up", title: "Create your account" };
export const VERIFY: AuthScreen = {
  name: "verify-sign-in",
  path: `/verify?${new URLSearchParams({ email: EMAIL, flow: "signin" })}`,
  title: "Check your email",
};

export const AUTH_SCREENS: AuthScreen[] = [
  SIGN_IN,
  { name: "sign-in-sso", path: "/sign-in-sso", title: "Sign in with SSO" },
  SIGN_UP,
  VERIFY,
  { name: "verify-sign-up", path: `/verify?${new URLSearchParams({ email: EMAIL, flow: "signup", retry_after: "30" })}`, title: "Check your email" },
  {
    name: "magic-link-problem",
    path: `/verify?${new URLSearchParams({ token: "ml_unknown", email: EMAIL })}`,
    title: /^(Link expired|We couldn’t sign you in)$/,
    served: "Signing you in",
  },
  { name: "two-factor", path: "/auth/2fa", title: "2-step verification", pending: true },
  { name: "two-factor-timed-out", path: "/auth/2fa", title: "This sign-in timed out", served: "2-step verification" },
  { name: "recovery", path: `/auth/recovery?${new URLSearchParams({ email: EMAIL })}`, title: "Lost your device?" },
  { name: "recovery-status", path: "/auth/recovery/status?token=rc_unknown", title: /^(Link not valid|We couldn’t load this request)$/ },
  { name: "recovery-cancel", path: "/auth/recovery/cancel?token=rc_unknown", title: /^(Link not valid|We couldn’t load this request)$/ },
];

const TWO_FACTOR_STATUS = "**/api/auth/2fa/status";
/** A pending sign-in with everything on offer, the "Trust this browser" box included. */
const PENDING = { ok: true, next: "/", status: "active", attempts_left: 5, expires_in: 300, trust_allowed: true };

/** Opens a screen and waits until it rests, so it can be measured and checked. */
export async function openScreen(page: Page, s: AuthScreen) {
  await page.unroute(TWO_FACTOR_STATUS);
  if (s.pending) await page.route(TWO_FACTOR_STATUS, (route) => route.fulfill({ json: PENDING }));
  await page.goto(s.path);
  await expect(page.getByRole("heading", { level: 1, name: s.title, exact: true })).toBeVisible();
  await atRest(page);
}

/** Waits for whatever the screen asks on load, and for its column to finish fading in. */
export async function atRest(page: Page) {
  // When the stored theme is not the system's, React can show the page while the copy that the server
  // streamed is still in the document, hidden. It goes a moment after the document has loaded.
  await page.waitForLoadState();
  await expect(page.locator(".sx")).toHaveCount(1);
  await expect(page.locator(".sx")).not.toHaveClass(/is-busy/);
  await page.locator(".sx-col").evaluate(async (col) => {
    await Promise.allSettled(col.getAnimations().map((a) => a.finished));
  });
}
