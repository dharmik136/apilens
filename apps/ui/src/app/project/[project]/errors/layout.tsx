import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { ComingSoonPage } from "@/components/coming-soon/coming-soon";
import { getContext } from "@/lib/auth/server";
import { PATH_HEADER } from "@/lib/project-redirect";
import { projectHref } from "@/lib/routes";
import { findProject, released } from "@/lib/scope";

// The Errors pages' shell, so it stays on screen while a page of theirs loads. Until this install
// has released the section (sections.errors) it shows a Coming soon note in place of both pages.
export default async function ErrorsLayout({ children, params }: { children: ReactNode; params: Promise<{ project: string }> }) {
  const { project } = await params;
  // The page's own path (without its query), as Project settings' layout does.
  const context = await getContext((await headers()).get(PATH_HEADER)?.split("?")[0] || projectHref(project, "errors"));
  if (!findProject(context, project)) notFound();
  if (!released(context, "errors")) {
    return <ComingSoonPage project={project} view="errors" title="Errors" blurb="Exceptions and error responses grouped into issues, with their stack traces, the requests that raised them and the consumers they hit." />;
  }
  return (
    <AppShell context={context} project={project} view="errors">
      {children}
    </AppShell>
  );
}
