// The Errors page's Issues (Incidents ticket 11): exceptions grouped by Fingerprint. Pure helpers
// (URL state, labels), unit-tested in issues.test.ts.
import { isAppId } from "./capture-policy";
import { windowAround } from "./explore-detail";
import { type Cond, exploreUrl, makeCond } from "./explore-query";
import type { IssueEnvironment, IssueRange, IssueSample, IssueSummary, PerformanceDetector, PerformanceEvidence } from "./identity";
import { projectHref } from "./routes";
import { ENV_ALL } from "./scope-defaults";

export const ISSUE_RANGES: readonly IssueRange[] = ["1h", "6h", "24h", "7d", "30d"];
export const ISSUE_RANGE_LABEL: Record<IssueRange, string> = { "1h": "1 hour", "6h": "6 hours", "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
export const DEFAULT_ISSUE_RANGE: IssueRange = "7d";

export const ISSUE_STATUSES = ["unresolved", "resolved", "ignored"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export const ISSUE_SORTS = ["last_seen", "occurrences"] as const;
export type IssueSort = (typeof ISSUE_SORTS)[number];

export const ISSUE_SOURCES = ["exception", "response", "performance"] as const;
export type IssueSource = (typeof ISSUE_SOURCES)[number];
export const ISSUE_SOURCE_LABEL: Record<IssueSource, string> = { exception: "Exceptions", response: "Error responses", performance: "Performance" };

/** What each performance detector finds, as people read it (ADR 0018). */
export const DETECTOR_LABEL: Record<PerformanceDetector, string> = {
  n_plus_one_query: "N+1 query",
  slow_query: "Slow query",
  repeated_http_call: "Repeated outbound call",
};

/** A detector's label; one this build does not know reads as a performance issue. */
export function detectorLabel(detector: string | undefined): string {
  return DETECTOR_LABEL[detector as PerformanceDetector] ?? "Performance issue";
}

/** The header's kind of an Issue: `Exception`, `Error response 412`, or a performance Issue's detector. */
export function issueKind(i: Pick<IssueSummary, "source" | "status_code" | "detector">): string {
  if (i.source === "performance") return detectorLabel(i.detector);
  if (i.source === "response") return `Error response${i.status_code ? ` ${i.status_code}` : ""}`;
  return "Exception";
}

/** Said wherever a performance Issue's count shows: it is a count of stored traces, not of all traffic. */
export const PERFORMANCE_COUNT_NOTE = "Occurrences are counted in stored traces only. Traces that were sampled out are not looked at, so the real number can be higher.";

/** `12 calls`, `1 call`: how often the offender ran in one trace. */
export function callsText(calls: number): string {
  return `${calls.toLocaleString("en-US")} ${calls === 1 ? "call" : "calls"}`;
}

export type IssueState = "new" | "ongoing" | "regressed" | "resolved" | "archived";
export const ISSUE_STATE_LABEL: Record<IssueState, string> = { new: "New", ongoing: "Ongoing", regressed: "Regressed", resolved: "Resolved", archived: "Archived" };
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Where an Issue stands, as one word: Resolved or Archived by its status, else Regressed when it came back, New for its first week, then Ongoing. */
export function issueState(i: Pick<IssueSummary, "status" | "regressed" | "first_seen">, now: number): IssueState {
  if (i.status === "resolved") return "resolved";
  if (i.status === "ignored") return "archived";
  if (i.regressed) return "regressed";
  return now - Date.parse(i.first_seen) < WEEK_MS ? "new" : "ongoing";
}

/** `RuntimeError: cannot load order 42` as its type and its message, so the type can lead in bold. */
export function splitTitle(title: string): { type: string; message: string } {
  const i = title.indexOf(": ");
  if (i <= 0 || i > 80) return { type: title, message: "" };
  return { type: title.slice(0, i), message: title.slice(i + 2) };
}

export type ServerCaused = "suggested" | "confirmed" | "rejected";

export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = { unresolved: "Unresolved", resolved: "Resolved", ignored: "Archived" };

/** The triage actions an Issue in `status` offers: the button text and the status it moves to. */
export function issueActions(status: IssueStatus): { label: string; to: IssueStatus }[] {
  switch (status) {
    case "unresolved":
      return [{ label: "Resolve", to: "resolved" }, { label: "Archive", to: "ignored" }];
    case "resolved":
      return [{ label: "Unresolve", to: "unresolved" }, { label: "Archive", to: "ignored" }];
    case "ignored":
      return [{ label: "Unarchive", to: "unresolved" }];
  }
}

/** Confirm or reject: what a 4xx response Issue offers by its server-caused state; nothing for exceptions and 5xx responses. */
export function serverCausedActions(i: Pick<IssueSummary, "source" | "status_code" | "server_caused">): { label: string; to: "confirmed" | "rejected" }[] {
  if (i.source !== "response" || !i.server_caused || (i.status_code ?? 0) >= 500) return [];
  const confirm = { label: "Confirm server-caused", to: "confirmed" } as const;
  const reject = { label: "Reject server-caused", to: "rejected" } as const;
  return i.server_caused === "confirmed" ? [reject] : i.server_caused === "rejected" ? [confirm] : [confirm, reject];
}

/** The badge text of a 4xx response Issue's server-caused state. */
export function serverCausedLabel(s: ServerCaused): string {
  return s === "suggested" ? "Server-caused (suggested)" : s === "confirmed" ? "Server-caused" : "Client error";
}

/** Who resolved or ignored an Issue and when, by the Issue's current status; null for an unresolved one. */
export function issueHistory(i: Pick<IssueSummary, "status" | "resolved_at" | "resolved_by" | "ignored_at" | "ignored_by">): { who: string; at: string } | null {
  if (i.status === "resolved" && i.resolved_at) return { who: i.resolved_by === "system" ? "the system, after 14 days without an occurrence" : (i.resolved_by ?? ""), at: i.resolved_at };
  if (i.status === "ignored" && i.ignored_at) return { who: i.ignored_by ?? "", at: i.ignored_at };
  return null;
}

/** The sentence a failed triage action shows, by error code. */
export function issueActionError(code: string | undefined): string {
  switch (code) {
    case "validation_failed":
      return "Only a 4xx response can be marked as server-caused.";
    case "forbidden":
      return "Only editors and admins can resolve or archive issues.";
    case "not_found":
      return "That issue no longer exists. Reload the page to see the current issues.";
    case "authz_unavailable":
    case "network_error":
    case "timeout":
    case "unavailable":
      return "We couldn’t reach APILens. Check your connection and try again.";
    default:
      return "Something went wrong. Try again in a moment.";
  }
}

/** The most Issues the list asks for: the API's largest page. */
export const ISSUES_LIMIT = 100;

export const ISSUES_LOAD_FAILED = "The issues could not be loaded.";
export const ISSUE_LOAD_FAILED = "This issue could not be loaded.";

/** The list's state, all of it in the URL: `?range=&env=&app=&status=&source=&sort=`. An empty env, app, status or source means all. */
export interface IssuesQuery {
  range: IssueRange;
  env: string;
  app: string;
  status: IssueStatus | "";
  source: IssueSource | "";
  sort: IssueSort;
}

type Raw = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Reads the URL's state; anything unknown falls back to the default. `env=all`, which links from Traffic carry, is every environment. */
export function parseIssuesQuery(raw: Raw): IssuesQuery {
  const range = one(raw.range);
  const status = one(raw.status);
  const sort = one(raw.sort);
  const source = one(raw.source);
  const env = one(raw.env);
  const app = one(raw.app);
  return {
    range: (ISSUE_RANGES as readonly string[]).includes(range) ? (range as IssueRange) : DEFAULT_ISSUE_RANGE,
    env: env === ENV_ALL ? "" : env.slice(0, 64),
    app: isAppId(app) ? app : "",
    status: (ISSUE_STATUSES as readonly string[]).includes(status) ? (status as IssueStatus) : "",
    source: (ISSUE_SOURCES as readonly string[]).includes(source) ? (source as IssueSource) : "",
    sort: (ISSUE_SORTS as readonly string[]).includes(sort) ? (sort as IssueSort) : "last_seen",
  };
}

function search(q: Partial<IssuesQuery>, keep: Partial<IssuesQuery> = {}): string {
  const merged = { ...q, ...keep };
  const p = new URLSearchParams();
  if (merged.range && merged.range !== DEFAULT_ISSUE_RANGE) p.set("range", merged.range);
  if (merged.env) p.set("env", merged.env);
  if (merged.app) p.set("app", merged.app);
  if (merged.status) p.set("status", merged.status);
  if (merged.source) p.set("source", merged.source);
  if (merged.sort && merged.sort !== "last_seen") p.set("sort", merged.sort);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** The Errors list with `change` applied to `q`. */
export function issuesHref(project: string, q: IssuesQuery, change: Partial<IssuesQuery> = {}): string {
  return `${projectHref(project, "errors")}${search(q, change)}`;
}

/** One Issue's page. It keeps the list's state, so the way back opens the same list. */
export function issueHref(project: string, id: string, q: Pick<IssuesQuery, "range" | "env"> & Partial<IssuesQuery>): string {
  return `${projectHref(project, "errors")}/${encodeURIComponent(id)}${search(q)}`;
}

/** `production 12 · staging 3`: the Issue's lifetime occurrences per environment. */
export function environmentsText(envs: readonly IssueEnvironment[]): string {
  return envs.map((e) => `${e.name} ${e.occurrences.toLocaleString("en-US")}`).join(" · ");
}

/** Whether the list is narrowed by anything but its range. */
export function issuesFiltered(q: IssuesQuery): boolean {
  return Boolean(q.env || q.app || q.status || q.source);
}

const conds = (list: (Cond | null)[]): Cond[] => list.filter((c): c is Cond => c !== null);
const envCond = (env: string) => (env ? makeCond("env", "eq", env) : null);

/** Explore reads the last 7 days, so an older event has no page there to link to. */
const inExplore = (timestamp: string, now: number) => now - Date.parse(timestamp) < WEEK_MS;

/** Explore with one example request of an Issue open, five minutes of its environment around it; null when Explore does not have it. */
export function exampleRequestHref(project: string, s: Pick<IssueSample, "timestamp" | "environment" | "request_id">, now: number): string | null {
  if (!s.request_id || !inExplore(s.timestamp, now)) return null;
  return exploreUrl(project, { range: "24h", ...windowAround(s.timestamp, 5), conds: conds([envCond(s.environment)]), id: s.request_id });
}

/** Explore on the requests of one trace, five minutes around `timestamp`; null without a trace or when Explore does not have it. */
export function traceRequestsHref(project: string, s: Pick<IssueSample | PerformanceEvidence, "timestamp" | "environment" | "trace_id">, now: number): string | null {
  if (!s.trace_id || !inExplore(s.timestamp, now)) return null;
  return exploreUrl(project, { range: "24h", ...windowAround(s.timestamp, 5), conds: conds([envCond(s.environment), makeCond("trace_id", "eq", s.trace_id)]) });
}

/** The method and path a response Issue was first seen on (its culprit, `POST /uploads`), or null. */
export function issueEndpoint(i: Pick<IssueSummary, "culprit">): { method: string; path: string } | null {
  const m = /^([A-Z]+) (\/.*)$/.exec(i.culprit);
  return m ? { method: m[1], path: m[2] } : null;
}

/** Explore on a response Issue's requests: its app and status, on the endpoint it was first seen on. Explore reads at most 7 days. */
export function responseRequestsHref(project: string, i: Pick<IssueSummary, "app_id" | "status_code" | "culprit">, q: Pick<IssuesQuery, "range" | "env">): string {
  const at = issueEndpoint(i);
  return exploreUrl(project, {
    range: q.range === "30d" ? "7d" : q.range,
    conds: conds([envCond(q.env), makeCond("app", "eq", i.app_id), i.status_code ? makeCond("status", "eq", String(i.status_code)) : null, at && makeCond("method", "eq", at.method), at && makeCond("path", "eq", at.path)]),
  });
}
