// The project settings sections (`/project/<project>/settings/*`, #800): what the section nav lists, in
// order and grouped. Each section's content lives in `app/[project]/settings/sections/<slug>.tsx`
// and is looked up by slug. Pure; safe in Client Components.

import { PROJECT_SETTINGS } from "./data";
import { projectHref } from "./routes";

export const PROJECT_SETTINGS_GROUPS = ["Project", "Processing", "Alerting"] as const;
export type ProjectSettingsGroup = (typeof PROJECT_SETTINGS_GROUPS)[number];

export interface ProjectSection {
  /** URL segment under `/project/<project>/settings`; empty for General, which `/settings` itself opens. */
  slug: string;
  label: string;
  group: ProjectSettingsGroup;
  /** One line describing the section. */
  summary: string;
}

export const PROJECT_SECTIONS: readonly ProjectSection[] = [
  { slug: "", label: "General", group: "Project", summary: "The project's name and identifiers; pause, rename or delete it." },
  { slug: "apps", label: "Apps", group: "Project", summary: "The services that send data here; rename or remove them." },
  { slug: "environments", label: "Environments", group: "Project", summary: "The environments your SDKs report from." },
  { slug: "sdk", label: "SDK setup", group: "Project", summary: "Install and configure an SDK for this project." },
  { slug: "stats", label: "Stats", group: "Project", summary: "What the project sent, what was lost on the way, the quota and how long data is kept." },
  { slug: "integrations", label: "Integrations", group: "Project", summary: "The repository this project deploys from." },
  { slug: "capture", label: "Capture", group: "Processing", summary: "What each app's SDKs capture and send." },
  { slug: "inbound-filters", label: "Inbound filters", group: "Processing", summary: "Requests dropped at the ingest edge: health checks, bots, localhost, your paths and IPs." },
  { slug: "privacy", label: "Security & Privacy", group: "Processing", summary: "Fields masked at the ingest edge before anything is stored." },
  { slug: "alerts", label: "Notification channels", group: "Alerting", summary: "Where alert notifications go." },
  { slug: "detectors", label: "Detectors", group: "Alerting", summary: "Built-in checks that open Incidents without a rule." },
  { slug: "health-checks", label: "Health checks", group: "Alerting", summary: "Scheduled checks against your endpoints." },
];

/**
 * Sections that were folded into another one, by old slug: their old paths (bookmarks, emails)
 * redirect there for good. `hash` jumps to the card that took them in.
 */
export const MOVED_SECTIONS: Readonly<Record<string, { slug: string; hash?: string }>> = {
  danger: { slug: "", hash: "danger" },
  ingest: { slug: "stats", hash: "apps" },
  retention: { slug: "stats", hash: "retention" },
  usage: { slug: "stats" },
};

/** The section an old `/settings/<slug>` path moved to, or undefined when it did not move. */
export function movedSection(section: string[] | undefined): { slug: string; hash?: string } | undefined {
  return section?.length === 1 ? MOVED_SECTIONS[section[0]] : undefined;
}

/**
 * Where an old `/project/<project>/settings/<slug>` URL moved, the query string kept; null for any
 * other path. The proxy redirects there: the page streams behind `loading.tsx`, too late for it to
 * set the status. `search` is the raw query string with its `?`, or "".
 */
export function movedSectionHref(pathname: string, search: string): string | null {
  const [, root, project, view, ...section] = pathname.split("/");
  if (root !== "project" || !project || view !== PROJECT_SETTINGS.slug) return null;
  const moved = movedSection(section);
  if (!moved) return null;
  // `project` is already encoded, as it stands in the path.
  return `/project/${project}/settings${moved.slug ? `/${moved.slug}` : ""}${search}${moved.hash ? `#${moved.hash}` : ""}`;
}

/** The section a `/project/<project>/settings/[[...section]]` route points at; undefined means 404. */
export function projectSection(section: string[] | undefined): ProjectSection | undefined {
  if (!section || section.length === 0) return PROJECT_SECTIONS[0];
  if (section.length > 1 || section[0] === "") return undefined;
  return PROJECT_SECTIONS.find((s) => s.slug === section[0]);
}

/** `/project/<project>/settings` or `/project/<project>/settings/<slug>`. */
export function projectSectionHref(project: string, s: Pick<ProjectSection, "slug">): string {
  return s.slug ? projectHref(project, "settings", s.slug) : projectHref(project, "settings");
}

/** The page title: `<Section> · Project settings`. */
export function projectSectionTitle(s: Pick<ProjectSection, "label">): string {
  return `${s.label} · ${PROJECT_SETTINGS.label}`;
}
