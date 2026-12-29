import Link from "next/link";
import { formatAgo, formatCount } from "@/lib/first-data";
import type { IssueList, IssueSummary, NamedApp } from "@/lib/identity";
import {
  DEFAULT_ISSUE_RANGE,
  ISSUES_LIMIT,
  ISSUES_LOAD_FAILED,
  ISSUE_RANGES,
  ISSUE_RANGE_LABEL,
  ISSUE_SORTS,
  ISSUE_SOURCES,
  ISSUE_SOURCE_LABEL,
  ISSUE_STATE_LABEL,
  ISSUE_STATUSES,
  ISSUE_STATUS_LABEL,
  type IssueState,
  type IssuesQuery,
  environmentsText,
  issueHref,
  issueState,
  issuesFiltered,
  issuesHref,
  parseIssuesQuery,
  serverCausedLabel,
  splitTitle,
} from "@/lib/issues";
import { regressionText, resolutionShort } from "@/lib/issue-releases";
import { formatExact } from "@/lib/passkey-settings";
import { ErrorState } from "../states";
import { StreamChoice, StreamHead, StreamSegments, StreamSpark, StreamTabs } from "../stream/stream";
import { IssueActions } from "./issue-actions";
import { IssueScope } from "./issue-scope";
import "./issues.css";

const SORT_LABEL = { last_seen: "Last seen", occurrences: "Events" } as const;
const STATE_TONE: Record<IssueState, string> = { new: "st-chip--accent", ongoing: "", regressed: "st-chip--error", resolved: "st-chip--ok", archived: "" };

/**
 * `/project/<project>/errors`: the project's Issues as a stream, exceptions and error responses
 * grouped by Fingerprint, one per app across environments. App, environment and range beside the
 * title; status tabs with source and sort at their right. One row per Issue: its type and message,
 * then a quiet line of state, where it was raised, app and environment; its events over the range
 * as bars and as a count, the consumers it hit, and when it was last and first seen. Resolve and
 * Archive show on hover or focus. State is in the URL.
 */
