import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IssuesView } from "@/components/issues/issue-stream";
import { getContext } from "@/lib/auth/server";
import { visibleEnvironments } from "@/lib/environments";
import { identity } from "@/lib/identity";
import { ISSUES_LIMIT, issuesHref, parseIssuesQuery } from "@/lib/issues";
import type { SearchParams } from "@/lib/pagination";
import { findProject, released } from "@/lib/scope";
import { read } from "@/lib/server-read";
import { resolveTimeZone } from "@/lib/time-zone";

export const metadata: Metadata = { title: "Errors" };

// Errors: the project's Issues, exceptions and error responses grouped by Fingerprint. The layout
// has the shell, and the Coming soon note of an install that has not released the section.
export default async function ErrorsPage({ params, searchParams }: { params: Promise<{ project: string }>; searchParams: Promise<SearchParams> }) {
  const { project } = await params;
  const q = parseIssuesQuery(await searchParams);
  const next = issuesHref(project, q);
  const context = await getContext(next);
  if (!released(context, "errors")) return null;
  const found = findProject(context, project);
  if (!found) notFound();
  const [list, apps, envs] = await Promise.all([
    read(next, (o) =>
      identity().listIssues(
        project,
        { range: q.range, sort: q.sort, limit: ISSUES_LIMIT, ...(q.env ? { env: q.env } : {}), ...(q.app ? { app: q.app } : {}), ...(q.status ? { status: q.status } : {}), ...(q.source ? { source: q.source } : {}) },
        o,
      ),
    ),
    read(next, (o) => identity().projectApps(project, o)),
    // As Traffic's picker: the environments' order, hidden ones left out.
    read(next, (o) => identity().listEnvironments(project, o)),
  ]);
  return (
    <IssuesView
      project={project}
      query={q}
      list={list === 404 ? null : list}
      apps={apps === null || apps === 404 ? null : (apps.apps ?? [])}
      environments={envs === null || envs === 404 ? (found.project.environments ?? []) : visibleEnvironments(envs.environments ?? []).map((e) => e.name)}
      now={Date.now()}
      tz={resolveTimeZone(context.user.preferences)}
    />
  );
}
