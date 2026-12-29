import { describe, expect, it } from "vitest";
import { ISSUE_SOURCE_LABEL, callsText, detectorLabel, environmentsText, exampleRequestHref, issueActions, issueEndpoint, issueHistory, issueHref, issueKind, issueState, issuesFiltered, issuesHref, parseIssuesQuery, responseRequestsHref, serverCausedActions, serverCausedLabel, splitTitle, traceRequestsHref } from "./issues";

describe("parseIssuesQuery", () => {
  it("defaults to the last 7 days, newest first", () => {
    expect(parseIssuesQuery({})).toEqual({ range: "7d", env: "", app: "", status: "", source: "", sort: "last_seen" });
  });

  it("reads what the URL names and ignores what it does not know", () => {
    expect(parseIssuesQuery({ range: "30d", env: "staging", status: "resolved", sort: "occurrences" })).toEqual({
      range: "30d",
      env: "staging",
      app: "",
      status: "resolved",
      source: "",
      sort: "occurrences",
    });
    expect(parseIssuesQuery({ source: "response" }).source).toBe("response");
    expect(parseIssuesQuery({ source: "logs" }).source).toBe("");
    expect(parseIssuesQuery({ range: "2y", status: "open", sort: "x" })).toEqual({ range: "7d", env: "", app: "", status: "", source: "", sort: "last_seen" });
  });
});

describe("the app and environment of the list", () => {
  const app = "11111111-1111-4111-8111-111111111111";
  it("reads env=all, which links from Traffic carry, as every environment", () => {
    expect(parseIssuesQuery({ env: "all" }).env).toBe("");
  });
  it("takes an app by its id and ignores anything else", () => {
    expect(parseIssuesQuery({ app }).app).toBe(app);
    expect(parseIssuesQuery({ app: "storefront" }).app).toBe("");
  });
  it("keeps the app in both pages' links", () => {
    const q = parseIssuesQuery({ app });
    expect(issuesHref("shop", q, { range: "1h" })).toBe(`/project/shop/errors?range=1h&app=${app}`);
    expect(issueHref("shop", "abc", q)).toBe(`/project/shop/errors/abc?app=${app}`);
  });
  it("knows a filtered list from one that only has a range", () => {
    expect(issuesFiltered(parseIssuesQuery({ range: "1h" }))).toBe(false);
    expect(issuesFiltered(parseIssuesQuery({ app }))).toBe(true);
  });
});

describe("hrefs", () => {
  const q = parseIssuesQuery({ env: "staging" });

  it("keeps the list's state and drops the defaults", () => {
    expect(issuesHref("shop", q)).toBe("/project/shop/errors?env=staging");
    expect(issuesHref("shop", q, { range: "24h", status: "unresolved" })).toBe("/project/shop/errors?range=24h&env=staging&status=unresolved");
    expect(issuesHref("shop", parseIssuesQuery({}))).toBe("/project/shop/errors");
  });

  it("opens an issue with the list's range and environment", () => {
    expect(issueHref("shop", "abc", q)).toBe("/project/shop/errors/abc?env=staging");
  });
});

describe("environmentsText", () => {
  it("lists the lifetime counts", () => {
    const e = (name: string, occurrences: number) => ({ name, occurrences, range_occurrences: 0, first_seen: "", last_seen: "" });
    expect(environmentsText([e("production", 1200), e("staging", 3)])).toBe("production 1,200 · staging 3");
  });
});

describe("issueActions", () => {
  it("offers what each status can move to", () => {
    expect(issueActions("unresolved")).toEqual([{ label: "Resolve", to: "resolved" }, { label: "Archive", to: "ignored" }]);
    expect(issueActions("resolved")).toEqual([{ label: "Unresolve", to: "unresolved" }, { label: "Archive", to: "ignored" }]);
    expect(issueActions("ignored")).toEqual([{ label: "Unarchive", to: "unresolved" }]);
  });
});

describe("issueHistory", () => {
  it("names who resolved or ignored an Issue and when", () => {
    expect(issueHistory({ status: "resolved", resolved_at: "2026-12-03T10:00:00Z", resolved_by: "Ed Editor" })).toEqual({ who: "Ed Editor", at: "2026-12-03T10:00:00Z" });
    expect(issueHistory({ status: "ignored", ignored_at: "2026-12-03T11:00:00Z", ignored_by: "Ada Admin" })).toEqual({ who: "Ada Admin", at: "2026-12-03T11:00:00Z" });
  });
  it("says the system resolved an auto-resolved Issue", () => {
    expect(issueHistory({ status: "resolved", resolved_at: "2026-12-03T10:00:00Z", resolved_by: "system" })?.who).toContain("the system");
  });
  it("has none for an unresolved Issue", () => {
    expect(issueHistory({ status: "unresolved" })).toBeNull();
  });
});

describe("issuesHref source", () => {
  it("keeps the source filter in the URL", () => {
    expect(issuesHref("shop", parseIssuesQuery({}), { source: "response" })).toBe("/project/shop/errors?source=response");
  });
});

