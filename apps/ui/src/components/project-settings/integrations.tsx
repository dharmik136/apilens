"use client";

import Link from "next/link";
import { type FormEvent, useState, useTransition } from "react";
import { saveRepositoryUrl } from "@/app/project/[project]/settings/integrations-actions";
import type { RepositoryConnectionState } from "@/lib/github-connection";
import type { Project } from "@/lib/identity";
import { useCan } from "@/lib/permissions";
import { MAX_REPOSITORY_URL, PREVIEW_COMMIT, checkRepositoryUrl, commitHref, commitTemplateOf } from "@/lib/repository";
import { projectHref } from "@/lib/routes";
import { ObIcon } from "../onboarding/ob";
import { GitHubConnection } from "./github-connection";
import { ReadOnlyNote, SettingRow, SettingsCard, SettingsPage, StatusLine } from "../settings/settings";
import "../security/security.css";
import "./integrations.css";

type Status = { tone: "ok" | "err"; text: string } | null;

/**
 * `/project/<project>/settings/integrations` (#820): the project's source repository link, which turns
 * commit and release ids on Changes into links, and a pointer to Notification channels for
 * notifications. Holders of `project.update` edit; viewers see the link read-only.
 */
export function IntegrationsSettings({
  project,
  projectName,
  loaded,
  github,
  githubResult,
}: {
  project: string;
  projectName: string;
  loaded: Project | null;
  /** The GitHub connection; undefined hides the row, null says it could not load. */
  github?: RepositoryConnectionState | null;
  /** `?github=` after GitHub sends the browser back. */
  githubResult?: string | string[];
}) {
  const manage = useCan("project.update").allowed;
  return (
    <SettingsPage title="Integrations" lead="The repository this project deploys from, and where its notifications go.">
      {loaded === null ? (
        <p className="pk-load-err" role="alert">
          Couldn’t load this project’s integrations. Reload the page to try again.
        </p>
      ) : (
        <>
          {manage ? null : (
            <ReadOnlyNote>You can see these settings. Only project admins and editors can change them.</ReadOnlyNote>
          )}
          <RepositoryCard project={project} initial={loaded.repository_url ?? ""} manage={manage} />
          {github !== undefined ? (
            <SettingsCard id="int-github" title="GitHub" description="Optional. Without it, commits come only from CI and the suspect commit is found by file, not by line.">
              <GitHubConnection project={project} state={github} result={githubResult} />
            </SettingsCard>
          ) : null}
        </>
      )}
      <SettingsCard id="int-notify" title="Notifications">
        <SettingRow label="Notification channels" description="Slack, Microsoft Teams, webhooks and email: add them where alerts are sent.">
          <Link className="ah-btn ah-btn--secondary ah-btn--sm" href={projectHref(project, "settings", "alerts")}>
            Go to Notification channels
          </Link>
        </SettingRow>
      </SettingsCard>
    </SettingsPage>
  );
}

function RepositoryCard({ project, initial, manage }: { project: string; initial: string; manage: boolean }) {
  const [saved, setSaved] = useState(initial);
  const [url, setUrl] = useState(initial);
  // The API's reason for the last refused link, shown next to the field until it is edited.
  const [serverError, setServerError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [pending, start] = useTransition();

  const checked = checkRepositoryUrl(url);
  const dirty = url.trim() !== saved;
  const fieldError = serverError ?? (dirty && !checked.ok ? checked.error : null);
  const preview = checked.ok && checked.url ? commitHref(commitTemplateOf(checked.url), PREVIEW_COMMIT) : null;

  const save = (value: string, done: string) => {
    if (!manage || pending) return;
    start(async () => {
      const result = await saveRepositoryUrl(project, value);
      if (result.ok) {
        const next = result.project.repository_url ?? "";
        setSaved(next);
        setUrl(next);
        setServerError(null);
        setStatus({ tone: "ok", text: done });
      } else {
        if (result.code === "invalid_request") setServerError(result.error);
        setStatus({ tone: "err", text: result.code === "invalid_request" ? "Repository link not saved." : result.error });
      }
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || !checked.ok) return;
    save(checked.url, checked.url ? "Repository link saved." : "Repository link removed.");
  };

  return (
    <form onSubmit={submit} aria-labelledby="int-repo-title" noValidate>
      <SettingsCard
        id="int-repo"
        title="Source repository"
        description="Link the repository this project deploys from, and commit and release ids on Changes open there. A link only: APILens never reads the repository."
      >
        <div className="st-card__body int-body">
          <div className="ob-f">
            <label className="ob-l" htmlFor="int-repo-url">
              Repository URL<small>github.com, gitlab.com or bitbucket.org</small>
            </label>
            <div className={`ob-in${fieldError ? " bad" : ""}${manage ? "" : " ro"}`}>
              <ObIcon name="link" />
              <input
                id="int-repo-url"
                name="repository_url"
                type="url"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                placeholder="https://github.com/acme/shop"
                maxLength={MAX_REPOSITORY_URL + 20}
                value={url}
                disabled={!manage}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setServerError(null);
                  setStatus(null);
                }}
                aria-invalid={fieldError !== null}
                aria-describedby={fieldError ? "int-repo-err" : preview ? "int-repo-preview" : undefined}
              />
            </div>
            {fieldError ? (
              <p id="int-repo-err" className="ob-err">
                {fieldError}
              </p>
            ) : null}
            {preview ? (
              <p id="int-repo-preview" className="int-preview">
                A commit links to <code>{preview}</code>
              </p>
            ) : checked.ok && checked.url && !fieldError ? (
              <p id="int-repo-preview" className="int-preview">
                Commit links are built for github.com, gitlab.com and bitbucket.org; other hosts keep commit ids as text.
              </p>
            ) : null}
          </div>
        </div>
        {manage ? (
          <div className="st-card__foot">
            <StatusLine status={status} />
            {saved && !dirty ? (
              <button type="button" className="ah-btn ah-btn--ghost ah-btn--sm" onClick={() => save("", "Repository link removed.")} disabled={pending}>
                Remove
              </button>
            ) : null}
            {dirty ? (
              <button
                type="button"
                className="ah-btn ah-btn--ghost ah-btn--sm"
                onClick={() => {
                  setUrl(saved);
                  setServerError(null);
                  setStatus(null);
                }}
                disabled={pending}
              >
                Cancel
              </button>
            ) : null}
            <button type="submit" className={`ah-btn ah-btn--primary ah-btn--sm${pending ? " is-loading" : ""}`} disabled={!dirty || !checked.ok || pending}>
              Save
            </button>
          </div>
        ) : null}
      </SettingsCard>
    </form>
  );
}
