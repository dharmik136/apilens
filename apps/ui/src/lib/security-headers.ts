// The browser security headers of everything the dashboard sends, set in one place by `src/proxy.ts`
// (static assets get theirs from `next.config.ts`).
//
// The dashboard shows text from strangers' traffic: paths, headers, bodies, error messages. React
// escapes it, and this is the second line of defence: a script runs only with the nonce made for
// that one page load, and nothing loads from another host unless `APILENS_CSP_EXTRA_HOSTS` names
// it. When a page needs something new, the browser console names the directive that blocked it.
import { isPublicPath } from "./auth-gate";

/** Request header that hands this page load's nonce to the root layout. Only the proxy sets it. */
export const NONCE_HEADER = "x-nonce";

/** A new nonce: 128 random bits. */
export function createNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

export interface PagePolicyOptions {
  nonce: string;
  /** `next dev`: React's error overlay uses eval, and hot reload adds styles without a nonce. */
  dev: boolean;
  /** Origins that images, fonts and requests may use besides the dashboard's own. */
  extraHosts: readonly string[];
}

/**
 * The Content-Security-Policy of a page. Next reads the nonce out of `script-src` and puts it on
 * the scripts it writes; those may load more (`strict-dynamic`), as Next's chunk loader does.
 */
export function pagePolicy({ nonce, dev, extraHosts }: PagePolicyOptions): string {
  const list = (...sources: (string | false)[]) => sources.filter(Boolean).join(" ");
  return [
    "default-src 'none'",
    list("script-src 'self'", `'nonce-${nonce}'`, "'strict-dynamic'", dev && "'unsafe-eval'"),
    list("style-src 'self'", dev ? "'unsafe-inline'" : `'nonce-${nonce}'`),
    // `style={{ … }}` is a style attribute in the HTML the server sends (bar widths, positions).
    "style-src-attr 'unsafe-inline'",
    // `data:` is the small icons in the stylesheets.
    list("img-src 'self' data:", ...extraHosts),
    list("font-src 'self'", ...extraHosts),
    // In development the Agentation toolbar (app/layout.tsx) talks to its own local server.
    list("connect-src 'self'", dev && "http://localhost:4747", ...extraHosts),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The policy of `/api/*`: data for the pages above, never a page itself, so nothing is allowed. */
export const API_POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Passkeys stay available to the dashboard itself; the other listed features are off. */
const PERMISSIONS_POLICY = [
  "camera=()",
  "geolocation=()",
  "microphone=()",
  "payment=()",
  "usb=()",
  "publickey-credentials-create=(self)",
  "publickey-credentials-get=(self)",
].join(", ");

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Where browsers reach this install; `env()` has all three. */
export interface PublicUrls {
  publicUrl: string;
  publicApiUrl: string;
  /** May be empty: not every install names it. */
  publicIngestUrl: string;
}

/**
 * Whether browsers may be told to use https only for the dashboard's host. They apply it to every
 * port of the host, so not while the API or the ingest address is still plain http there.
 */
export function httpsOnly({ publicUrl, publicApiUrl, publicIngestUrl }: PublicUrls): boolean {
  const { protocol, hostname } = new URL(publicUrl);
  const plain = (url: string) => url.startsWith("http:") && new URL(url).hostname === hostname;
  return protocol === "https:" && !plain(publicApiUrl) && !plain(publicIngestUrl);
}

export interface SecurityHeadersOptions extends PagePolicyOptions {
  pathname: string;
  urls: PublicUrls;
}

/** Every security header of the answer to a request for `pathname`. */
export function securityHeaders({ pathname, urls, ...policy }: SecurityHeadersOptions): Record<string, string> {
  const api = pathname === "/api" || pathname.startsWith("/api/");
  return {
    "Content-Security-Policy": api ? API_POLICY : pagePolicy(policy),
    "X-Content-Type-Options": "nosniff",
    // The address of a signed-out page can hold a one-time sign-in, invitation or unsubscribe
    // token. Next keeps this value over the one a Route Handler sets, so it is the strict one here.
    "Referrer-Policy": isPublicPath(pathname, false) ? "no-referrer" : "same-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    ...(httpsOnly(urls) ? { "Strict-Transport-Security": `max-age=${ONE_YEAR_SECONDS}` } : {}),
  };
}
