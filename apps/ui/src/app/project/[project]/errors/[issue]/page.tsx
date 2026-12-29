import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IssueDetailView } from "@/components/issues/issue-detail";
import { getContext } from "@/lib/auth/server";
import { identity } from "@/lib/identity";
import { issueHref, parseIssuesQuery } from "@/lib/issues";
import type { SearchParams } from "@/lib/pagination";
import { findProject, released } from "@/lib/scope";
import { read } from "@/lib/server-read";
import { resolveTimeZone } from "@/lib/time-zone";

export const metadata: Metadata = { title: "Error" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One Issue: events over time, its latest events with their stack and request, environments and
// linked Incidents. The layout has the shell and the section's Coming soon note.
export default async function IssuePage({ params, searchParams }: { params: Promise<{ project: string; issue: string }>; searchParams: Promise<SearchParams> }) {
  const { project, issue } = await params;
  const q = parseIssuesQuery(await searchParams);
  const next = issueHref(project, issue, q);
  const context = await getContext(next);
  if (!released(context, "errors")) return null;
  if (!findProject(context, project) || !UUID.test(issue)) notFound();
  const detail = await read(next, (o) => identity().getIssue(project, issue, { range: q.range, ...(q.env ? { env: q.env } : {}) }, o));
  if (detail === 404) notFound();
  return <IssueDetailView project={project} issueId={issue} query={q} issue={detail} now={Date.now()} tz={resolveTimeZone(context.user.preferences)} incidents={released(context, "incidents")} />;
}
