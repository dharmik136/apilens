import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { projectSection } from "@/lib/project-settings";

// An unknown or nested section is a 404, checked here and not only in the page: `loading.tsx` starts
// the response with a 200 before the page runs, and this layout renders outside it.
export default async function SettingsSectionLayout({ children, params }: { children: ReactNode; params: Promise<{ section?: string[] }> }) {
  if (!projectSection((await params).section)) notFound();
  return children;
}
