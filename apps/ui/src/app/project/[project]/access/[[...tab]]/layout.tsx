import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { accessTab } from "@/lib/access";

// An unknown or nested tab is a 404, checked here and not only in the page: `loading.tsx` starts the
// response with a 200 before the page runs, and this layout renders outside it.
export default async function AccessTabLayout({ children, params }: { children: ReactNode; params: Promise<{ tab?: string[] }> }) {
  if (!accessTab((await params).tab)) notFound();
  return children;
}
