// Runs before every request (Next 16 `proxy`, formerly middleware): the auth gate, and the browser
// security headers of whatever is answered (`lib/security-headers.ts`). The gate decrypts the
// session cookie each time: a cookie that is merely present but stale, tampered or malformed
// counts as signed out. Routing rules live in `lib/auth-gate.ts`.
import { type NextRequest, NextResponse } from "next/server";
import { REFRESH_HEADER, decide } from "./lib/auth-gate";
import { cspExtraHosts, env } from "./lib/env";
import { PATH_HEADER } from "./lib/project-redirect";
import { movedSectionHref } from "./lib/project-settings";
import { legacyRedirect } from "./lib/routes";
import { NONCE_HEADER, createNonce, securityHeaders } from "./lib/security-headers";
import { SESSION_COOKIE_NAME, open } from "./lib/session-edge";

/** Static files, and unknown addresses that look like one (answered with the 404 page). */
const FILE_PATH = /\.[A-Za-z0-9]+$/;

const dev = process.env.NODE_ENV === "development";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const nonce = createNonce();
  const security = securityHeaders({ pathname, nonce, dev, urls: env(), extraHosts: cspExtraHosts() });

  // The page renders with this request's nonce: Next takes it from the policy, the root layout
  // from its own header. Both replace any copy the client sent.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", security["Content-Security-Policy"]);
  headers.set(NONCE_HEADER, nonce);

  const response = FILE_PATH.test(pathname) ? NextResponse.next({ request: { headers } }) : await gate(request, headers);
  for (const [name, value] of Object.entries(security)) response.headers.set(name, value);
  return response;
}

/** What to do with a request that is not for a file; `headers` are the ones a page will see. */
async function gate(request: NextRequest, headers: Headers): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  // The old URL scheme (`/<slug>/...`, `/orgs/<slug>/settings/...`) moved for good (lib/routes.ts),
  // and so did the settings sections that are now part of another one (lib/project-settings.ts).
  const moved = legacyRedirect(pathname, search) ?? movedSectionHref(pathname, search);
  if (moved) return NextResponse.redirect(new URL(moved, request.url), 308);

  const cookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = cookie ? await open(cookie) : null;

  const decision = decide({
    pathname,
    search,
    session,
    nowSeconds: Math.floor(Date.now() / 1000),
    dev,
    method: request.method,
  });

  let response: NextResponse;
  if (decision.action === "redirect") {
    // 302 (not Next's default 307): the target is always fetched with GET.
    response = NextResponse.redirect(new URL(decision.location, request.url), 302);
  } else if (decision.action === "unauthorized") {
    response = NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  } else {
    // Only the gate may set the refresh hint: drop any client-supplied copy.
    headers.delete(REFRESH_HEADER);
    if (decision.refresh) headers.set(REFRESH_HEADER, "1");
    // The path for `[project]/layout.tsx`, which redirects a renamed project's old slug (#821).
    const query = new URLSearchParams(search);
    query.delete("_rsc");
    headers.set(PATH_HEADER, query.size > 0 ? `${pathname}?${query}` : pathname);
    response = NextResponse.next({ request: { headers } });
  }

  // A cookie that failed to open is useless; clear it so the browser stops sending it.
  if (cookie && !session) response.cookies.delete(SESSION_COOKIE_NAME);
  return response;
}

export const config = {
  // Everything except the built assets, whose headers next.config.ts sets.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
