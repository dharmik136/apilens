import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { SectionMenu } from "@/components/shell/section-menu";
import { getContext } from "@/lib/auth/server";
import { PATH_HEADER } from "@/lib/project-redirect";
import { projectHref } from "@/lib/routes";
import { findProject } from "@/lib/scope";
import { accessMenu } from "@/lib/section-menus";

// Access's shell and secondary sidebar (#1051): Members, API keys and Activity. Rendered here, not
// by the page, so both stay mounted between them. A project the user cannot see is a 404 here: the
// page streams behind `loading.tsx`, too late to set the status.
export default async function AccessLayout({ children, params }: { children: ReactNode; params: Promise<{ project: string }> }) {
  const { project } = await params;
  const path = (await headers()).get(PATH_HEADER)?.split("?")[0] || projectHref(project, "access");
  const context = await getContext(path);
  if (!findProject(context, project)) notFound();
  return (
    <AppShell context={context} project={project} view="access" menu={<SectionMenu {...accessMenu(project, context.capabilities)} />}>
      {children}
    </AppShell>
  );
}