describe("serverCausedActions", () => {
  const issue = (server_caused?: "suggested" | "confirmed" | "rejected", status_code = 412, source: "exception" | "response" = "response") => ({ source, status_code, server_caused });
  it("offers confirm and reject for a suggested 4xx response Issue", () => {
    expect(serverCausedActions(issue("suggested"))).toEqual([{ label: "Confirm server-caused", to: "confirmed" }, { label: "Reject server-caused", to: "rejected" }]);
  });
  it("offers only the opposite choice once a person chose", () => {
    expect(serverCausedActions(issue("confirmed"))).toEqual([{ label: "Reject server-caused", to: "rejected" }]);
    expect(serverCausedActions(issue("rejected"))).toEqual([{ label: "Confirm server-caused", to: "confirmed" }]);
  });
  it("offers nothing for 5xx responses and exceptions", () => {
    expect(serverCausedActions(issue(undefined, 500))).toEqual([]);
    expect(serverCausedActions(issue(undefined, 0, "exception"))).toEqual([]);
  });
});

describe("serverCausedLabel", () => {
  it("names each state", () => {
    expect(serverCausedLabel("suggested")).toBe("Server-caused (suggested)");
    expect(serverCausedLabel("confirmed")).toBe("Server-caused");
    expect(serverCausedLabel("rejected")).toBe("Client error");
  });
});

describe("performance issues", () => {
  it("takes performance as a source filter", () => {
    expect(parseIssuesQuery({ source: "performance" }).source).toBe("performance");
    expect(issuesHref("shop", parseIssuesQuery({}), { source: "performance" })).toBe("/project/shop/errors?source=performance");
    expect(ISSUE_SOURCE_LABEL.performance).toBe("Performance");
  });
  it("labels each detector", () => {
    expect(detectorLabel("n_plus_one_query")).toBe("N+1 query");
    expect(detectorLabel("slow_query")).toBe("Slow query");
    expect(detectorLabel("repeated_http_call")).toBe("Repeated outbound call");
    expect(detectorLabel("something_new")).toBe("Performance issue");
    expect(detectorLabel(undefined)).toBe("Performance issue");
  });
  it("names an Issue's kind", () => {
    expect(issueKind({ source: "exception", status_code: 0 })).toBe("Exception");
    expect(issueKind({ source: "response", status_code: 412 })).toBe("Error response 412");
    expect(issueKind({ source: "response", status_code: 0 })).toBe("Error response");
    expect(issueKind({ source: "performance", status_code: 0, detector: "slow_query" })).toBe("Slow query");
  });
  it("counts calls", () => {
    expect(callsText(1)).toBe("1 call");
    expect(callsText(1200)).toBe("1,200 calls");
  });
});

describe("issueState", () => {
  const now = Date.parse("2026-12-20T00:00:00Z");
  const at = (over: object) => issueState({ status: "unresolved", regressed: false, first_seen: "2026-12-01T00:00:00Z", ...over }, now);
  it("reads the status first, then a regression, then the age", () => {
    expect(at({ status: "resolved", regressed: true })).toBe("resolved");
    expect(at({ status: "ignored" })).toBe("archived");
    expect(at({ regressed: true })).toBe("regressed");
    expect(at({ first_seen: "2026-12-14T00:00:01Z" })).toBe("new");
    expect(at({})).toBe("ongoing");
  });
});

describe("splitTitle", () => {
  it("splits the type from the message at the first colon", () => {
    expect(splitTitle("KeyError: order: 42")).toEqual({ type: "KeyError", message: "order: 42" });
    expect(splitTitle("412 Insufficient disk space")).toEqual({ type: "412 Insufficient disk space", message: "" });
  });
});

describe("links to Explore", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  const sample = { timestamp: "2026-12-20T10:00:00Z", environment: "production", request_id: "abc", trace_id: "0af7651916cd43dd8448eb211c80319c" };
  const params = (href: string | null) => {
    const url = new URL(href ?? "", "http://x");
    expect(url.pathname).toBe("/project/shop/explore");
    return url.searchParams;
  };
  it("opens an example request, five minutes around it", () => {
    const p = params(exampleRequestHref("shop", sample, now));
    expect(p.get("id")).toBe("abc");
    expect(p.get("from")).toContain("09:55:00");
    expect(p.get("to")).toContain("10:05:00");
  });
  it("finds a trace's requests", () => {
    expect(decodeURIComponent(traceRequestsHref("shop", sample, now) ?? "")).toContain(`trace_id:eq:${sample.trace_id}`);
  });
  it("links nothing Explore does not have: no request, no trace, older than 7 days", () => {
    expect(exampleRequestHref("shop", { ...sample, request_id: "" }, now)).toBeNull();
    expect(traceRequestsHref("shop", { ...sample, trace_id: "" }, now)).toBeNull();
    const old = { ...sample, timestamp: "2026-12-10T10:00:00Z" };
    expect(exampleRequestHref("shop", old, now)).toBeNull();
    expect(traceRequestsHref("shop", old, now)).toBeNull();
  });
  it("finds a response Issue's requests by app, status and endpoint, over 7 days at most", () => {
    const app = "11111111-1111-4111-8111-111111111111";
    const href = decodeURIComponent(responseRequestsHref("shop", { app_id: app, status_code: 412, culprit: "POST /uploads/{id}" }, { range: "30d", env: "" }));
    for (const cond of [`app:eq:${app}`, "status:eq:412", "method:eq:POST", "path:eq:/uploads/{id}"]) expect(href).toContain(cond);
    expect(href).toContain("7d");
    expect(href).not.toContain("30d");
  });
  it("reads a culprit that is not an endpoint as none", () => {
    expect(issueEndpoint({ culprit: "app/orders.py in load" })).toBeNull();
  });
});
