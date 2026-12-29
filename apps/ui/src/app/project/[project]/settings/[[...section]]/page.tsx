import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getContext } from "@/lib/auth/server";
import { PROJECT_SETTINGS } from "@/lib/data";
import type { SearchParams } from "@/lib/pagination";
import { projectSection, projectSectionTitle } from "@/lib/project-settings";
import { findProject } from "@/lib/scope";
import { SECTION_CONTENT } from "../sections";
import type { SectionContext } from "../sections/types";
import { projectHref } from "@/lib/routes";

type Params = { project: string; section?: string[] };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { section } = await params;
  const found = projectSection(section);
  return { title: found ? projectSectionTitle(found) : PROJECT_SETTINGS.label };
}

// The page looks the section up: its content comes from `sections/<slug>.tsx` via the registry
// (`sections/index.ts`). A section that was folded into another one, and API keys, never get here:
// the proxy redirects them.
export default async function SettingsPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<SearchParams> }) {
  const { project, section } = await params;
  const found = projectSection(section);
  if (!found) notFound();
  const next = `${projectHref(project, "settings")}${section?.[0] ? `/${section[0]}` : ""}`;
  const context = await getContext(next);
  const scoped = findProject(context, project);
  if (!scoped) notFound();
  const ctx: SectionContext = { project, projectName: scoped.project.name, context, search: await searchParams, next };

  // The shell and the section menu come from `../layout.tsx` (#1051); this is the content pane.
  return await SECTION_CONTENT[found.slug](ctx);
}
