// Server-only runtime configuration for the UI.
//
// Variables are read and validated on first use, never at import time, so
// `next build` succeeds without them: the same image is promoted to every
// environment and configured only when it starts. Importing this module from
// a Client Component is a build error (`server-only`), which keeps
// SESSION_SECRET out of the browser bundle.
import "server-only";

export interface ServerEnv {
  /** Base URL of the APILens backend (identity + dashboard API), no trailing slash. */
  apiUrl: string;
  /** Key that encrypts the httpOnly session cookie (at least 32 characters). */
  sessionSecret: string;
  /** Public origin users reach the UI at, no trailing slash (links, redirects, cookie scope). */
  publicUrl: string;
  /**
   * Base URL browsers reach the APILens API at, no trailing slash: the social sign-in buttons
   * navigate there (`/api/v1/auth/oauth/{provider}/start`). Defaults to {@link apiUrl}, which is
   * only right when that address is public too.
   */
  publicApiUrl: string;
  /**
   * The API address in the instructions for AI agents (`APILENS_PUBLIC_API_URL`), no trailing
   * slash. Empty when unset, and the dialog says so: {@link apiUrl} may be a host name that only
   * the web service resolves.
   */
  agentApiUrl: string;
  /**
   * Public base URL the SDKs send events to (the edge, port 8080), no
   * trailing slash: the install snippets use it. Empty when unset, and the pages say so: guessing
   * an address would print snippets that send data to the wrong place.
   */
  publicIngestUrl: string;
}

export const SESSION_SECRET_MIN_LENGTH = 32;

/** Thrown when a required variable is missing or malformed. Names the variable. */
export class EnvError extends Error {
  readonly variable: string;

  constructor(variable: string, problem: string) {
    super(`Invalid environment: ${variable} ${problem} (see apps/ui/README.md).`);
    this.name = "EnvError";
    this.variable = variable;
  }
}

type Source = Record<string, string | undefined>;

function required(source: Source, name: string): string {
  const value = source[name]?.trim();
  if (!value) throw new EnvError(name, "is not set");
  return value;
}

function httpUrl(source: Source, name: string): string {
  const raw = required(source, name);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EnvError(name, `must be an absolute URL, got "${raw}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EnvError(name, `must use http or https, got "${url.protocol}"`);
  }
  if (url.search || url.hash) {
    throw new EnvError(name, "must not contain a query string or fragment");
  }
  return url.href.replace(/\/+$/, "");
}

/** Parses and validates a variable source. Exported for tests; use {@link env} in app code. */
export function parseEnv(source: Source): ServerEnv {
  const apiUrl = httpUrl(source, "APILENS_API_URL");
  const sessionSecret = required(source, "SESSION_SECRET");
  if (sessionSecret.length < SESSION_SECRET_MIN_LENGTH) {
    throw new EnvError(
      "SESSION_SECRET",
      `must be at least ${SESSION_SECRET_MIN_LENGTH} characters (generate one with: openssl rand -hex 32)`,
    );
  }
  const publicUrl = httpUrl(source, "APILENS_PUBLIC_URL");
  const agentApiUrl = source.APILENS_PUBLIC_API_URL?.trim() ? httpUrl(source, "APILENS_PUBLIC_API_URL") : "";
  const publicApiUrl = agentApiUrl || apiUrl;
  const publicIngestUrl = source.APILENS_PUBLIC_INGEST_URL?.trim() ? httpUrl(source, "APILENS_PUBLIC_INGEST_URL") : "";
  return { apiUrl, sessionSecret, publicUrl, publicApiUrl, agentApiUrl, publicIngestUrl };
}

let cached: ServerEnv | undefined;

/** The validated server configuration. Reads process.env once, on first call. */
export function env(): ServerEnv {
  cached ??= Object.freeze(parseEnv(process.env));
  return cached;
}

/** `https://host`, `https://*.host` or `http://host:port`: what a policy accepts as another host. */
const ORIGIN = /^https?:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?\/?$/i;

/**
 * `APILENS_CSP_EXTRA_HOSTS`: other origins the dashboard's pages may load images and fonts from
 * and send requests to, separated by spaces or commas. Never scripts (`lib/security-headers.ts`).
 */
export function cspExtraHosts(source: Source = process.env): string[] {
  const hosts = (source.APILENS_CSP_EXTRA_HOSTS ?? "").split(/[\s,]+/).filter(Boolean);
  const bad = hosts.find((h) => !ORIGIN.test(h));
  if (bad !== undefined) {
    throw new EnvError("APILENS_CSP_EXTRA_HOSTS", `must list origins such as https://avatars.example.com, got "${bad}"`);
  }
  return hosts;
}
