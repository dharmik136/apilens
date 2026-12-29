"use client";

import type { NamedApp } from "@/lib/identity";
import { type IssuesQuery, issuesHref } from "@/lib/issues";
import { ScopeLinkSelect } from "../traffic/scope-select";
import "../explore/explore.css";
import "../traffic/traffic.css";

/** The Errors list's App and Environment selects: Traffic's, without request counts (an Issue is not a request). */
export function IssueScope({ project, query: q, apps, environments }: { project: string; query: IssuesQuery; apps: NamedApp[] | null; environments: readonly string[] }) {
  // The picked one stays listed when the project no longer reports it.
  const envs = q.env && !environments.includes(q.env) ? [q.env, ...environments] : environments;
  return (
    <>
      {q.app || (apps && apps.length > 0) ? (
        <ScopeLinkSelect field="app" picked={q.app} values={(apps ?? []).map((a) => ({ value: a.id, label: a.name }))} apps={apps ?? []} href={(v) => issuesHref(project, q, { app: v })} />
      ) : null}
      {envs.length > 0 ? <ScopeLinkSelect field="env" picked={q.env} values={envs.map((e) => ({ value: e, label: e }))} apps={null} href={(v) => issuesHref(project, q, { env: v })} /> : null}
    </>
  );
}
