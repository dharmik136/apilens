// An endpoint's settings per app (#593, #600): expected status codes, the slow-request threshold and
// leaving it out of the metrics. Pure helpers for Traffic's row menu and settings dialog, unit-tested
// in endpoint-settings.test.ts.
import type { EndpointSettings, PutEndpointSettingsRequest } from "./identity";

/** Longest route template the API takes. */
const MAX_PATH = 1024;

/** One endpoint: a method and a route template. */
export interface EndpointRef {
  method: string;
  path: string;
}

/** The endpoint named by `method` and `path` (its route template), or null when the API could not answer it. */
export function parseEndpointRef(method: string, path: string): EndpointRef | null {
  if (!/^[A-Za-z]{1,16}$/.test(method)) return null;
  if (!path.startsWith("/") || path.length > MAX_PATH) return null;
  return { method: method.toUpperCase(), path };
}

/** Most expected status codes the API takes. */
export const MAX_EXPECTED = 32;
/** The latency threshold range the API takes, in ms. */
export const MAX_THRESHOLD_MS = 600_000;

/** The settings form as typed: codes and threshold are free text. */
export interface SettingsDraft {
  codes: string;
  threshold: string;
  excluded: boolean;
}

export type SettingsErrors = Partial<Record<"codes" | "threshold", string>>;

export function settingsDraft(s: Pick<EndpointSettings, "expected_status_codes" | "latency_threshold_ms" | "excluded">): SettingsDraft {
  return {
    codes: (s.expected_status_codes ?? []).join(", "),
    threshold: s.latency_threshold_ms === null ? "" : String(s.latency_threshold_ms),
    excluded: s.excluded,
  };
}

/** Checks the form: codes separated by commas or spaces (100 to 599, at most 32), threshold in ms or empty. */
export function checkSettingsDraft(d: SettingsDraft): { ok: true; settings: PutEndpointSettingsRequest } | { ok: false; errors: SettingsErrors } {
  const errors: SettingsErrors = {};
  const tokens = d.codes.split(/[\s,]+/).filter(Boolean);
  const codes: number[] = [];
  for (const t of tokens) {
    const n = /^\d{3}$/.test(t) ? Number(t) : Number.NaN;
    if (!(n >= 100 && n <= 599)) {
      errors.codes = `“${t}” is not a status code. Use codes from 100 to 599, like 404, 409.`;
      break;
    }
    if (!codes.includes(n)) codes.push(n);
  }
  if (!errors.codes && codes.length > MAX_EXPECTED) errors.codes = `Mark at most ${MAX_EXPECTED} status codes as expected.`;
  const raw = d.threshold.trim();
  let threshold: number | null = null;
  if (raw) {
    const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!(n >= 1 && n <= MAX_THRESHOLD_MS)) errors.threshold = `Enter whole milliseconds from 1 to ${MAX_THRESHOLD_MS.toLocaleString("en-US")}, or leave it empty for the app default.`;
    else threshold = n;
  }
  if (errors.codes || errors.threshold) return { ok: false, errors };
  return { ok: true, settings: { expected_status_codes: codes.sort((a, b) => a - b), latency_threshold_ms: threshold, excluded: d.excluded } };
}

/** Re-checks settings coming into the Server Action (a public endpoint). */
export function checkSettings(value: unknown): { ok: true; settings: PutEndpointSettingsRequest } | { ok: false } {
  if (typeof value !== "object" || value === null) return { ok: false };
  const v = value as Record<string, unknown>;
  const codes = v.expected_status_codes;
  const threshold = v.latency_threshold_ms;
  if (typeof v.excluded !== "boolean") return { ok: false };
  if (!Array.isArray(codes) || codes.length > MAX_EXPECTED || !codes.every((c) => Number.isInteger(c) && c >= 100 && c <= 599)) return { ok: false };
  if (threshold !== null && !(Number.isInteger(threshold) && (threshold as number) >= 1 && (threshold as number) <= MAX_THRESHOLD_MS)) return { ok: false };
  return { ok: true, settings: { expected_status_codes: [...new Set(codes as number[])].sort((a, b) => a - b), latency_threshold_ms: threshold as number | null, excluded: v.excluded } };
}

/** A sentence for an API error code when saving settings. */
export function settingsError(code: string): string {
  switch (code) {
    case "forbidden":
      return "Only project admins can change endpoint settings.";
    case "not_found":
      return "This app no longer exists, or you’re no longer a member of its project.";
    case "invalid_request":
    case "validation_failed":
    case "bad_request":
      return "Some values weren’t accepted. Check the status codes and the threshold, and try again.";
    case "authz_unavailable":
    case "network_error":
    case "timeout":
    case "unavailable":
      return "We couldn’t reach APILens. Check your connection and try again.";
    default:
      return "Something went wrong. Try again in a moment.";
  }
}

// The endpoint row menu (#600): one-step changes to saved settings ---------------------------

/** The status code the row menu's "Mark 404 as expected" toggles. */
export const QUICK_EXPECTED = 404;

type SavedSettings = Pick<EndpointSettings, "expected_status_codes" | "latency_threshold_ms" | "excluded">;

/** The settings as the API takes them back, unchanged. */
export function settingsBody(s: SavedSettings): PutEndpointSettingsRequest {
  return { expected_status_codes: [...(s.expected_status_codes ?? [])].sort((a, b) => a - b), latency_threshold_ms: s.latency_threshold_ms, excluded: s.excluded };
}

/** Whether `code` is one of the endpoint's expected status codes. */
export function isExpected(s: SavedSettings, code: number): boolean {
  return (s.expected_status_codes ?? []).includes(code);
}

/** The settings with `code` added to the expected codes, or taken out when it is already there. */
export function toggleExpected(s: SavedSettings, code: number): PutEndpointSettingsRequest {
  const body = settingsBody(s);
  const codes = isExpected(s, code) ? body.expected_status_codes.filter((c) => c !== code) : [...body.expected_status_codes, code];
  return { ...body, expected_status_codes: codes.sort((a, b) => a - b) };
}

/** The settings with the latency threshold typed in `raw` (empty means the app default), or the error to show. */
export function withThreshold(s: SavedSettings, raw: string): { ok: true; settings: PutEndpointSettingsRequest } | { ok: false; error: string } {
  const checked = checkSettingsDraft({ ...settingsDraft(s), threshold: raw });
  if (!checked.ok) return { ok: false, error: checked.errors.threshold ?? checked.errors.codes ?? settingsError("invalid_request") };
  return { ok: true, settings: { ...settingsBody(s), latency_threshold_ms: checked.settings.latency_threshold_ms } };
}

/** A sentence for an API error code when the row menu reads an endpoint's settings. */
export function loadSettingsError(code: string): string {
  if (code === "forbidden" || code === "invalid_request" || code === "validation_failed" || code === "bad_request") {
    return "We couldn’t load this endpoint’s settings just now. Try again in a moment.";
  }
  return settingsError(code);
}

/** The threshold as the row menu shows it: `250 ms`, or `App default`. */
export function thresholdText(ms: number | null): string {
  return ms === null ? "App default" : `${ms.toLocaleString("en-US")} ms`;
}