export function IssuesView({ project, query: q, list, apps, environments, now, tz }: { project: string; query: IssuesQuery; list: IssueList | null; apps: NamedApp[] | null; environments: readonly string[]; now: number; tz: string }) {
  // Without a status the API leaves archived Issues out.
  const statusTabs: { value: IssuesQuery["status"]; text: string }[] = [{ value: "", text: "Not archived" }, ...ISSUE_STATUSES.map((s) => ({ value: s, text: ISSUE_STATUS_LABEL[s] }))];
  return (
    <div className="page st is-list">
      <StreamHead
        title="Errors"
        count={list?.issues.length}
        actions={
          <>
            <IssueScope project={project} query={q} apps={apps} environments={environments} />
            <StreamSegments label="Range" options={ISSUE_RANGES.map((r) => ({ key: r, text: r, href: issuesHref(project, q, { range: r }), current: q.range === r }))} />
          </>
        }
        tabs={<StreamTabs label="Status" tabs={statusTabs.map((t) => ({ key: t.value || "all", text: t.text, href: issuesHref(project, q, { status: t.value }), current: t.value === q.status }))} />}
        tabActions={
          <>
            <StreamChoice label="Source" options={[{ key: "", text: "All", href: issuesHref(project, q, { source: "" }), current: q.source === "" }, ...ISSUE_SOURCES.map((s) => ({ key: s, text: ISSUE_SOURCE_LABEL[s], href: issuesHref(project, q, { source: s }), current: q.source === s }))]} />
            <StreamChoice label="Sort" options={ISSUE_SORTS.map((s) => ({ key: s, text: SORT_LABEL[s], href: issuesHref(project, q, { sort: s }), current: q.sort === s }))} />
          </>
        }
      />
      {list === null ? (
        <div className="st-body">
          <ErrorState text={ISSUES_LOAD_FAILED} href={issuesHref(project, q)} />
        </div>
      ) : list.issues.length === 0 ? (
        <Empty project={project} q={q} />
      ) : (
        <div className="st-wrap">
          <table className="st-table is-stream">
            <caption className="is-sr">Issues</caption>
            <thead>
              <tr>
                <th scope="col">Issue</th>
                <th scope="col" className="is-spark">
                  {ISSUE_RANGE_LABEL[q.range]}
                </th>
                <th scope="col" className="tbl-num">
                  Events
                </th>
                <th scope="col" className="tbl-num">
                  Consumers
                </th>
                <th scope="col">Last seen</th>
                <th scope="col">First seen</th>
                <th scope="col">
                  <span className="is-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.issues.map((i) => (
                <IssueRow key={i.id} project={project} q={q} issue={i} now={now} tz={tz} />
              ))}
            </tbody>
          </table>
          {list.issues.length >= ISSUES_LIMIT ? (
            <p className="is-more">
              These are the first {ISSUES_LIMIT} issues by {q.sort === "occurrences" ? "events" : "last seen"}. Pick an app, an environment or a status to see others.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function Empty({ project, q }: { project: string; q: IssuesQuery }) {
  const range = ISSUE_RANGE_LABEL[q.range];
  if (issuesFiltered(q)) {
    return (
      <p className="st-empty">
        No issues match these filters in the last {range}.{" "}
        <Link className="cp-link" href={issuesHref(project, parseIssuesQuery({}), { range: q.range, sort: q.sort })}>
          Clear the filters
        </Link>
      </p>
    );
  }
  return (
    <p className="st-empty">
      No issues in the last {range}. Exceptions your app raises and its error responses show up here, grouped into issues, a minute or two after they happen.
      {q.range === DEFAULT_ISSUE_RANGE ? null : (
        <>
          {" "}
          <Link className="cp-link" href={issuesHref(project, q, { range: DEFAULT_ISSUE_RANGE })}>
            Show the last {ISSUE_RANGE_LABEL[DEFAULT_ISSUE_RANGE]}
          </Link>
        </>
      )}
    </p>
  );
}

function IssueRow({ project, q, issue: i, now, tz }: { project: string; q: IssuesQuery; issue: IssueSummary; now: number; tz: string }) {
  const { type, message } = splitTitle(i.title);
  const state = issueState(i, now);
  const byRelease = resolutionShort(i);
  const regressedIn = regressionText(i);
  const showCulprit = i.culprit && !i.title.startsWith(i.culprit.replace(/<n>/g, "")) && !i.culprit.startsWith(type);
  const showExample = i.example && i.example !== message && i.example !== type && !i.title.includes(i.example);
  return (
    <tr className="is-row">
      <th scope="row">
        <div className="is-item">
          <span className="is-item__title">
            <Link href={issueHref(project, i.id, q)} title={i.title}>
              {type}
              {message ? <em>: {message}</em> : null}
            </Link>
          </span>
          <span className="is-item__meta">
            {state === "ongoing" ? null : (
              <span className={`is-state ${STATE_TONE[state]}`} title={regressedIn ?? (i.regressed_at ? `Came back ${formatExact(i.regressed_at, tz)}` : undefined)}>
                {ISSUE_STATE_LABEL[state]}
              </span>
            )}
            {byRelease ? <span title="How it was resolved">{byRelease}</span> : regressedIn ? <span>{regressedIn.replace(/^Regressed /, "")}</span> : null}
            {i.server_caused ? <span className="is-state st-chip--warn">{serverCausedLabel(i.server_caused)}</span> : null}
            {showCulprit ? <span className="st-loc">{i.culprit}</span> : null}
            <span>{i.app_name}</span>
            {i.environments.length > 0 ? <span title={environmentsText(i.environments)}>{i.environments.length === 1 ? i.environments[0].name : `${i.environments.length} environments`}</span> : null}
          </span>
          {showExample ? <span className="is-example">{i.example}</span> : null}
        </div>
      </th>
      <td className="is-spark">
        <StreamSpark values={i.series} label={`Events over the last ${ISSUE_RANGE_LABEL[q.range]}`} />
      </td>
      <td className="tbl-num is-big">
        {formatCount(i.occurrences)}
        <span className="is-unit"> {i.occurrences === 1 ? "event" : "events"}</span>
      </td>
      <td className={`tbl-num is-big${i.affected_consumers > 0 ? "" : " is-none"}`}>
        {i.affected_consumers > 0 ? formatCount(i.affected_consumers) : <span className="st-quiet">–</span>}
        <span className="is-unit"> {i.affected_consumers === 1 ? "consumer" : "consumers"}</span>
      </td>
      <td className="is-seen" title={formatExact(i.last_seen, tz)}>
        <span className="is-unit">Last seen </span>
        {formatAgo(i.last_seen, now)}
      </td>
      <td className="is-seen" title={formatExact(i.first_seen, tz)}>
        <span className="is-unit">First seen </span>
        {formatAgo(i.first_seen, now)}
      </td>
      <td className="is-stream__actions">
        <IssueActions project={project} issue={i} />
      </td>
    </tr>
  );
}
